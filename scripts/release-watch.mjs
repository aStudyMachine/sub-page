/**
 * 发布评审有界等待与多源交叉核验（仅本地使用，不进 CI）。
 *
 * 每轮通过 bsk cooperate sync + reload + snapshot 读门户 Reviews 的目标 SHA 状态行；
 * release 模式再用 gh release view 交叉核验 GitHub Release 与三项资产。
 * 固定 deadline、状态变化才输出、超时非零退出，绝不无限等待。
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN_ARTIFACTS } from "./plugin-artifacts.mjs";

const PORTAL_URL = "https://community.obsidian.md/account/plugins/sub-page";
const GITHUB_REPO = "aStudyMachine/sub-page";
const DEFAULT_TIMEOUT_MS = 1_200_000;
const DEFAULT_INTERVAL_MS = 30_000;

/** 递归收集可能承载快照文本的字段；对象入参也能直接判定。 */
function snapshotText(value, depth = 0) {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	if (depth > 4) return "";
	if (Array.isArray(value)) return value.map((item) => snapshotText(item, depth + 1)).join("\n");
	if (typeof value !== "object") return String(value);
	for (const key of ["text", "snapshot", "vom", "aria", "content", "body", "raw", "lines", "stdout"]) {
		if (key in value) {
			const text = snapshotText(value[key], depth + 1);
			if (text) return text;
		}
	}
	for (const key of ["observation", "data", "result"]) {
		if (key in value) {
			const text = snapshotText(value[key], depth + 1);
			if (text) return text;
		}
	}
	try {
		return JSON.stringify(value);
	} catch {
		return "";
	}
}

function parseMaybeJson(value) {
	if (value === null || value === undefined) return null;
	if (typeof value !== "string") return value;
	const text = value.trim();
	if (!text) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function findNumber(block, patterns) {
	for (const pattern of patterns) {
		const match = pattern.exec(block);
		if (match) return Number(match[1]);
	}
	return null;
}

function findStatus(block) {
	if (!block) return null;
	if (/\bCompleted\b/i.test(block)) return "completed";
	if (/\bFailed\b/i.test(block)) return "failed";
	if (/\bPending\b/i.test(block)) return "pending";
	if (/\bQueued\b/i.test(block)) return "pending";
	if (/\bIn[ -]?progress\b/i.test(block) || /\bRunning\b/i.test(block)) return "pending";
	if (/\bError\b/i.test(block)) return "failed";
	return null;
}

/**
 * 从门户快照（aria snapshot 文本或 JSON 输出）里解析目标 SHA 的状态行。
 * @param {string | object} snapshot
 * @param {string} [sha]
 * @returns {{ found: boolean, status: string | null, errors: number | null, warnings: number | null,
 *   recommendations: number | null, raw: string | null }}
 */
export function parseReviewLine(snapshot, sha) {
	const text = typeof snapshot === "string" ? snapshot : snapshotText(snapshot);
	if (!text.trim()) {
		return { found: false, status: null, errors: null, warnings: null, recommendations: null, raw: null };
	}
	const lines = text.split(/\r?\n/);
	let block;
	const normalizedSha = typeof sha === "string" ? sha.trim().toLowerCase() : "";
	if (normalizedSha) {
		// 完整 SHA 优先；门户若只渲染短链接，再退回 7 位前缀匹配。
		const shortSha = normalizedSha.slice(0, 7);
		let needle = normalizedSha;
		let index = lines.findIndex((line) => line.toLowerCase().includes(normalizedSha));
		if (index === -1) {
			index = lines.findIndex((line) => line.toLowerCase().includes(shortSha));
			needle = shortSha;
		}
		if (index === -1) {
			return { found: false, status: null, errors: null, warnings: null, recommendations: null, raw: null };
		}
		const blockLines = [];
		for (let i = index; i < lines.length && blockLines.length < 8; i += 1) {
			const line = lines[i];
			if (i > index && /[0-9a-f]{40}/i.test(line) && !line.toLowerCase().includes(needle)) break;
			blockLines.push(line);
		}
		block = blockLines.join("\n");
	} else {
		block = text;
	}

	const status = findStatus(block);
	let errors = findNumber(block, [
		/\bErrors?\s*[:=]\s*(\d+)/i,
		/\bErrors?\s*\((\d+)\)/i,
		/(\d+)\s+Errors?\b/i,
		/\b(\d+)\s+Error\b/i,
	]);
	// 状态行明确标 Completed 且整段没有 Error 字样时，等价于零 Error；
	// 若出现 Error 字样却读不到数字，保留 null 让判定停在未通过。
	if (errors === null && status === "completed" && !/\bErrors?\b/i.test(block)) errors = 0;
	const warnings = findNumber(block, [
		/\bWarnings?\s*[:=]\s*(\d+)/i,
		/(\d+)\s+Warnings?\b/i,
	]);
	const recommendations = findNumber(block, [
		/\bRecommendations?\s*[:=]\s*(\d+)/i,
		/(\d+)\s+Recommendations?\b/i,
	]);
	return {
		found: Boolean(status) || errors !== null,
		status,
		errors,
		warnings,
		recommendations,
		raw: block.trim(),
	};
}

function normalizeReview(review, sha) {
	if (review === undefined || review === null) {
		return { found: false, status: null, errors: null, warnings: null, recommendations: null, raw: null };
	}
	if (typeof review === "string") return parseReviewLine(review, sha);
	if (typeof review === "object") {
		const status = typeof review.status === "string" ? review.status.toLowerCase() : review.status ?? null;
		const mapped = status === "queued" || status === "running" || status === "in progress" ? "pending" : status;
		return {
			found: review.found ?? Boolean(mapped),
			status: mapped,
			errors: typeof review.errors === "number" ? review.errors : review.errorCount ?? null,
			warnings: review.warnings ?? null,
			recommendations: review.recommendations ?? null,
			raw: review.raw ?? review.line ?? null,
		};
	}
	return { found: false, status: null, errors: null, warnings: null, recommendations: null, raw: null };
}

/**
 * 交叉核验 GitHub Release 是否已落地、tag 是否等于 manifest 版本、三项资产是否齐全。
 * @param {string | object | null | undefined} releaseJson `gh release view ... --json tagName,assets` 的输出
 * @param {string} version manifest 版本
 * @param {readonly string[]} [requiredAssets]
 */
export function evaluateRelease(releaseJson, version, requiredAssets = PLUGIN_ARTIFACTS) {
	const parsed = parseMaybeJson(releaseJson);
	if (parsed === null || parsed === undefined) {
		return {
			checked: false,
			ok: false,
			landed: false,
			tagName: null,
			tagMatches: false,
			missingAssets: [...requiredAssets],
			assetNames: [],
			message: "尚未取得 GitHub Release 信息",
		};
	}
	if (typeof parsed !== "object" || Array.isArray(parsed)) {
		return {
			checked: true,
			ok: false,
			landed: false,
			tagName: null,
			tagMatches: false,
			missingAssets: [...requiredAssets],
			assetNames: [],
			message: "GitHub Release 返回内容无法解析",
		};
	}
	const errorMessage = parsed.__ghError ?? parsed.__error ?? (typeof parsed.error === "string" ? parsed.error : null);
	if (errorMessage) {
		return {
			checked: true,
			ok: false,
			landed: false,
			tagName: null,
			tagMatches: false,
			missingAssets: [...requiredAssets],
			assetNames: [],
			message: `GitHub Release 查询失败：${errorMessage}`,
		};
	}
	const tagName = typeof parsed.tagName === "string" ? parsed.tagName : null;
	const assets = Array.isArray(parsed.assets) ? parsed.assets : [];
	const assetNames = assets.map((asset) => (typeof asset === "string" ? asset : asset?.name)).filter(Boolean);
	const missingAssets = requiredAssets.filter((name) => !assetNames.includes(name));
	const tagMatches = tagName === version;
	const landed = Boolean(tagName) || assetNames.length > 0;
	const ok = tagMatches && missingAssets.length === 0;
	const reasons = [];
	if (!landed) reasons.push("Release 尚未落地");
	if (landed && !tagMatches) reasons.push(`tagName=${tagName ?? "缺失"} 与 manifest 版本 ${version} 不一致`);
	if (missingAssets.length > 0) reasons.push(`缺少资产：${missingAssets.join("、")}`);
	return {
		checked: true,
		ok,
		landed,
		tagName,
		tagMatches,
		missingAssets,
		assetNames,
		message: ok ? `GitHub Release ${tagName} 已落地且三项资产齐全` : `交叉核验不一致：${reasons.join("；")}`,
	};
}

/**
 * 纯判定函数：给出当前是否完成、是否通过或等待/超时。
 * deadline 固定上限对应 tests/e2e/lib/dom.mjs 的 waitFor 思路：每次等待都有标签与截止时间；
 * release 模式的「门户状态 + GitHub Release 资产」双证据对应宿主改名的事件 + 路径复核。
 * @param {{ sha?: string, kind: "prereview" | "release", review?: object | string | null,
 *   release?: object | string | null, manifestVersion?: string, now?: number, deadline?: number }} input
 */
export function evaluateWatch({
	sha,
	kind,
	review,
	release,
	manifestVersion,
	now = Date.now(),
	deadline = Number.POSITIVE_INFINITY,
}) {
	const parsedReview = normalizeReview(review, sha);
	const status = parsedReview.status;
	const errors = parsedReview.errors;
	const completed = status === "completed";
	const reviewFailed = status === "failed" || (completed && typeof errors === "number" && errors > 0);
	const reviewPassed = completed && errors === 0;
	let releaseCheck = null;
	if (kind === "release" && release !== undefined && release !== null) {
		releaseCheck = evaluateRelease(release, manifestVersion);
	}
	const timedOut = typeof now === "number" && typeof deadline === "number" && now >= deadline;

	const result = (done, ok, reason, state, message) => ({
		done,
		ok,
		reason,
		state,
		message,
		review: parsedReview,
		release: releaseCheck,
		timedOut,
	});

	if (reviewFailed) {
		const count = errors === null ? "存在 Error" : `${errors} 个 Error`;
		return result(true, false, "review-errors", "failed", `门户评审为 Completed 但 ${count}，门禁未通过。`);
	}
	if (reviewPassed && kind === "prereview") {
		return result(true, true, "review-passed", "success", `门户预审 Completed 且 Error 数为 0（SHA ${sha ?? "未知"}）。`);
	}
	if (reviewPassed && kind === "release") {
		if (releaseCheck === null) {
			if (timedOut) return result(true, false, "timeout", "timeout", "等待超时：门户评审已通过，但未取得 GitHub Release 交叉核验结果。");
			return result(false, false, "pending", "pending", "门户评审已通过，等待 GitHub Release 交叉核验。");
		}
		if (releaseCheck.ok) {
			return result(true, true, "release-verified", "success", `交叉核验通过：门户评审 Completed 且零 Error；${releaseCheck.message}（SHA ${sha ?? "未知"}）。`);
		}
		return result(true, false, "cross-check-mismatch", "mismatch",
			`交叉核验不一致：门户评审为 Completed 且零 Error，但${releaseCheck.message}`);
	}
	if (kind === "release" && releaseCheck?.landed && !releaseCheck.ok) {
		return result(true, false, "cross-check-mismatch", "mismatch",
			`交叉核验不一致：${releaseCheck.message}`);
	}
	if (timedOut) {
		const reviewLabel = status ?? (parsedReview.found ? "未知" : "未找到目标 SHA 状态行");
		const releaseLabel = releaseCheck ? releaseCheck.message : "未核验";
		return result(true, false, "timeout", "timeout",
			`等待超时：门户状态 ${reviewLabel}，${releaseLabel}（SHA ${sha ?? "未知"}）。`);
	}
	const reviewLabel = status ?? (parsedReview.found ? "未知" : "尚未在门户找到目标 SHA");
	return result(false, false, "pending", "pending",
		`等待中：门户状态 ${reviewLabel}${typeof errors === "number" ? `，Error ${errors}` : ""}${releaseCheck ? `；${releaseCheck.message}` : ""}。`);
}

/** 解析命令行参数；非法输入直接抛错，由入口输出并退出 1。 */
export function parseArgs(argv, defaults = {}) {
	const options = {
		sha: undefined,
		kind: undefined,
		timeoutMs: defaults.timeoutMs ?? DEFAULT_TIMEOUT_MS,
		intervalMs: defaults.intervalMs ?? DEFAULT_INTERVAL_MS,
		session: undefined,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		const readValue = () => {
			const value = argv[i + 1];
			if (value === undefined || value.startsWith("--")) throw new Error(`参数 ${arg} 缺少值`);
			i += 1;
			return value;
		};
		if (arg === "--sha") options.sha = readValue();
		else if (arg === "--kind") options.kind = readValue();
		else if (arg === "--timeout-ms") options.timeoutMs = Number(readValue());
		else if (arg === "--interval-ms") options.intervalMs = Number(readValue());
		else if (arg === "--session") options.session = readValue();
		else throw new Error(`未知参数：${arg}`);
	}
	if (!options.sha || !/^[0-9a-f]{40}$/i.test(options.sha)) throw new Error("--sha 必须是完整的 40 位提交 SHA");
	if (options.kind !== "prereview" && options.kind !== "release") throw new Error("--kind 必须是 prereview 或 release");
	if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) throw new Error("--timeout-ms 必须是正数");
	if (!Number.isFinite(options.intervalMs) || options.intervalMs <= 0) throw new Error("--interval-ms 必须是正数");
	return options;
}

function findDeep(value, keys, depth = 0) {
	if (!value || typeof value !== "object" || depth > 5) return null;
	for (const key of keys) {
		if (value[key] !== undefined && value[key] !== null && typeof value[key] !== "object") return String(value[key]);
	}
	for (const child of Object.values(value)) {
		const found = findDeep(child, keys, depth + 1);
		if (found) return found;
	}
	return null;
}

function extractIds(result) {
	const json = result?.json;
	const observationId = findDeep(json, ["observation_id", "observationId"]);
	const contextId = findDeep(json, ["context_id", "contextId"]);
	const fallbackObs = result?.stdout?.match(/observation[_\s-]?id["'\s:=]+([A-Za-z0-9_-]+)/i)?.[1] ?? null;
	const fallbackCtx = result?.stdout?.match(/context[_\s-]?id["'\s:=]+([A-Za-z0-9_-]+)/i)?.[1] ?? null;
	return {
		observationId: observationId ?? fallbackObs,
		contextId: contextId ?? fallbackCtx,
	};
}

function runCommand(command, args, timeoutMs) {
	const result = spawnSync(command, args, {
		encoding: "utf8",
		env: { ...process.env, BSK_AUTO_START: "0" },
		timeout: Math.max(1000, timeoutMs),
		stdio: ["ignore", "pipe", "pipe"],
	});
	const stdout = result?.stdout ?? "";
	const stderr = result?.stderr ?? "";
	let json = null;
	try {
		json = stdout.trim() ? JSON.parse(stdout) : null;
	} catch {
		json = null;
	}
	return {
		ok: result?.status === 0 && !result?.error,
		status: result?.status ?? 1,
		stdout,
		stderr,
		json,
		error: result?.error?.message ?? "",
	};
}

function bskCommand() {
	return process.env.BSK_BIN || "bsk";
}

function ghCommand() {
	return process.env.GH_BIN || "gh";
}

function openSession(timeoutMs) {
	const opened = runCommand(bskCommand(), ["open", PORTAL_URL, "--json"], timeoutMs);
	if (!opened.ok) {
		throw new Error(`bsk open 失败：${opened.error || opened.stderr.trim() || `exit ${opened.status}`}`);
	}
	const session = findDeep(opened.json, ["session_id", "sessionId"])
		?? opened.stdout.match(/session[_\s-]?id["'\s:=]+([A-Za-z0-9_-]+)/i)?.[1]
		?? null;
	if (!session) throw new Error("bsk open 未返回 session id");
	return session;
}

function snapshotTextFromResult(result) {
	if (!result) return "";
	if (result.json) {
		const text = snapshotText(result.json);
		if (text) return text;
	}
	return result.stdout || "";
}

/**
 * 完整读一轮门户：cooperate sync → reload（带 observation/context）→ snapshot。
 * 注意 bsk snapshot 拒绝 action 条件参数（--observation/--context 会报 invalid_params），
 * 所以 snapshot 只带 --session；reload 仍按 bsk reload 的选项接受这两项。
 * @param {string} session
 * @param {number} timeoutMs
 * @param {(args: string[]) => any} [run] 单测可注入的 bsk 调用器
 */
export function pollPortal(session, timeoutMs, run = (args) => runCommand(bskCommand(), args, timeoutMs)) {
	const sync1 = run(["cooperate", "sync", "--session", session, "--json"]);
	if (!sync1.ok) {
		return { text: "", error: sync1.error || sync1.stderr.trim() || `cooperate sync exit ${sync1.status}` };
	}
	const ids1 = extractIds(sync1);
	const reloadArgs = ["reload", "--session", session, "--json"];
	if (ids1.observationId) reloadArgs.push("--observation", ids1.observationId);
	if (ids1.contextId) reloadArgs.push("--context", ids1.contextId);
	const reload = run(reloadArgs);
	if (reload.ok) {
		const afterReload = extractIds(reload);
		ids1.observationId = afterReload.observationId ?? ids1.observationId;
		ids1.contextId = afterReload.contextId ?? ids1.contextId;
	}
	if (!ids1.observationId || !ids1.contextId) {
		const sync2 = run(["cooperate", "sync", "--session", session, "--json"]);
		if (sync2.ok) {
			const ids2 = extractIds(sync2);
			ids1.observationId = ids2.observationId ?? ids1.observationId;
			ids1.contextId = ids2.contextId ?? ids1.contextId;
		}
	}
	const snapshot = run(["snapshot", "--session", session, "--json"]);
	if (!snapshot.ok && !snapshotTextFromResult(snapshot)) {
		return {
			text: "",
			error: snapshot.error || snapshot.stderr.trim() || `snapshot exit ${snapshot.status}`,
		};
	}
	return { text: snapshotTextFromResult(snapshot), error: reload.ok ? "" : reload.stderr.trim() };
}

function pollRelease(version, timeoutMs) {
	const result = runCommand(
		ghCommand(),
		["release", "view", version, "--repo", GITHUB_REPO, "--json", "tagName,assets"],
		timeoutMs,
	);
	if (!result.ok) {
		return { __ghError: result.error || result.stderr.trim() || `gh exit ${result.status}` };
	}
	if (!result.json) return { __ghError: "gh release view 返回内容无法解析" };
	return result.json;
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function signatureOf(evaluation) {
	return JSON.stringify({
		reviewFound: evaluation.review?.found ?? false,
		reviewStatus: evaluation.review?.status ?? null,
		reviewErrors: evaluation.review?.errors ?? null,
		release: evaluation.release
			? {
				ok: evaluation.release.ok,
				landed: evaluation.release.landed,
				tagName: evaluation.release.tagName,
				missingAssets: evaluation.release.missingAssets,
				message: evaluation.release.message,
			}
			: null,
	});
}

function readManifestVersion(root = fileURLToPath(new URL("..", import.meta.url))) {
	return JSON.parse(readFileSync(path.join(root, "manifest.json"), "utf8")).version;
}

function describeState(evaluation) {
	const review = evaluation.review;
	const reviewText = review?.status
		? `${review.status}${typeof review.errors === "number" ? `（Error ${review.errors}）` : ""}`
		: (review?.found ? "状态未知" : "未找到目标 SHA 状态行");
	const releaseText = evaluation.release ? evaluation.release.message : "未核验";
	return `门户：${reviewText}；GitHub Release：${releaseText}`;
}

async function runWatch() {
	const options = parseArgs(process.argv.slice(2));
	const started = Date.now();
	const deadline = started + options.timeoutMs;
	const version = readManifestVersion();
	const session = options.session ?? openSession(Math.min(30_000, options.timeoutMs));

	console.log(
		`[release-watch] 开始：kind=${options.kind} sha=${options.sha} manifest=${version} 超时=${options.timeoutMs}ms 间隔=${options.intervalMs}ms`,
	);
	let lastSignature = "";
	let lastEvaluation = null;
	let lastReview = null;
	let lastReleaseRaw;

	for (;;) {
		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			lastEvaluation = evaluateWatch({
				sha: options.sha,
				kind: options.kind,
				review: lastReview,
				release: options.kind === "release" ? lastReleaseRaw : undefined,
				manifestVersion: version,
				now: deadline,
				deadline,
			});
			break;
		}
		const commandTimeout = Math.min(45_000, Math.max(5_000, remaining));
		const portal = pollPortal(session, commandTimeout);
		const review = portal.error && !portal.text
			? { found: false, status: null, errors: null, raw: null, error: portal.error }
			: parseReviewLine(portal.text, options.sha);
		const release = options.kind === "release" ? pollRelease(version, commandTimeout) : undefined;
		const evaluation = evaluateWatch({
			sha: options.sha,
			kind: options.kind,
			review,
			release,
			manifestVersion: version,
			now: Date.now(),
			deadline,
		});
		const signature = signatureOf(evaluation);
		if (signature !== lastSignature) {
			console.log(`[release-watch] ${new Date().toISOString()} ${describeState(evaluation)}`);
			if (portal.error) console.error(`[release-watch] 门户读取异常：${portal.error}`);
			lastSignature = signature;
		}
		lastEvaluation = evaluation;
		lastReview = review;
		lastReleaseRaw = release;
		if (evaluation.done) break;
		const wait = Math.min(options.intervalMs, Math.max(0, deadline - Date.now()));
		if (wait > 0) await sleep(wait);
	}

	if (lastEvaluation?.ok) {
		console.log(`[release-watch] 通过：${lastEvaluation.message}`);
		process.exitCode = 0;
	} else {
		console.error(`[release-watch] 失败：${lastEvaluation?.message ?? "未知错误"}`);
		process.exitCode = 1;
	}
	return lastEvaluation;
}

export { readManifestVersion, runWatch, PORTAL_URL, GITHUB_REPO, DEFAULT_TIMEOUT_MS, DEFAULT_INTERVAL_MS };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runWatch().catch((error) => {
		console.error(`[release-watch] 参数或执行错误：${error?.message ?? error}`);
		process.exitCode = 1;
	});
}

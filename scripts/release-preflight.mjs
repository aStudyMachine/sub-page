/**
 * 发布前预检：确认 bsk 守护进程、已连接浏览器和协议版本都正常。
 *
 * 判据来自 `bsk status --json` 与 `bsk browsers --json`，不在脚本里写死端口：
 * 端口由扩展与守护进程的实际配置决定，脚本只报告和校验。
 * 所有 bsk 调用都显式设置 BSK_AUTO_START=0，避免在受限 Job Object 下自动分离启动失败。
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BSK_URL = "https://community.obsidian.md/account/plugins/sub-page";
const RESTORE_DAEMON = "在持久宿主后台任务运行 `bsk daemon start --foreground --port <本机端口>`";
const CHECK_PORT = "核对设备档案与扩展弹窗的 Local port 是否一致";

function parseMaybeJson(value) {
	if (value === null || value === undefined) return null;
	if (typeof value !== "string") return value;
	const text = value.trim();
	if (!text) return null;
	try {
		return JSON.parse(text);
	} catch {
		return { __raw: text };
	}
}

function unwrap(value) {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		if (value.data && typeof value.data === "object" && !Array.isArray(value.data)) return value.data;
		if (value.result && typeof value.result === "object" && !Array.isArray(value.result)) return value.result;
	}
	return value;
}

function pickNumber(...values) {
	for (const value of values) {
		if (typeof value === "number" && Number.isFinite(value)) return value;
		if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
	}
	return null;
}

function pickString(...values) {
	for (const value of values) {
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return null;
}

function browsersFrom(value) {
	const parsed = unwrap(parseMaybeJson(value));
	if (Array.isArray(parsed)) return parsed;
	if (parsed && typeof parsed === "object") {
		for (const key of ["browsers", "instances", "items", "clients"]) {
			if (Array.isArray(parsed[key])) return parsed[key];
		}
		if (parsed.browsers && typeof parsed.browsers === "object") {
			return Object.entries(parsed.browsers).map(([id, info]) => ({
				id,
				...(info && typeof info === "object" ? info : {}),
			}));
		}
	}
	// 纯文本兜底：`bsk browsers` 没有 JSON 输出时按行统计，但忽略说明与空行。
	if (typeof value === "string" && value.trim()) {
		const lines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
		if (lines.some((line) => /no (connected )?browsers?/i.test(line))) return [];
		return lines.filter((line) => !/^(browser|id|label|name)\b/i.test(line) && !line.startsWith("A new bsk version"));
	}
	return [];
}

function isConnected(browser) {
	if (!browser || typeof browser !== "object") return false;
	if (browser.connected === false) return false;
	if (typeof browser.status === "string" && /disconnect|offline|closed/i.test(browser.status)) return false;
	if (typeof browser.state === "string" && /disconnect|offline|closed/i.test(browser.state)) return false;
	return true;
}

function extractErrorText(statusJson) {
	if (!statusJson || typeof statusJson !== "object") return null;
	const message = pickString(statusJson.message, statusJson.error, statusJson.__raw);
	const hint = pickString(statusJson.hint);
	if (message) return hint ? `${message}（${hint}）` : message;
	if (statusJson.code !== undefined && statusJson.code !== null && statusJson.code !== 0 && statusJson.code !== "ok") {
		return String(statusJson.message ?? statusJson.code);
	}
	return null;
}

/**
 * 判定 bsk 预检结果。入参可以是 JSON 字符串或已解析对象，方便单测直接构造。
 * @returns {{ ok: boolean, daemonOk: boolean, wsPort: number | null, browserCount: number,
 *   connectedBrowserCount: number, protocolVersion: string | null, versionSkew: boolean | null,
 *   problems: Array<{ code: string, message: string, action: string }> }}
 */
export function evaluateStatus(statusJson, browsersJson) {
	const rawStatus = unwrap(parseMaybeJson(statusJson));
	const status = rawStatus && typeof rawStatus === "object" && !Array.isArray(rawStatus) ? rawStatus : {};
	const daemon = status.daemon && typeof status.daemon === "object" ? status.daemon : {};
	const protocol = status.protocol && typeof status.protocol === "object" ? status.protocol : {};
	const errorText = extractErrorText(status);
	const listedBrowsers = browsersFrom(browsersJson);

	const wsPort = pickNumber(
		status.ws_port,
		status.wsPort,
		status.port,
		daemon.ws_port,
		daemon.wsPort,
		daemon.port,
		status.__raw?.match?.(/ws[_ ]?port[^0-9]*(\d+)/i)?.[1],
	);
	const protocolVersion = pickString(
		status.protocol_version,
		status.protocolVersion,
		protocol.version,
		protocol.protocol_version,
		daemon.protocol_version,
		daemon.protocolVersion,
		typeof status.protocol === "string" ? status.protocol : null,
	);
	const versionSkewValue = status.version_skew ?? status.versionSkew ?? daemon.version_skew ?? daemon.versionSkew ?? protocol.version_skew;
	const versionSkew = typeof versionSkewValue === "boolean" ? versionSkewValue : null;

	const daemonExplicitFalse =
		status.daemon === false ||
		status.daemonOk === false ||
		status.ok === false ||
		status.running === false ||
		daemon.running === false ||
		status.healthy === false ||
		(typeof status.status === "string" && /error|stopped|down/i.test(status.status));
	const daemonExplicitTrue =
		status.daemon === true ||
		status.daemon === "running" ||
		status.daemon === "ok" ||
		daemon.running === true ||
		status.ok === true;
	const daemonOk = !errorText && !daemonExplicitFalse &&
		(wsPort !== null || daemonExplicitTrue || Boolean(protocolVersion));

	const connected = listedBrowsers.filter(isConnected);
	const statusBrowsers = Array.isArray(status.browsers) ? status.browsers.filter(isConnected).length : 0;
	const statusBrowserCount = pickNumber(status.connected_browsers, status.connectedBrowsers, status.browser_count) ?? statusBrowsers;
	const hasBrowserInput = browsersJson !== undefined && browsersJson !== null;
	const browserCount = hasBrowserInput ? connected.length : Math.max(connected.length, statusBrowserCount ?? 0);

	const problems = [];
	if (!daemonOk) {
		const portConflict = Boolean(errorText && /10013|EADDRINUSE|address already in use|bind|excludedportrange|占用/i.test(errorText));
		problems.push({
			code: "daemon",
			message: errorText ? `bsk 守护进程异常：${errorText}` : "bsk 守护进程未运行或不可用",
			action: portConflict
				? `${CHECK_PORT}；若端口被系统保留或占用，${RESTORE_DAEMON}`
				: `${CHECK_PORT}，${RESTORE_DAEMON}`,
		});
	} else if (wsPort === null) {
		problems.push({
			code: "daemon",
			message: "无法从 bsk status --json 读取 WS 端口",
			action: `检查 bsk 输出与守护进程状态；${CHECK_PORT}，${RESTORE_DAEMON}`,
		});
	}
	if (browserCount < 1) {
		problems.push({
			code: "no-browser",
			message: "没有已连接的浏览器实例",
			action: `打开浏览器并确认 BrowserSkill 扩展已连接；${CHECK_PORT}，${RESTORE_DAEMON}`,
		});
	}
	if (versionSkew === true) {
		problems.push({
			code: "version-skew",
			message: "bsk CLI、守护进程与浏览器扩展协议版本不一致（version_skew=true）",
			action: "更新 bsk CLI 并重启守护进程与浏览器扩展，直到协议版本一致",
		});
	}

	return {
		ok: problems.length === 0,
		daemonOk,
		wsPort,
		browserCount,
		connectedBrowserCount: connected.length,
		protocolVersion,
		versionSkew,
		problems,
	};
}

export function runBsk(args, runner = spawnSync, timeoutMs = 30_000) {
	const result = runner(process.env.BSK_BIN || "bsk", args, {
		encoding: "utf8",
		env: { ...process.env, BSK_AUTO_START: "0" },
		timeout: timeoutMs,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const stdout = result?.stdout ?? "";
	const stderr = result?.stderr ?? "";
	const error = result?.error?.message ?? (result?.status ? stderr.trim() || `exit ${result.status}` : "");
	let parsedOut = null;
	try {
		parsedOut = stdout.trim() ? JSON.parse(stdout) : null;
	} catch {
		parsedOut = null;
	}
	let parsedErr = null;
	try {
		parsedErr = stderr.trim() ? JSON.parse(stderr) : null;
	} catch {
		parsedErr = null;
	}
	return {
		ok: result?.status === 0 && !result?.error,
		status: result?.status ?? 1,
		stdout,
		stderr,
		json: parsedOut ?? parsedErr,
		error,
	};
}

/**
 * 执行 bsk 预检并返回判定结果。
 * @param {{ runner?: (command: string, args: string[], options?: object) => any,
 *   stdout?: { write(chunk: string): unknown }, stderr?: { write(chunk: string): unknown } }} options
 */
export function runPreflight({ runner = spawnSync, stdout = process.stdout, stderr = process.stderr } = {}) {
	const statusResult = runBsk(["status", "--json"], runner);
	const browsersResult = runBsk(["browsers", "--json"], runner);
	const statusInput = statusResult.json ?? (statusResult.ok ? statusResult.stdout : null)
		?? { message: statusResult.error || statusResult.stderr.trim() || "bsk status 失败", exit_code: statusResult.status };
	const browsersInput = browsersResult.json ?? (browsersResult.ok ? browsersResult.stdout : null)
		?? { message: browsersResult.error || browsersResult.stderr.trim() || "bsk browsers 失败" };
	const evaluation = evaluateStatus(statusInput, browsersInput);

	if (evaluation.ok) {
		stdout.write(
			`bsk 预检通过：WS 端口 ${evaluation.wsPort}，浏览器 ${evaluation.browserCount} 个，协议版本 ${evaluation.protocolVersion ?? "未知"}。\n`,
		);
	} else {
		stderr.write("bsk 预检未通过：\n");
		for (const problem of evaluation.problems) {
			stderr.write(`- ${problem.message}\n  修复：${problem.action}\n`);
		}
	}
	return { ...evaluation, statusResult, browsersResult };
}

export function formatPreflightFailure(evaluation) {
	const lines = ["bsk 预检未通过："];
	for (const problem of evaluation.problems ?? []) {
		lines.push(`- ${problem.message}`);
		if (problem.action) lines.push(`  修复：${problem.action}`);
	}
	return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const result = runPreflight();
	if (!result.ok) process.exitCode = 1;
}

export { BSK_URL };

import { describe, expect, it } from "vitest";
import {
	evaluateRelease,
	evaluateWatch,
	parseArgs,
	parseReviewLine,
	pollPortal,
} from "../../scripts/release-watch.mjs";

const SHA = "5c67675521ed693d3ff832796efdf727de3a69f9";
const MANIFEST_VERSION = "0.2.2";
const completeRelease = {
	tagName: MANIFEST_VERSION,
	assets: [{ name: "main.js" }, { name: "manifest.json" }, { name: "styles.css" }],
};

describe("parseReviewLine", () => {
	it("识别 Pending 状态行", () => {
		const review = parseReviewLine(`- row "Reviews"\n- row "${SHA} — Pending"`, SHA);
		expect(review.found).toBe(true);
		expect(review.status).toBe("pending");
		expect(review.errors).toBeNull();
	});

	it("识别 Completed 且零 Error，支持多行快照块", () => {
		const snapshot = [
			"- row \"Reviews\"",
			`  - text "${SHA}"`,
			'  - text "Completed"',
			'  - text "0 Errors"',
		].join("\n");
		const review = parseReviewLine(snapshot, SHA);
		expect(review.found).toBe(true);
		expect(review.status).toBe("completed");
		expect(review.errors).toBe(0);
	});

	it("识别 Completed 但带 Error 数的状态行", () => {
		const review = parseReviewLine(`${SHA} Completed · Errors: 2 · Warnings: 1`, SHA);
		expect(review.status).toBe("completed");
		expect(review.errors).toBe(2);
		expect(review.warnings).toBe(1);
	});

	it("找不到目标 SHA 时明确返回 found=false", () => {
		const review = parseReviewLine(`- row "${"a".repeat(40)} Completed 0 Errors"`, SHA);
		expect(review.found).toBe(false);
		expect(review.status).toBeNull();
	});
});

describe("pollPortal 参数", () => {
	it("snapshot 只带 --session，reload 保留 --observation/--context", () => {
		const calls: string[][] = [];
		const snapshotText = `${SHA} Completed · Errors: 0`;
		const result = pollPortal("sess-1", 5000, (args: string[]) => {
			calls.push(args);
			if (args[0] === "cooperate") {
				return {
					ok: true, status: 0, stdout: "", stderr: "", error: "",
					json: { observation_id: "obs-1", context_id: "ctx-1" },
				};
			}
			if (args[0] === "reload") {
				return {
					ok: true, status: 0, stdout: "", stderr: "", error: "",
					json: { observation_id: "obs-2", context_id: "ctx-2" },
				};
			}
			if (args[0] === "snapshot") {
				return {
					ok: true, status: 0, stdout: JSON.stringify({ observation: { text: snapshotText } }), stderr: "", error: "",
					json: { observation: { text: snapshotText } },
				};
			}
			throw new Error(`意外命令：${args.join(" ")}`);
		});
		const snapshotCall = calls.find((args) => args[0] === "snapshot");
		const reloadCall = calls.find((args) => args[0] === "reload");
		expect(snapshotCall).toEqual(["snapshot", "--session", "sess-1", "--json"]);
		expect(snapshotCall).not.toContain("--observation");
		expect(snapshotCall).not.toContain("--context");
		expect(reloadCall).toEqual([
			"reload", "--session", "sess-1", "--json",
			"--observation", "obs-1", "--context", "ctx-1",
		]);
		expect(result.text).toContain(SHA);
		expect(result.error).toBe("");
	});
});

describe("evaluateRelease", () => {
	it("校验 tag 与三项资产齐全", () => {
		expect(evaluateRelease(completeRelease, MANIFEST_VERSION).ok).toBe(true);
		const missing = evaluateRelease({ tagName: MANIFEST_VERSION, assets: [{ name: "main.js" }] }, MANIFEST_VERSION);
		expect(missing.ok).toBe(false);
		expect(missing.missingAssets).toEqual(["manifest.json", "styles.css"]);
	});
});

describe("evaluateWatch 判定", () => {
	const pendingReview = { status: "pending", errors: null };
	const passedReview = { status: "completed", errors: 0 };

	it("Pending 时继续等待", () => {
		const result = evaluateWatch({
			sha: SHA,
			kind: "prereview",
			review: pendingReview,
			now: 0,
			deadline: 1000,
		});
		expect(result.done).toBe(false);
		expect(result.ok).toBe(false);
		expect(result.reason).toBe("pending");
	});

	it("预审 Completed 且零 Error 时通过", () => {
		const result = evaluateWatch({
			sha: SHA,
			kind: "prereview",
			review: passedReview,
			now: 0,
			deadline: 1000,
		});
		expect(result.done).toBe(true);
		expect(result.ok).toBe(true);
		expect(result.reason).toBe("review-passed");
	});

	it("Completed 但有 Error 时立即失败", () => {
		const result = evaluateWatch({
			sha: SHA,
			kind: "prereview",
			review: { status: "completed", errors: 3 },
			now: 0,
			deadline: 1000,
		});
		expect(result.done).toBe(true);
		expect(result.ok).toBe(false);
		expect(result.reason).toBe("review-errors");
	});

	it("到达 deadline 仍未完成时明确超时失败", () => {
		const result = evaluateWatch({
			sha: SHA,
			kind: "prereview",
			review: pendingReview,
			now: 1000,
			deadline: 1000,
		});
		expect(result.done).toBe(true);
		expect(result.ok).toBe(false);
		expect(result.timedOut).toBe(true);
		expect(result.reason).toBe("timeout");
		expect(result.message).toContain("等待超时");
	});

	it("release 模式在门户与 GitHub Release 都满足时通过", () => {
		const result = evaluateWatch({
			sha: SHA,
			kind: "release",
			review: passedReview,
			release: completeRelease,
			manifestVersion: MANIFEST_VERSION,
			now: 0,
			deadline: 1000,
		});
		expect(result.done).toBe(true);
		expect(result.ok).toBe(true);
		expect(result.reason).toBe("release-verified");
	});

	it("交叉核验不一致（门户已完成但资产缺失或 tag 不符）时失败", () => {
		const missingAsset = evaluateWatch({
			sha: SHA,
			kind: "release",
			review: passedReview,
			release: { tagName: MANIFEST_VERSION, assets: [{ name: "main.js" }, { name: "manifest.json" }] },
			manifestVersion: MANIFEST_VERSION,
			now: 0,
			deadline: 1000,
		});
		expect(missingAsset.done).toBe(true);
		expect(missingAsset.ok).toBe(false);
		expect(missingAsset.reason).toBe("cross-check-mismatch");
		expect(missingAsset.message).toContain("styles.css");

		const wrongTag = evaluateWatch({
			sha: SHA,
			kind: "release",
			review: passedReview,
			release: { ...completeRelease, tagName: "0.2.1" },
			manifestVersion: MANIFEST_VERSION,
			now: 0,
			deadline: 1000,
		});
		expect(wrongTag.done).toBe(true);
		expect(wrongTag.ok).toBe(false);
		expect(wrongTag.reason).toBe("cross-check-mismatch");
	});

	it("release 模式门户已完成但尚未拿到 Release 信息时到时超时", () => {
		const result = evaluateWatch({
			sha: SHA,
			kind: "release",
			review: passedReview,
			manifestVersion: MANIFEST_VERSION,
			now: 1000,
			deadline: 1000,
		});
		expect(result.done).toBe(true);
		expect(result.ok).toBe(false);
		expect(result.reason).toBe("timeout");
	});
});

describe("parseArgs", () => {
	it("提供默认超时与间隔", () => {
		const options = parseArgs(["--sha", SHA, "--kind", "release"]);
		expect(options.timeoutMs).toBe(1_200_000);
		expect(options.intervalMs).toBe(30_000);
	});

	it("支持自定义超时、间隔与会话", () => {
		const options = parseArgs([
			"--sha", SHA, "--kind", "prereview",
			"--timeout-ms", "5000", "--interval-ms", "250", "--session", "abc",
		]);
		expect(options.timeoutMs).toBe(5000);
		expect(options.intervalMs).toBe(250);
		expect(options.session).toBe("abc");
	});

	it("拒绝非法 SHA 与 kind", () => {
		expect(() => parseArgs(["--sha", "abc", "--kind", "release"])).toThrow("完整");
		expect(() => parseArgs(["--sha", SHA, "--kind", "other"])).toThrow("prereview 或 release");
	});
});

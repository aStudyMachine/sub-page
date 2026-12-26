import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evaluateStatus, runPreflight } from "../../scripts/release-preflight.mjs";
import { bumpVersion } from "../../scripts/bump-version.mjs";

const okStatus = {
	daemon: true,
	ws_port: 52800,
	version_skew: false,
	protocol_version: "1.3",
};
const twoBrowsers = {
	browsers: [
		{ id: "one", label: "Chrome", connected: true },
		{ id: "two", label: "Chrome 2", connected: true },
	],
};

describe("release:preflight 判定", () => {
	it("守护进程正常、有浏览器且协议不偏斜时通过，端口取实际值", () => {
		const result = evaluateStatus({ ...okStatus, ws_port: 61000 }, twoBrowsers);
		expect(result.ok).toBe(true);
		expect(result.daemonOk).toBe(true);
		expect(result.wsPort).toBe(61000);
		expect(result.browserCount).toBe(2);
		expect(result.protocolVersion).toBe("1.3");
		expect(result.versionSkew).toBe(false);
		expect(result.problems).toEqual([]);
	});

	it("没有已连接浏览器时失败并给出连接修复动作", () => {
		const result = evaluateStatus(okStatus, { browsers: [] });
		expect(result.ok).toBe(false);
		const problem = result.problems.find((item: { code: string }) => item.code === "no-browser");
		expect(problem).toBeDefined();
		expect(problem?.message).toContain("没有已连接的浏览器");
		expect(problem?.action).toContain("Local port");
		expect(problem?.action).toContain("bsk daemon start --foreground --port");
	});

	it("version_skew=true 时判定协议不兼容", () => {
		const result = evaluateStatus({ ...okStatus, version_skew: true }, twoBrowsers);
		expect(result.ok).toBe(false);
		expect(result.versionSkew).toBe(true);
		expect(result.problems.some((item: { code: string }) => item.code === "version-skew")).toBe(true);
	});

	it("daemon 异常（含端口被占用）时失败并提示核对设备档案与 Local port", () => {
		const result = evaluateStatus(
			{
				code: null,
				message: "bind WS server on 127.0.0.1:52800 ... os error 10013",
				hint: "restore daemon",
				exit_code: 2,
			},
			twoBrowsers,
		);
		expect(result.ok).toBe(false);
		expect(result.daemonOk).toBe(false);
		const problem = result.problems.find((item: { code: string }) => item.code === "daemon");
		expect(problem).toBeDefined();
		expect(problem?.action).toContain("设备档案");
		expect(problem?.action).toContain("Local port");
		expect(problem?.action).toContain("bsk daemon start --foreground --port");
	});

	it("runPreflight 以 BSK_AUTO_START=0 调用 status 与 browsers 并输出中文结论", () => {
		const calls: string[][] = [];
		const options: Array<Record<string, string> | undefined> = [];
		const out: string[] = [];
		const runner = (command: string, args: string[], opts?: { env?: Record<string, string> }) => {
			expect(command).toBe("bsk");
			calls.push(args);
			options.push(opts?.env);
			const json = args[0] === "status" ? okStatus : twoBrowsers;
			return { status: 0, stdout: JSON.stringify(json), stderr: "" };
		};
		const result = runPreflight({
			runner,
			stdout: { write: (chunk: string) => out.push(chunk) },
			stderr: { write: () => {} },
		});
		expect(result.ok).toBe(true);
		expect(calls).toEqual([["status", "--json"], ["browsers", "--json"]]);
		expect(options.every((env) => env?.BSK_AUTO_START === "0")).toBe(true);
		expect(out.join("")).toContain("WS 端口 52800");
		expect(out.join("")).toContain("浏览器 2 个");
		expect(out.join("")).toContain("协议版本 1.3");
	});
});

describe("bump 预检硬门禁", () => {
	let root: string;

	function writeVersions() {
		writeFileSync(join(root, "package.json"), JSON.stringify({ name: "sub-page", version: "0.2.2" }, null, 2) + "\n");
		writeFileSync(join(root, "manifest.json"), JSON.stringify({ version: "0.2.2", minAppVersion: "1.15.0" }, null, 2) + "\n");
		writeFileSync(join(root, "versions.json"), JSON.stringify({ "0.2.2": "1.15.0" }, null, 2) + "\n");
		writeFileSync(
			join(root, "package-lock.json"),
			JSON.stringify({ version: "0.2.2", packages: { "": { version: "0.2.2" } } }, null, 2) + "\n",
		);
	}

	const snapshot = () => ({
		pkg: readFileSync(join(root, "package.json"), "utf8"),
		manifest: readFileSync(join(root, "manifest.json"), "utf8"),
		versions: readFileSync(join(root, "versions.json"), "utf8"),
		lock: readFileSync(join(root, "package-lock.json"), "utf8"),
	});

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "sub-page-bump-"));
		writeVersions();
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("预检失败时返回失败且所有版本文件保持原样", () => {
		const before = snapshot();
		const err: string[] = [];
		const result = bumpVersion("0.3.0", {
			root,
			checkPreflight: () => ({
				ok: false,
				problems: [{ code: "no-browser", message: "没有已连接的浏览器实例", action: "连接扩展" }],
			}),
			stdout: { write: () => {} },
			stderr: { write: (chunk: string) => err.push(chunk) },
		});
		expect(result).toBe(false);
		expect(snapshot()).toEqual(before);
		expect(err.join("")).toContain("预检未通过，未修改任何版本文件");
		expect(err.join("")).toContain("没有已连接的浏览器实例");
	});

	it("预检通过后才写入版本文件", () => {
		const out: string[] = [];
		const result = bumpVersion("0.3.0", {
			root,
			checkPreflight: () => ({ ok: true, problems: [] }),
			stdout: { write: (chunk: string) => out.push(chunk) },
			stderr: { write: () => {} },
		});
		expect(result).toBe(true);
		expect(JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")).version).toBe("0.3.0");
		expect(JSON.parse(readFileSync(join(root, "versions.json"), "utf8"))["0.3.0"]).toBe("1.15.0");
		expect(JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages[""].version).toBe("0.3.0");
		expect(out.join("")).toContain("版本已更新为 0.3.0");
	});
});

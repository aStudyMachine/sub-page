import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("release:check", () => {
	let root: string;
	const notesFile = "docs/release-notes/1.2.3.md";
	const validNotes = "## English\n\n### New\n\n- Added.\n\n## 简体中文\n\n### 新增\n\n- 新增。\n";

	function writeVersions(version: string, rootVersion?: string) {
		writeFileSync(join(root, "manifest.json"), JSON.stringify({ version }));
		writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
		writeFileSync(join(root, "versions.json"), JSON.stringify({ [version]: "1.15.0" }));
		writeFileSync(join(root, "package-lock.json"), JSON.stringify({
			version,
			packages: rootVersion === undefined ? {} : { "": { version: rootVersion } },
		}));
	}

	function check() {
		return spawnSync(process.execPath, [join(root, "scripts", "release-check.mjs")], { encoding: "utf8" });
	}

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "sub-page-release-check-"));
		mkdirSync(join(root, "scripts"));
		mkdirSync(join(root, "src", "views"), { recursive: true });
		mkdirSync(join(root, "docs", "release-notes"), { recursive: true });
		for (const filename of ["release-check.mjs", "release-version.mjs", "check-architecture.mjs"]) {
			copyFileSync(new URL(`../../scripts/${filename}`, import.meta.url), join(root, "scripts", filename));
		}
		writeVersions("1.2.3", "1.2.3");
		writeFileSync(join(root, "styles.css"), ".item { color: red; }\n");
		writeFileSync(join(root, notesFile), validNotes);
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("接受一致的正式版本", () => {
		const result = check();
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("发布版本：1.2.3");
	});

	it.each(["1.2.3.4", "01.2.3", "release"])("拒绝一致但不合法的版本 %s", (version) => {
		writeVersions(version, version);
		const result = check();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("version 必须是 x.y.z 格式");
	});

	it.each([
		["1.2.2", "1.2.2"],
		[undefined, "缺失"],
	])("报告锁文件根包版本异常 %s", (rootVersion, reportedVersion) => {
		writeVersions("1.2.3", rootVersion);
		const result = check();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(`package-lock.json（根包）：版本 ${reportedVersion}`);
	});

	it("报告嵌套源文件违规的行号及样式超限", () => {
		writeFileSync(join(root, "src", "views", "fixture.ts"),
			'element.style.color = "red";\r\ndocument.createElement("div");\r\n');
		writeFileSync(join(root, "styles.css"), "  color: red !important;\n".repeat(4));
		const result = check();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("src/views/fixture.ts:1：禁止直接改");
		expect(result.stderr).toContain("src/views/fixture.ts:2：请用 createEl / createDiv");
		expect(result.stderr).toContain("styles.css：!important 声明行超过 3 处");
	});

	it("拒绝 src 导入 Node 或 Electron 模块", () => {
		writeFileSync(join(root, "src", "views", "fixture.ts"), [
			'import fs from "node:fs";',
			'import path from "path";',
			'const electron = require("electron");',
			'import { readFile } from "fs/promises";',
		].join("\n"));
		const result = check();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("src/views/fixture.ts:1：禁止导入 Node/Electron 模块 \"node:fs\"（ADR-0005）");
		expect(result.stderr).toContain("src/views/fixture.ts:2：禁止导入 Node/Electron 模块 \"path\"（ADR-0005）");
		expect(result.stderr).toContain("src/views/fixture.ts:3：禁止导入 Node/Electron 模块 \"electron\"（ADR-0005）");
		expect(result.stderr).toContain("src/views/fixture.ts:4：禁止导入 Node/Electron 模块 \"fs/promises\"（ADR-0005）");
	});

	it("架构检查脚本可单独运行", () => {
		writeFileSync(join(root, "src", "views", "fixture.ts"), 'import fs from "node:fs";\n');
		const result = spawnSync(process.execPath, [join(root, "scripts", "check-architecture.mjs")], { encoding: "utf8" });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("src/views/fixture.ts:1：禁止导入 Node/Electron 模块 \"node:fs\"（ADR-0005）");
	});

	it("放行宿主 API 与带 path 字样的相对路径导入", () => {
		writeFileSync(join(root, "src", "views", "fixture.ts"),
			'import { Platform } from "obsidian";\nimport { joinPath } from "../utils/pathUtils";\n');
		const result = check();
		expect(result.status).toBe(0);
	});

	it("拒绝缺失的发布说明", () => {
		rmSync(join(root, "docs"), { recursive: true, force: true });
		const result = check();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(`${notesFile}：发布说明文件不存在`);
	});

	it("发布说明版本必须与 manifest 一致", () => {
		writeVersions("1.2.4", "1.2.4");
		const result = check();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("docs/release-notes/1.2.4.md：发布说明文件不存在");
	});

	it.each([
		["缺少中文段", "## English\n\n### New\n\n- x\n"],
		["顺序颠倒", "## 简体中文\n\n### 新增\n\n- x\n\n## English\n\n### New\n\n- y\n"],
		["多余 H2", "## English\n\n### New\n\n- x\n\n## 简体中文\n\n### 新增\n\n- y\n\n## Extra\n"],
	])("拒绝不合格式的发布说明：%s", (_name, content) => {
		writeFileSync(join(root, notesFile), content);
		const result = check();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("需要按顺序包含 ## English 与 ## 简体中文 两个 H2 标题");
	});

	it("拒绝没有 ### 小节的发布说明", () => {
		writeFileSync(join(root, notesFile), "## English\n\n## 简体中文\n");
		const result = check();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("至少需要一个 ### 小节");
	});
});

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("release:check", () => {
	let root: string;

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
		for (const filename of ["release-check.mjs", "release-version.mjs"]) {
			copyFileSync(new URL(`../../scripts/${filename}`, import.meta.url), join(root, "scripts", filename));
		}
		writeVersions("1.2.3", "1.2.3");
		writeFileSync(join(root, "styles.css"), ".item { color: red; }\n");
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
});

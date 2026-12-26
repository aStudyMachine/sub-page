/**
 * 一次改三处版本号，顺便同步 package-lock 里的根版本。
 *
 * 三处不同步是社区提交最常见的翻车点：manifest 与 versions 不一致会让宿主
 * 拒绝加载；package.json 不一致会让 CI 的版本守卫失败。
 *
 * 写任何版本文件之前必须先通过 bsk 预检：预检失败直接退出，版本文件保持原样。
 * 用法: npm run bump -- 0.0.2
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatPreflightFailure, runPreflight } from "./release-preflight.mjs";
import { isReleaseVersion } from "./release-version.mjs";

function readJson(root, file) {
	return JSON.parse(readFileSync(path.join(root, file), "utf8"));
}

function writeJson(root, file, value) {
	writeFileSync(path.join(root, file), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * @param {string} next
 * @param {{ root?: string, checkPreflight?: () => { ok: boolean, problems?: Array<{ message: string, action?: string }> },
 *   stdout?: { write(chunk: string): unknown }, stderr?: { write(chunk: string): unknown } }} options
 * @returns {boolean} 是否成功修改版本
 */
export function bumpVersion(next, {
	root = process.cwd(),
	checkPreflight = runPreflight,
	stdout = process.stdout,
	stderr = process.stderr,
} = {}) {
	if (!isReleaseVersion(next)) {
		stderr.write("用法: npm run bump -- <x.y.z>\n");
		return false;
	}

	// 硬门禁：预检未通过时不读取或写入任何版本文件，避免留下半升级状态。
	const usingDefaultPreflight = checkPreflight === runPreflight;
	const preflight = usingDefaultPreflight ? checkPreflight({ stdout, stderr }) : checkPreflight();
	if (!preflight?.ok) {
		// 默认预检自己已经打印了逐项问题，这里只补退出结论，避免重复刷屏。
		if (!usingDefaultPreflight) {
			stderr.write(`${formatPreflightFailure(preflight ?? { problems: [] })}\n`);
		}
		stderr.write("预检未通过，未修改任何版本文件。\n");
		return false;
	}

	const pkg = readJson(root, "package.json");
	pkg.version = next;
	writeJson(root, "package.json", pkg);

	const manifest = readJson(root, "manifest.json");
	manifest.version = next;
	writeJson(root, "manifest.json", manifest);

	const versions = readJson(root, "versions.json");
	// 只追加，不删除历史版本 —— 老用户升级时宿主会回查这张表。
	versions[next] = manifest.minAppVersion;
	writeJson(root, "versions.json", versions);

	const lockFile = "package-lock.json";
	try {
		const lock = readJson(root, lockFile);
		lock.version = next;
		if (lock.packages?.[""]) lock.packages[""].version = next;
		writeJson(root, lockFile, lock);
	} catch {
		stderr.write("没有 package-lock.json，跳过同步。先跑一次 npm install 生成它。\n");
	}

	stdout.write(`版本已更新为 ${next}（package.json / manifest.json / versions.json）\n`);
	return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const ok = bumpVersion(process.argv[2]);
	if (!ok) process.exitCode = 1;
}

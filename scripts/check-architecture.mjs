import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// 静态导入/导出、副作用导入、动态导入与 require 都覆盖（ADR-0005）。
const importPatterns = [
	/\bfrom\s+["']([^"']+)["']/g,
	/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
	/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
	/^\s*import\s+["']([^"']+)["']/g,
];

function isBlockedModule(specifier) {
	return specifier.startsWith("node:") || /^(fs|path|electron)(\/|$)/.test(specifier);
}

export function architectureErrors(rootDir = root) {
	const errors = [];
	const srcDir = path.join(rootDir, "src");
	let entries;
	try {
		entries = fs.readdirSync(srcDir, { recursive: true, withFileTypes: true });
	} catch (error) {
		if (error?.code === "ENOENT") return errors;
		throw error;
	}
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const file = path.relative(rootDir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
		const lines = fs.readFileSync(path.join(rootDir, file), "utf8").split(/\r?\n/);
		lines.forEach((line, index) => {
			for (const pattern of importPatterns) {
				for (const match of line.matchAll(pattern)) {
					const specifier = match[1];
					if (!isBlockedModule(specifier)) continue;
					errors.push(`${file}:${index + 1}：禁止导入 Node/Electron 模块 "${specifier}"（ADR-0005）`);
				}
			}
		});
	}
	return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const errors = architectureErrors();
	if (errors.length) {
		console.error(errors.join("\n"));
		process.exitCode = 1;
	}
}

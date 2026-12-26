#!/usr/bin/env node
// 校验 Markdown 里的相对链接与锚点。
// 为什么要自己写：文档治理时发现相对链接和锚点会随标题重排失效，人工核对不可靠，
// 断链要能在提交前被 CI 拦住，而不是等到读者点开才发现。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 取仓库里已跟踪的 Markdown 文件，排除依赖与临时产物。 */
function listMarkdownFiles() {
  let out;
  try {
    out = execFileSync("git", ["ls-files", "*.md"], { cwd: repoRoot, encoding: "utf8" });
  } catch {
    console.error("需要在 Git 仓库里运行，或改用其它方式列出 Markdown 文件。");
    process.exit(2);
  }
  return out.split("\n").filter((line) => line.trim() !== "");
}

/** GitHub 的标题锚点：小写、去标点、空格转连字符，同名标题追加序号。 */
function slugify(heading) {
  const base = heading
    .trim()
    .toLowerCase()
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
  return base;
}

/** 文件里所有可用的锚点集合。 */
function collectAnchors(markdown) {
  const anchors = new Set();
  const seen = new Map();
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (!heading) continue;
    const slug = slugify(heading[2]);
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return anchors;
}

/** 行内链接与图片引用。 */
function extractLinks(markdown) {
  const links = [];
  const pattern = /!?\[[^\]]*\]\(\s*<?([^)>\s]+)>?(?:\s+"[^"]*")?\s*\)/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) {
    links.push({ target: match[1], index: match.index });
  }
  return links;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

const files = listMarkdownFiles();
const anchorCache = new Map();
const problems = [];

for (const relative of files) {
  const absolute = resolve(repoRoot, relative);
  const markdown = readFileSync(absolute, "utf8");

  for (const link of extractLinks(markdown)) {
    const target = link.target;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // 外部链接不校验
    if (target.startsWith("#")) {
      const anchor = decodeURIComponent(target.slice(1));
      if (!anchorCache.has(absolute)) anchorCache.set(absolute, collectAnchors(markdown));
      if (!anchorCache.get(absolute).has(anchor.toLowerCase())) {
        problems.push(`${relative}:${lineOf(markdown, link.index)} 锚点不存在 -> ${target}`);
      }
      continue;
    }

    const [rawPath, rawAnchor] = target.split("#");
    const decodedPath = decodeURIComponent(rawPath);
    const resolvedPath = resolve(dirname(absolute), decodedPath);
    if (!existsSync(resolvedPath)) {
      problems.push(`${relative}:${lineOf(markdown, link.index)} 路径不存在 -> ${target}`);
      continue;
    }
    if (rawAnchor === undefined) continue;
    if (!statSync(resolvedPath).isFile()) continue;

    const key = resolvedPath;
    if (!anchorCache.has(key)) anchorCache.set(key, collectAnchors(readFileSync(key, "utf8")));
    const anchor = decodeURIComponent(rawAnchor).toLowerCase();
    if (!anchorCache.get(key).has(anchor)) {
      problems.push(`${relative}:${lineOf(markdown, link.index)} 锚点不存在 -> ${target}`);
    }
  }
}

if (problems.length > 0) {
  console.error(`文档链接检查失败，共 ${problems.length} 处：`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(`文档链接检查通过：${files.length} 个 Markdown 文件，无断链与失效锚点。`);

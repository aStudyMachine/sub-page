import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { architectureErrors } from "./check-architecture.mjs";
import { isReleaseVersion } from "./release-version.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const json = (file) => JSON.parse(read(file));

const version = json("manifest.json").version;
const lock = json("package-lock.json");
const versions = {
  "manifest.json": version,
  "package.json": json("package.json").version,
  "versions.json（末项）": Object.keys(json("versions.json")).at(-1),
  "package-lock.json": lock.version,
  "package-lock.json（根包）": lock.packages?.[""]?.version,
};
const errors = [];
if (!isReleaseVersion(version)) {
  errors.push("manifest.json：version 必须是 x.y.z 格式的发布版本");
}
for (const [file, actual] of Object.entries(versions)) {
  if (actual !== version) {
    errors.push(`${file}：版本 ${actual ?? "缺失"}，manifest 版本 ${version ?? "缺失"}`);
  }
}

errors.push(...architectureErrors(root));

const releaseNotesFile = `docs/release-notes/${version}.md`;
let releaseNotes;
try {
  releaseNotes = read(releaseNotesFile);
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
  errors.push(`${releaseNotesFile}：发布说明文件不存在`);
}
if (releaseNotes !== undefined) {
  const headings = releaseNotes.split(/\r?\n/)
    .filter((line) => /^##\s/.test(line))
    .map((line) => line.replace(/^##\s+/, "").trim());
  if (headings.length !== 2 || headings[0] !== "English" || headings[1] !== "简体中文") {
    errors.push(`${releaseNotesFile}：需要按顺序包含 ## English 与 ## 简体中文 两个 H2 标题`);
  }
  if (!/^###\s+\S/m.test(releaseNotes)) {
    errors.push(`${releaseNotesFile}：至少需要一个 ### 小节`);
  }
}

const guards = [
  [/\.style\.[a-zA-Z]+ *=/, "禁止直接改 .style.xxx 属性，请用 CSS 类"],
  [/document\.createElement/, "请用 createEl / createDiv"],
];
for (const entry of fs.readdirSync(path.join(root, "src"), { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
  read(file).split(/\r?\n/).forEach((line, index) => {
    for (const [pattern, message] of guards) {
      if (pattern.test(line)) errors.push(`${file}:${index + 1}：${message}`);
    }
  });
}

const limit = 3;
const count = read("styles.css").split(/\r?\n/)
  .filter((line) => /^[\t\f\v\r ]*[a-z-]+[\t\f\v\r ]*:.*!important/.test(line)).length;
console.log(`发布版本：${version}，!important 声明行：${count}/${limit}`);
if (count > limit) errors.push(`styles.css：!important 声明行超过 ${limit} 处`);

if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
}

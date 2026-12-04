import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { waitFor } from "../lib/dom.mjs";
import { menu, modal, tree } from "../lib/page.mjs";

export const slug = "import-files";
export const name = "外部文件入库与拖放导入";
export const items = "磁盘新增附件、混合文件拖入、落点、重名保留";

const rowSelector = (id) => `.sp-row[data-id="${id}"]`;

async function waitForNode(page, filePath, kind) {
  await waitFor(
    () => page.ev(`app.plugins.plugins['sub-page'].service.nodeForFilePath(${JSON.stringify(filePath)})?.kind === ${JSON.stringify(kind)}`),
    { label: `${filePath} 进入索引` },
  );
}

async function dropFiles(page, id, files, blankSurface = ".sp-tree") {
  const selector = id === null ? blankSurface : rowSelector(id);
  const point = await page.ev(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    target.scrollIntoView({ block: "nearest" });
    const bounds = target.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: ${id === null ? "bounds.bottom - 4" : "bounds.top + bounds.height / 2"} };
  })()`);
  const data = { items: [], files, dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    const { error } = await page.send("Input.dispatchDragEvent", { type, ...point, data });
    assert.equal(error, undefined);
  }
}

export async function run({ page, vault, workDir }) {
  const from = path.join(workDir, "external");
  fs.mkdirSync(from);
  const zip = path.join(from, "disk.zip");
  const note = path.join(from, "import.md");
  const image = path.join(from, "preview.svg");
  const extensionless = path.join(from, "LICENSE");
  const attachment = Buffer.from([80, 75, 3, 4, 0, 255]);
  fs.writeFileSync(zip, attachment);
  fs.writeFileSync(note, "# 外部笔记\r\n");
  fs.writeFileSync(image, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>');
  fs.writeFileSync(extensionless, "外部文件");

  fs.writeFileSync(path.join(vault, "disk.zip"), "磁盘原件");
  fs.writeFileSync(path.join(vault, "disk.md"), "# 磁盘笔记");
  fs.writeFileSync(path.join(vault, "LICENSE"), "磁盘原件");
  await waitForNode(page, "disk.zip", "attachment");
  await waitForNode(page, "disk.md", "leaf");
  await waitForNode(page, "LICENSE", "attachment");
  await tree(page).waitTitle("disk.zip");

  await dropFiles(page, null, [zip, extensionless]);
  await waitForNode(page, "disk 2.zip", "attachment");
  assert.equal(fs.readFileSync(path.join(vault, "disk.zip"), "utf8"), "磁盘原件");
  assert.deepEqual(fs.readFileSync(path.join(vault, "disk 2.zip")), attachment);
  await waitForNode(page, "LICENSE 2", "attachment");
  assert.equal(fs.readFileSync(path.join(vault, "LICENSE 2"), "utf8"), "外部文件");

  await dropFiles(page, "首页.md", [zip, note]);
  await waitForNode(page, "首页/首页.md", "parent");
  await waitForNode(page, "首页/disk.zip", "attachment");
  await waitForNode(page, "首页/import.md", "leaf");
  assert.deepEqual(fs.readFileSync(path.join(vault, "首页", "disk.zip")), attachment);
  assert.equal(fs.readFileSync(path.join(vault, "首页", "import.md"), "utf8"), "# 外部笔记\r\n");
  assert.deepEqual(fs.readFileSync(zip), attachment);

  await dropFiles(page, "项目A", [image]);
  await waitForNode(page, "项目A/preview.svg", "attachment");
  await tree(page).click("preview.svg");
  await waitFor(() => page.ev(`app.workspace.getActiveFile()?.path === "项目A/preview.svg"`),
    { label: "在 Obsidian 打开附件" });
  await waitFor(async () => (await tree(page).current()).includes("项目A/preview.svg"),
    { label: "侧栏高亮当前附件" });

  await dropFiles(page, "Java", [note]);
  await waitForNode(page, "Java/import.md", "leaf");

  const context = menu(page);
  const dialog = modal(page);
  await tree(page).contextMenu("preview.svg");
  await context.waitOpen();
  assert.ok(!(await context.items()).some((item) => /新建子页面|New sub page/i.test(item)));
  await context.click("重命名");
  await dialog.waitOpen();
  await dialog.fill("renamed.svg");
  await dialog.buttonMatching(/^确定$|^保存$|^Rename$|^Save$/);
  await waitForNode(page, "项目A/renamed.svg", "attachment");
  assert.deepEqual(fs.readFileSync(path.join(vault, "项目A", "renamed.svg")), fs.readFileSync(image));

  await tree(page).contextMenu("renamed.svg");
  await context.waitOpen();
  await context.click("移动到");
  await dialog.waitOpen();
  await dialog.fill("Java");
  await dialog.buttonMatching("/^确定$|^OK$/");
  await waitForNode(page, "Java/renamed.svg", "attachment");
  assert.ok(!fs.existsSync(path.join(vault, "项目A", "renamed.svg")));

  await page.ev(`(async () => {
    app.vault.setConfig('trashOption', 'local');
    await app.vault.createFolder('仅附件');
    await app.vault.create('仅附件/仅附件.md', '# 仅附件');
  })()`);
  await waitForNode(page, "仅附件/仅附件.md", "parent");
  await dropFiles(page, "仅附件", [image]);
  await waitForNode(page, "仅附件/preview.svg", "attachment");
  await tree(page).contextMenu("仅附件");
  await context.waitOpen();
  await context.click("删除");
  await dialog.waitOpen();
  assert.equal(await page.ev(`document.querySelector('.modal .checkbox-container')?.classList.contains('is-enabled')`), false);
  await dialog.button("删除");
  await waitFor(() => !fs.existsSync(path.join(vault, "仅附件", "仅附件.md")), { label: "配对笔记被删除" });
  await waitForNode(page, "仅附件/preview.svg", "attachment");
  assert.ok(fs.existsSync(path.join(vault, "仅附件", "preview.svg")));

  await tree(page).contextMenu("preview.svg");
  await context.waitOpen();
  await context.click("删除");
  await dialog.waitOpen();
  await dialog.button("删除");
  await waitFor(() => !fs.existsSync(path.join(vault, "仅附件", "preview.svg")), { label: "单独删除附件" });

  await page.ev(`(async () => {
    await app.vault.createFolder('空根');
    await app.plugins.plugins['sub-page'].applyPageRoot('空根');
  })()`);
  await dropFiles(page, null, [zip], ".sp-empty");
  await waitForNode(page, "空根/disk.zip", "attachment");
  assert.deepEqual(fs.readFileSync(path.join(vault, "空根", "disk.zip")), attachment);
}

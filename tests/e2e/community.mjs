import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isReleaseVersion } from "../../scripts/release-version.mjs";
import { clickElement, waitFor } from "./lib/dom.mjs";
import { cleanupWorkDir, createSession, locateObsidian, openTree, prepareProfile } from "./lib/obsidian.mjs";
import { tree } from "./lib/page.mjs";

const entry = { id: "sub-page", name: "Sub Page", repo: "aStudyMachine/sub-page", author: "aStudyMachine" };
const settings = { defaultView: "card", defaultSort: "manual", confirmDelete: false, expandedIds: ["Atlas"] };
const order = { roots: { "": { "": ["Zulu.md", "Atlas"], Atlas: ["Beta.md", "Alpha.md"] } } };
const expectedRows = ["Zulu.md", "Atlas", "Atlas/Beta.md", "Atlas/Alpha.md"];

function evaluate(page, fn, ...args) {
  return page.ev("(" + fn + ")(..." + JSON.stringify(args) + ")");
}

async function initialize(page) {
  const trust = "document.querySelector('.modal.mod-trust-folder')";
  await waitFor(async () => {
    if (await page.ev("!!" + trust)) {
      const button = "[..." + trust + ".querySelectorAll('button')].find(b => /信任.*启用|trust.*enable/i.test(b.textContent))";
      await clickElement(page, button, "left", "信任并启用按钮");
      return false;
    }
    return page.ev("!!app.workspace.layoutReady");
  }, { timeout: 15000, interval: 400, label: "隔离库已信任且工作区就绪" });
  await page.ev("(async () => { await app.plugins.setEnable(true); return true; })()");
  await page.ev(`(() => {
    const win = require('electron').remote.getCurrentWindow();
    win.setSkipTaskbar(true);
    win.setOpacity(0);
    win.showInactive();
  })()`);
}

async function withVault(exe, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sub-page-community-"));
  let session;
  try {
    const vault = path.join(dir, "vault");
    fs.mkdirSync(path.join(vault, ".obsidian"), { recursive: true });
    fs.mkdirSync(path.join(vault, "Atlas"));
    fs.writeFileSync(path.join(vault, ".obsidian", "community-plugins.json"), "[]");
    for (const note of ["Atlas/Alpha", "Atlas/Beta", "Zulu"]) {
      fs.writeFileSync(path.join(vault, note + ".md"), "# " + path.basename(note) + "\n");
    }
    const { profile } = prepareProfile(dir, vault, null);
    session = await createSession({ exe, profile, initialize });
    console.log("Obsidian", await session.page.ev("app.version ?? require('electron').remote.app.getVersion()"));
    await run(session.page, path.join(vault, ".obsidian", "plugins", entry.id));
  } finally {
    try {
      await session?.stop();
    } finally {
      cleanupWorkDir(dir);
    }
  }
}

async function openCatalog(page) {
  await page.ev(`(async () => {
    app.setting.shouldUsePopout = () => false;
    app.setting.open();
    await app.setting.openTabById('community-plugins');
  })()`);
  const browse = "[...document.querySelectorAll('.vertical-tab-content button')].find(b => /^(浏览|Browse)$/.test(b.textContent.trim()))";
  await waitFor(() => page.ev("!!(" + browse + ")"), { label: "社区插件浏览按钮" });
  await page.ev(`(() => {
    const electron = require('electron').remote;
    const existing = new Set(electron.BrowserWindow.getAllWindows().map(win => win.id));
    const open = window.open;
    window.open = function (...args) {
      window.spCatalog = open.apply(this, args) ?? window;
      return window.spCatalog === window ? null : window.spCatalog;
    };
    try {
      window.spCatalog = window;
      (${browse}).click();
    } finally {
      window.open = open;
    }
    for (const win of electron.BrowserWindow.getAllWindows()) {
      if (existing.has(win.id)) continue;
      win.setSkipTaskbar(true);
      win.setOpacity(0);
    }
  })()`);
  const input = "spCatalog.document.querySelector('.community-modal-search-input, .community-modal-search input, input[type=search]')";
  await waitFor(() => page.ev("!!(" + input + ")"), { label: "社区插件搜索输入框" });
  await page.ev(`(() => {
    const input = ${input};
    input.value = ${JSON.stringify(entry.name)};
    input.dispatchEvent(new spCatalog.Event('input', { bubbles: true }));
  })()`);
  const item = `[...spCatalog.document.querySelectorAll('.community-item')].find(el =>
    el.querySelector('.community-item-name')?.textContent.trim().replace(/(?:已安装|Installed)$/i, '').trim() === ${JSON.stringify(entry.name)})`;
  await waitFor(() => page.ev("!!(" + item + ")"), { timeout: 25000, label: "社区目录搜索 Sub Page" });
  // 列表项监听冒泡的鼠标事件，跨窗口派发时使用弹窗自己的构造函数。
  await page.ev(`(${item}).dispatchEvent(new spCatalog.MouseEvent('click', { bubbles: true }))`);
}

async function clickCatalogButton(page, pattern, label) {
  const button = `[...spCatalog.document.querySelectorAll('button')].find(b =>
    !b.disabled && ${pattern}.test(b.textContent.trim()))`;
  await waitFor(() => page.ev("!!(" + button + ")"), { timeout: 15000, label });
  await page.ev("(" + button + ").click()");
}

function installedVersion(dir) {
  const manifest = path.join(dir, "manifest.json");
  return fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, "utf8")).version : null;
}

function runningVersion(page) {
  return evaluate(page, id => app.plugins.plugins[id]?.manifest?.version ?? null, entry.id);
}

function catalogVersion(page) {
  return page.ev(String.raw`window.spCatalog?.document.body.innerText.match(
    /^(?:版本|version)[ \t]*[:：]?[ \t]*(\d+\.\d+\.\d+)[ \t]*(?:[（(].*)?$/im
  )?.[1] ?? null`);
}

async function checkVersion(page, dir, target) {
  await waitFor(() => installedVersion(dir) === target, { timeout: 30000, label: "磁盘版本 " + target });
  await waitFor(async () => (await runningVersion(page)) === target, { label: "运行版本 " + target });
}

async function verifyCatalog(page, dir, target, upgrade) {
  try {
    await openCatalog(page);
    await waitFor(async () => (await catalogVersion(page)) === target, {
      timeout: 15000,
      label: "社区详情显示 " + target,
    });
    if (upgrade) {
      await clickCatalogButton(page, /^(更新|Update|升级)$/i, "社区更新按钮");
    } else {
      await clickCatalogButton(page, /^(安装|Install|安装插件)$/i, "社区安装按钮");
      await waitFor(() => installedVersion(dir) === target, { timeout: 30000, label: "磁盘版本 " + target });
      await clickCatalogButton(page, /^(启用|Enable)$/i, "社区启用按钮");
    }
    await checkVersion(page, dir, target);
  } catch (error) {
    const detail = await page.ev("window.spCatalog?.document.body.innerText.slice(0, 1600)").catch(() => null);
    console.error("社区目录版本", await catalogVersion(page).catch(() => null),
      "磁盘版本", installedVersion(dir), "运行版本", await runningVersion(page).catch(() => null));
    if (detail) console.error("社区目录内容\n" + detail);
    throw error;
  }
  await page.ev("if (window.spCatalog !== window) spCatalog.close(); app.setting.close();");
  await openTree(page);
}

async function checkUpgradeState(page, dir) {
  const runtime = await evaluate(page, (id, keys) => {
    const config = app.plugins.plugins[id].settings;
    return Object.fromEntries(keys.map(key => [key, config[key]]));
  }, entry.id, Object.keys(settings));
  assert.deepEqual(runtime, settings);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "data.json"), "utf8"));
  for (const [key, value] of Object.entries(settings)) assert.deepEqual(saved[key], value, key);
  const savedOrder = JSON.parse(fs.readFileSync(path.join(dir, "order.json"), "utf8"));
  assert.deepEqual(savedOrder.roots[""], order.roots[""]);
  assert.deepEqual((await tree(page).rows()).map(row => row.id), expectedRows);
  assert.deepEqual(await tree(page).expanded(), settings.expandedIds);
}

async function main() {
  const [target, previous, ...extra] = process.argv.slice(2);
  if (!isReleaseVersion(target) || (previous !== undefined && (!isReleaseVersion(previous) || previous === target)) || extra.length) {
    throw new Error("用法：npm run test:e2e:community -- <目标版本> [上一个已发布版本]");
  }
  if (process.platform !== "win32") throw new Error("社区目录验收仅在 Windows 上运行");
  const exe = locateObsidian();
  if (!exe) throw new Error("找不到 Obsidian.exe，请设置 OBSIDIAN_EXE");

  await withVault(exe, async (page, dir) => {
    assert.equal(installedVersion(dir), null);
    await verifyCatalog(page, dir, target, false);
  });
  console.log("PASS 社区目录搜索、安装、启用", target);

  if (previous) {
    await withVault(exe, async (page, dir) => {
      await evaluate(page, async (entry, version) => {
        await app.plugins.installPlugin(entry.repo, version, entry);
      }, entry, previous);
      assert.equal(installedVersion(dir), previous);
      fs.writeFileSync(path.join(dir, "data.json"), JSON.stringify(settings));
      fs.writeFileSync(path.join(dir, "order.json"), JSON.stringify(order));
      await evaluate(page, async id => { await app.plugins.enablePluginAndSave(id); }, entry.id);
      await checkVersion(page, dir, previous);
      await openTree(page);
      await checkUpgradeState(page, dir);
      await verifyCatalog(page, dir, target, true);
      await checkUpgradeState(page, dir);
    });
    console.log("PASS 社区目录更新并保留设置、手动排序和展开状态", previous, "→", target);
  }
}

await main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

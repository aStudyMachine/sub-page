import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { PLUGIN_ARTIFACTS } from "../../../scripts/plugin-artifacts.mjs";
import { connect, sleep } from "./cdp.mjs";
import { clickElement, waitFor } from "./dom.mjs";

/** 固定的 vault id：profile 里的信任标记按 id 存，换路径不该丢信任。 */
export const VAULT_ID = "cdpprobe00000001";

export function locateObsidian() {
  const localAppData = process.env.LOCALAPPDATA;
  const programFiles = process.env.ProgramFiles;
  const candidates = [
    process.env.OBSIDIAN_EXE,
    "D:/Obsidian/Obsidian.exe",
    localAppData && path.join(localAppData, "Obsidian", "Obsidian.exe"),
    localAppData && path.join(localAppData, "Programs", "Obsidian", "Obsidian.exe"),
    programFiles && path.join(programFiles, "Obsidian", "Obsidian.exe"),
  ].filter(Boolean);

  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

export function prepareVault(workDir, sandboxDir, repoDir) {
  const vault = path.join(workDir, "vault");
  fs.cpSync(sandboxDir, vault, { recursive: true });

  // sandbox 里的产物未必等于当前源码构建，显式覆盖，避免测到上一版。
  const pluginDir = path.join(vault, ".obsidian", "plugins", "sub-page");
  fs.mkdirSync(pluginDir, { recursive: true });
  for (const file of PLUGIN_ARTIFACTS) {
    fs.copyFileSync(path.join(repoDir, file), path.join(pluginDir, file));
  }
  return vault;
}

export function prepareProfile(workDir, vaultDir, templateDir) {
  const profile = path.join(workDir, "profile");
  let templateUsed = false;

  if (templateDir && fs.existsSync(templateDir)) {
    try {
      fs.cpSync(templateDir, profile, { recursive: true });
      templateUsed = true;
    } catch {
      // 模板被占用时退回全新 profile：会多一次 24 MB 下载和信任弹窗，但还能跑。
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }
  fs.mkdirSync(profile, { recursive: true });

  // 上次运行留下的端口记录对本次没有意义。
  fs.rmSync(path.join(profile, "DevToolsActivePort"), { force: true });

  fs.writeFileSync(
    path.join(profile, "obsidian.json"),
    JSON.stringify({
      vaults: {
        [VAULT_ID]: {
          path: vaultDir.split(path.sep).join("/"),
          ts: Date.now(),
          open: true,
        },
      },
    }),
  );

  return { profile, templateUsed };
}

async function launch(exe, profile) {
  const child = spawn(
    exe,
    ["--remote-debugging-port=0", `--user-data-dir=${profile.split(path.sep).join("/")}`],
    { detached: true, stdio: "ignore" },
  );
  await once(child, "spawn");
  child.unref();
  return child.pid ?? null;
}

function profileProcesses(profile) {
  // CDP 启动失败时启动器可能已退出，按本次独立 profile 精确识别剩余进程。
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", String.raw`
    $expected = $env:SP_TEST_PROFILE
    Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%--user-data-dir=%'" |
      Where-Object {
        $_.CommandLine -match '(?:^|\s|")--user-data-dir=(?:"([^"]+)"|([^"]+?))(?:"|\s--|$)' -and
        ($Matches[1] -or $Matches[2]) -and
        (($Matches[1] + $Matches[2]).Replace('\', '/') -eq $expected)
      } |
      Select-Object -ExpandProperty ProcessId
  `], {
    encoding: "utf8",
    env: { ...process.env, SP_TEST_PROFILE: profile.split(path.sep).join("/") },
    timeout: 6000,
    windowsHide: true,
  });
  if (result.status !== 0 || result.stderr?.trim()) {
    throw new Error(`无法检查隔离实例（${profile}）：${result.error?.message ?? result.stderr}`);
  }
  return result.stdout.trim().split(/\s+/).filter(Boolean).map(Number);
}

export async function ensurePlugin(page, log = () => {}) {
  const loaded = () => page.ev(`!!window.app?.plugins?.plugins?.['sub-page']`);
  const trustOpen = () => page.ev(`!!document.querySelector('.modal.mod-trust-folder')`);
  const enable = async () => {
    const result = await page.ev(`(async () => {
      try {
        await window.app.plugins.enablePlugin('sub-page');
        return 'ok';
      } catch (error) {
        return String(error?.message ?? error);
      }
    })()`);
    if (result !== "ok") log(`enablePlugin 返回：${result}`);
    return result;
  };

  const started = Date.now();
  let trustedAt = 0;
  let enableTriedAt = 0;
  let lastError = null;

  while (Date.now() - started < 25000) {
    if (await loaded()) return;

    // 信任弹窗何时出现取决于库的加载速度，不能只查一次。
    if (await trustOpen()) {
      log("处理信任弹窗");
      let closed = false;
      for (let attempt = 0; attempt < 3 && !closed; attempt += 1) {
        // 弹窗有淡入动画，元素刚出现时点中心可能落在动画帧上，稳一下再点。
        await sleep(400);
        await clickElement(
          page,
          `[...document.querySelectorAll('.modal.mod-trust-folder button')].find((button) => button.textContent.includes('信任'))`,
          "left",
          "信任按钮",
        );
        closed = await waitFor(() => page.ev(`!document.querySelector('.modal.mod-trust-folder')`), {
          timeout: 2500,
        })
          .then(() => true)
          .catch(() => false);
      }
      if (!closed) throw new Error("信任弹窗点击 3 次仍未关闭");
      trustedAt = Date.now();
      continue;
    }

    // 点过信任后先等 Obsidian 自己加载（实测约 500 ms）；这段时间里调 enablePlugin
    // 反而会把加载打断。只有迟迟不加载、或压根没有信任弹窗（预置信任的旧 profile）
    // 时，才显式启用一次。
    const waitAfterTrust = 8000;
    const waitWithoutTrust = 3000;
    const shouldEnable =
      !enableTriedAt &&
      (trustedAt ? Date.now() - trustedAt > waitAfterTrust : Date.now() - started > waitWithoutTrust);
    if (shouldEnable) {
      enableTriedAt = Date.now();
      log("显式启用插件 sub-page");
      lastError = await enable();
    }

    await sleep(300);
  }

  throw new Error(`插件 sub-page 没有加载${lastError ? `（enablePlugin：${lastError}）` : ""}`);
}

export async function openTree(page) {
  await page.ev(`(async () => {
    await window.app.commands.executeCommandById('sub-page:open');
    return true;
  })()`);
  await waitFor(() => page.ev(`document.querySelectorAll('.sp-row').length > 0`), {
    timeout: 15000,
    label: "页面树出现",
  });
}

export async function minimize(page) {
  await page.ev(`(() => {
    const win = require('electron').remote.getCurrentWindow();
    win.setSkipTaskbar(true);
    win.minimize();
    return true;
  })()`);

  // 实测 Windows 上最小化后 isFocused() 仍可能为 true，但窗口已不可见、DOM 也失去焦点，
  // 这已经足够证明没占用户的键鼠。判据用 visible + minimized + hasFocus。
  const state = await waitFor(
    () =>
      page
        .ev(`(() => {
          const win = require('electron').remote.getCurrentWindow();
          return { minimized: win.isMinimized(), visible: win.isVisible(), focused: win.isFocused(), domFocus: document.hasFocus() };
        })()`)
        .then((value) => (value.minimized && !value.visible && !value.domFocus ? value : null)),
    { timeout: 5000, label: "窗口进入后台" },
  );

  return state;
}

export async function quit(page) {
  await page
    .ev(
      `(() => {
        setTimeout(() => require('electron').remote.app.quit(), 50);
        return true;
      })()`,
      // 退出过程中执行上下文可能被销毁，别在这里等满默认超时。
      { timeoutMs: 3000 },
    )
    .catch(() => {});
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

export async function createSession({ exe, profile, log = () => {}, initialize }) {
  let page = null;
  let pid = null;
  let mainPid = null;
  let port = null;

  const session = {
    get page() {
      return page;
    },
    get pid() {
      return pid;
    },
    get port() {
      return port;
    },
    async start() {
      try {
        const portFile = path.join(profile, "DevToolsActivePort");
        fs.rmSync(portFile, { force: true });
        pid = await launch(exe, profile);
        port = await waitFor(() => {
          const port = Number(fs.readFileSync(portFile, "utf8").split(/\r?\n/, 1)[0]);
          return port > 0 && port <= 65535 ? port : null;
        }, { timeout: 15000, label: "隔离 profile 的 CDP 端口" });
        const candidate = await connect(port);
        try {
          const owner = await waitFor(() => candidate.ev(`(() => {
            const remote = require('electron').remote;
            return remote ? { profile: remote.app.getPath('userData'), pid: remote.process.pid } : null;
          })()`), { label: "CDP 实例归属" });
          if (path.resolve(owner.profile).toLowerCase() !== path.resolve(profile).toLowerCase()) {
            throw new Error(`CDP 实例 profile 不匹配：${owner.profile}`);
          }
          mainPid = owner.pid;
          page = candidate;
        } catch (error) {
          candidate.close();
          throw error;
        }
        await waitFor(() => page.ev(`!!window.app?.plugins`), {
          timeout: 30000,
          label: "Obsidian 应用就绪",
        });
        if (initialize) {
          await initialize(page);
        } else {
          await ensurePlugin(page, log);
          await openTree(page);
          await minimize(page);
        }
      } catch (error) {
        try {
          await session.stop();
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], "隔离实例启动与清理均失败");
        }
        throw error;
      }
      log(`实例就绪（pid ${pid}，端口 ${port}）`);
    },
    async stop() {
      if (page) {
        await quit(page);
        page.close();
        page = null;
      }
      if (pid) {
        const closed = mainPid && await waitFor(() => !isRunning(mainPid), {
          timeout: 4000,
          label: "隔离 Obsidian 主进程退出",
        }).catch(() => false);
        if (!closed) {
          const remaining = profileProcesses(profile);
          for (const pid of remaining) {
            spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 5000, windowsHide: true });
          }
          if (profileProcesses(profile).length) throw new Error(`隔离实例仍在运行：${profile}`);
        }
      }
      pid = null;
      mainPid = null;
      port = null;
    },
    async restart() {
      await session.stop();
      await sleep(300);
      await session.start();
      return session;
    },
  };

  await session.start();
  return session;
}

export function cleanupWorkDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
  } catch (error) {
    // Windows 有时仍缓存 profile 里的 asar，记录残留位置供后续清理。
    if (error.code !== "EBUSY") throw error;
    console.warn(`临时目录仍被占用：${dir}（${error.message}）`);
  }
}

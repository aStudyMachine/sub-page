# CDP UI 验收框架

用 Chrome DevTools Protocol 驱动真实 Obsidian（Electron），把 `CONTRIBUTING.md` 的手动验收清单变成可重复执行的断言。

状态：Phase A（可行性验证）与 Phase B（`tests/e2e/` 框架 + `npm run test:e2e`）均已完成。当前有 13 条场景用例，见 §8。

## 1. 可行性结论

能。实测在 Windows 11 + Obsidian 1.15.0（运行时自更新到 asar 1.15.1）+ Node v24.22.1 下：

| 问题 | 结论 |
| --- | --- |
| `--remote-debugging-port` 能否启动并暴露 `/json` | 能，`/json/version` 返回 Chromium 150 / Electron 43.8.4，`/json/list` 里有 `app://obsidian.md/index.html` 页面目标 |
| 单实例锁是否挡住第二次启动 | 挡。不带 `--user-data-dir` 时新进程立刻以退出码 0 结束、端口不起来（转到已有实例）。用独立 `--user-data-dir` 可完整隔离，与用户已开的窗口互不影响 |
| 能否拿到渲染进程 DOM | 能。树、行、右键菜单、弹窗、正文块全部是普通 DOM，无原生菜单、无 canvas、无 shadow DOM |
| 能否在后台点行 / 右键 / 点菜单项 / 填输入框 | 全部能，窗口最小化后仍然有效（例外：由命令触发的弹窗需要窗口有焦点，见 §2） |
| 能否读 `data.json` 与磁盘 | 能，`fs` 直接读即可；也可以走 `app.vault.adapter.read()` |

### 对用户现有窗口的影响

- 独立 `--user-data-dir` 的实例不会读也不会写 `%APPDATA%\obsidian\obsidian.json`（已逐字节核对，未被改写），用户的库列表、插件启用状态、设置都不受影响。
- 不影响用户正在打开的观察窗口：实测探测实例启动、操作、退出的全过程里，用户实例的进程一直在，窗口标题不变。
- **唯一副作用**：新实例启动时窗口会短暂出现在前台约 0.4–0.5 秒，之后才能用 CDP 把它最小化。`--window-position=-32000,-32000`、`--hidden`、预置窗口状态文件三种办法都无法阻止这次抢焦点（Obsidian 会把越界坐标夹回屏幕内）。

## 2. 启动与清理

### 启动

```bash
# 1) 准备独立的 profile 目录，并把库登记进去（Obsidian 不会把命令行里的库路径当成"打开这个库"）
#    <profile>/obsidian.json:
#    {"vaults":{"<任意 16 位 id>":{"path":"<库绝对路径，正斜杠>","ts":<毫秒时间戳>,"open":true}}}

# 2) 启动（Obsidian 的安装目录不一定在默认位置，先按需定位 Obsidian.exe）
"<Obsidian 安装目录>/Obsidian.exe" \
  --remote-debugging-port=9223 \
  --user-data-dir="<profile 绝对路径>"
```

要点：

- **必须预置 `obsidian.json`**。只把库路径作为位置参数传进去，Obsidian 会停在 `starter.html` 欢迎页，不会打开库。
- 上面的固定端口用于单次手动探测。自动化以 `--remote-debugging-port=0` 启动，从各自 profile 的 `DevToolsActivePort` 读取系统分配的端口；同一 profile 的第二个实例仍会被单实例锁挡掉。
- 连上后先等 `typeof require('electron').remote?.getCurrentWindow === 'function' && window.app?.plugins` 为真，约 370–530 ms。之后 `.sp-row` 出现约在 740 ms（profile 已初始化过）。
- `/json/list` 里不只有应用页面：过滤条件是 `type === 'page' && url.includes('index.html')`。刚启动时会先出现 `starter.html`，还有几个 `url` 为空的内部目标，别拿 `list[0]`。
- **首启信任弹窗**：新库第一次打开会弹「你是否信任这个仓库的作者？」（`.modal.mod-trust-folder`），按钮「信任仓库作者并启用插件」。不点它插件不加载、`app.plugins.plugins` 为空，而且这个 modal 的 `.modal-bg` 会拦掉所有指针事件（`document.elementFromPoint()` 返回 `modal-bg`）——此时任何 CDP 点击都打不到下面的行和按钮。**这个弹窗在的时候最小化不彻底**：`isMinimized()` 为 true 但 `isFocused()` 仍是 true（`document.hasFocus()` 为 false），要等它关掉再最小化才干净。所以启动顺序是「先处理信任弹窗，再最小化」。
- `app.plugins.setEnable(true)` 能直接把插件加载起来（实测在一个有插件但 `loaded` 为空的 profile 上立即生效，并把 `enable-plugin-<vaultId>` 写进 localStorage），可以作为「跳过信任点击」的备选；但它不清理已经打开的信任弹窗遮罩，所以要么先点「信任」，要么在没有任何弹窗时再调它。
- 信任状态存在 profile 的 `Local Storage/leveldb` 里，键名 `enable-plugin-<vaultId>`。**复用同一个 profile 与同一个 vault id、只换 vault 路径时不会再弹信任框**（实测换库路径后插件 492 ms 自动加载）。

### 后台化

```js
const w = require('electron').remote.getCurrentWindow();
w.setSkipTaskbar(true);
w.minimize();
```

最小化后 `isMinimized() === true`、`isFocused() === false`、`document.hasFocus() === false`，并且在 3 秒内保持稳定（不会自己弹回来）。此时：

- `Input.dispatchMouseEvent` / `Input.insertText` / `Input.dispatchKeyEvent` 全部照常生效；
- 树的 DOM、`data.json`、磁盘读写的断言不受影响；
- 外部文件改动照样在 500 ms 内刷新到树里（实测 250–500 ms）；
- **由真实鼠标点击触发的弹窗**（工具栏 `+`、右键 → 重命名 / 删除 / 移动到）正常挂载，可以继续点；
- **`Page.captureScreenshot` 会挂起**（8 秒超时），`clip`、`fromSurface:false` 都救不回来（后者返回一张几乎全空的图）；
- **由命令触发的弹窗不会挂载**。`executeCommandById('sub-page:check-structure')` / `new-root` 返回成功，但 `.modal` 一个都不出现。这是 Obsidian 的 `Modal.open()` 依赖窗口焦点，不是插件的问题；只调 `focus()` 对一个已最小化的窗口无效。

需要命令弹窗或截图时，先把窗口恢复并挪出屏幕（两次调用放在同一个 `Runtime.evaluate` 里，实测 21 ms 完成）：

```js
const w = require('electron').remote.getCurrentWindow();
w.restore();
w.setBounds({ x: -32000, y: -32000, width: 1280, height: 900 });
w.focus();                     // 命令弹窗与截图都需要这一步
// 等约 600 ms，然后 executeCommandById / Page.captureScreenshot
w.minimize();                  // 做完立刻收回后台；已打开的弹窗不受影响
```

实测要点：

- 屏幕外 `restore()` 之后再截图，稳定返回 38–50 KB PNG（连续 3 轮字节数一致），界面完整（侧栏树、正文、状态栏都在）。
- 弹窗在最小化之前打开、在最小化之后依然存在，勾选框依然可点。
- 顺序很关键：**先 `restore()` 再 `setBounds()`**。窗口已最小化时单独 `setBounds()` 不生效，`restore()` 会回到上次的屏幕内坐标。两次调用在同一帧内完成，中间状态不会被绘制成可见窗口，但这一条只能从时序上判断，无法用程序证明「用户没看到一帧」。**给 Phase B 的建议：跑截图类用例前先确认用户不在赶时间的工作里**，或者干脆把这类用例留给人看。

### 清理

```js
await app.commands...;                      // 用例结束
setTimeout(() => require('electron').remote.app.quit(), 50);
```

退出耗时 150–255 ms，端口随即关闭。临时目录的 `rm -rf` 在进程完全退出前会报 `EPERM`，需重试 1–2 次（约 400 ms）才能删干净。

一个坑：profile 里那份 `obsidian-1.15.1.asar`（24 MB）在退出后仍会被系统缓存一段时间，`rm` 报 `EBUSY` / `Device or resource busy`，重试也删不掉。`tmp/` 已被 git 忽略，不影响提交；要么接受这一点，要么在下次清理时才删。

## 3. DOM 契约（实测）

| 用途 | 选择器 |
| --- | --- |
| 树容器 | `.sp-tree`（`role="tree"`） |
| 行 | `.sp-row`（`role="treeitem"`），`data-id` 是页面 id（如 `项目A/需求.md`、`Java/并发`） |
| 行标题 / 计数 | `.sp-title` / `.sp-badge` |
| 行种类 | `.sp-row.is-parent`（父页面）、`.sp-row.is-group`（分组目录） |
| 展开态 | `aria-expanded="true"` / `aria-level` / `style="--sp-depth: N"` |
| 当前页高亮 | `.sp-row.is-current` |
| 键盘焦点框 | `.sp-row.is-focused` |
| 行内图标 | `.sp-twisty`（折叠箭头，叶子保留占位、搜索隐藏）、`.sp-icon`（父页面是叠页图标或自定义图标，叶子是 lucide svg） |
| 搜索框 | `input.sp-search`（在 `.sp-toolbar` 里） |
| 新建按钮 | `.sp-toolbar .sp-icon-button` |
| 右键菜单 | `.menu` + `.menu-item`（**DOM 实现，不是原生菜单**） |
| 弹窗 | `.modal`、`.modal-title`、`input`、`button` |
| 设置类开关（删除弹窗） | `.checkbox-container`，选中态是 `is-enabled` 类（`input.checked` 恒为 false） |
| 结构检查弹窗 | `.modal` + `input.sp-check`（原生 checkbox，读 `checked`）+ `.sp-structure-row` |
| 标签页标题 | `.workspace-tab-header[data-type="markdown"]`（`.is-active` 是当前活动的那个；宿主只给它发 `file-menu`） |
| 宿主文件菜单 | `.menu` + `.menu-item`（与插件树内右键菜单同一套 DOM） |
| 正文块（列表） | `.block-language-subpages` → `.sp-block-count` / `.sp-block-list` / `.sp-block-row` / `.sp-block-title` |
| 正文块（卡片） | `.sp-block-cards` → `.sp-card` / `.sp-card-title` / `.sp-card-desc` |
| 信任弹窗 | `.modal.mod-trust-folder` |

页面里可用 `window.app`（`workspace` / `vault` / `plugins` / `commands` / `hotkeyManager`）和 `require('electron').remote`。命令用 `app.commands.executeCommandById('sub-page:xxx')` 触发，可用的有 `open` / `new-root` / `new-child` / `reveal-current` / `expand-all` / `collapse-all` / `rebuild-index` / `check-structure` / `diagnostics`。

## 4. 交互能力实测

| 操作 | 方式 | 结果 |
| --- | --- | --- |
| 点行打开笔记并高亮 | `Input.dispatchMouseEvent` 按下+抬起 | 生效，`.sp-row.is-current` 跟着走，祖先自动展开 |
| 右键弹菜单 | 同上，`button:'right'` | 生效，`.menu .menu-item` 可读可点 |
| 右键宿主的文件标签页 | 同上，`button:'right'` | 生效，宿主文件菜单可读可点。`workspace.on('file-menu')` 在这里触发，source 是 `tab-header`；后台标签页不发这个事件 |
| 点菜单项 / 弹窗按钮 | 计算 `getBoundingClientRect()` 中心后点击 | 生效（重命名、删除、新建、移动都试过） |
| 填输入框 | 先 `input.select()` 再 `Input.insertText` | 生效；用 `Input.insertText` 比逐字 `dispatchKeyEvent` 稳 |
| 勾选复选框 | 点 `.checkbox-container` | 生效，`is-enabled` 类正确切换 |
| 拖拽（真实鼠标） | `mousePressed` → 多次带 `buttons:1` 的 `mouseMoved` → `mouseReleased` | 生效，`设计` 变成 `Java/设计.md` 并落盘 |
| 拖拽（合成事件） | `new DragEvent(..., {dataTransfer})` + `dragstart/dragover/drop` | 同样生效；比真实鼠标快，但绕过了命中测试 |
| 键盘 Tab / Enter / 方向键 / Esc | `Input.dispatchKeyEvent` | 生效（Tab 进入搜索命中行、Enter 打开页面、方向键导航、Esc 清空搜索或关闭弹窗） |
| 键盘 F2 改名 / Delete 删除 | 同上 | 侧栏行聚焦时打开该行对应的弹窗。F2 在窗口捕获阶段处理，以免被宿主的 `workspace:edit-file-title` 抢先捕获 |
| 命令触发弹窗 | `executeCommandById` | 窗口有焦点时才挂载；无焦点时命令返回成功但弹窗不出现，见 §2 |
| 截图 | 窗口最小化时挂起；恢复并挪到屏幕外后正常 | 见 §2 |

## 5. 覆盖的手动清单条目

下表是 Phase A 逐条核对的结果。「已验证」表示这条的操作链路在本轮实测中走通过；「可自动化」表示机制相同、只是没逐条跑。

| 清单条目 | 结论 | 依据 |
| --- | --- | --- |
| 1–3 树结构与计数、图标、分组判定 | 已验证 | 读取各行的 `data-id` / `badge` / `is-parent` / `is-group` / `--sp-depth`，与期望的树逐项核对 |
| 4 打开页面、高亮跟随 | 已验证 | 点 `需求` 后 `getActiveFile()` 为 `项目A/需求.md`，`.sp-row.is-current` 同步 |
| 5 卡片视图 | 已验证 | 切阅读视图后读到 `.sp-block-cards`、「2 个子页面」、`设计` 无描述 / `需求` 带描述 |
| 6 列表视图与顺序 | 已验证 | `.sp-block-list` 下 `常见问题` 在 `快速开始` 之前 |
| 7–8 空状态块 | 可自动化 | 选择器与 5/6 相同，断言 `.sp-empty` 文案 |
| 9 搜索命中 | 已验证 | 输入 `内存` 后只剩 `Java/jvm/堆内存.md`，`mark` 内容为 `内存`。打开命中项后按 Esc，树视图保留已展开的祖先和活动行高亮 |
| 10 新建页面 | 已验证 | 工具栏 `+` → 填 `最终测试页` → 磁盘出现文件、正文 `# 最终测试页`、树里出现 |
| 11 改名 + 反链 | 已验证 | 右键 `项目A` → 改名 `项目A改` → 目录改名、`笔记规范.md` 变成 `[[项目A改]]` |
| 12–13 含空格 / 只改大小写 | 可自动化 | 与 11 同一条链路，断言换成文件名 |
| 14 移动到… | 可自动化 | 弹窗已实测可开可填（标题「移动页面」，输入框 placeholder 明确） |
| 15 补齐配对 | 可自动化 | 右键菜单项已实测可点（`项目A` 上出现「解除配对」说明它在父页面态） |
| 16 检查页面结构 | 已验证 | 命令 → 弹窗 → 3 个 `input.sp-check` 全默认勾选、按钮「补齐选中的 3 个」；取消一个后按钮变「补齐选中的 2 个」。**注意：命令触发需窗口有焦点，见 §2** |
| 17 定位当前页面 | 已验证 | `reveal-current` 后 `.sp-row.is-focused` 与 `.is-current` 都是 `Java/jvm/堆内存.md`，`Java`/`jvm` 自动展开 |
| 18–21 拖拽 | 18 已验证 | 真实鼠标拖拽把 `设计` 变成 `Java/设计.md` 并落盘；19–21 机制相同，19 断言 `order.json`、20 断言树不变、21 拖到空白区 |
| 22–23 删除父页面 | 已验证 | 确认弹窗展示已索引的子页面和附件数量。取消整目录删除后，目录和两个叶子保留，行降级为 `.is-group` |
| 24 删除遵循宿主偏好 | 已验证 | 在样例库分别设置库内回收站和永久删除，通过插件弹窗确认后检查原路径和 `.trash` |
| 25–26 外部改动 | 已验证 | 外部新建 250–500 ms 内出现、外部改名 500 ms 内跟上 |
| 27 重启后展开态 | 已验证 | 退出前 `.sp-row[aria-expanded="true"]` 与 `data.json` 的 `expandedIds` 都是 `["手册","项目A改","Java"]`，重启后两者一致 |

一条完整的串跑（信任 → 最小化 → 树 → 打开高亮 → 卡片 → 搜索 → 新建 → 改名 → 结构检查 → 外部改动 → 截图 → 重启）总耗时 67 s，其中重启占了约 3 s。

## 6. 仍然只能人工的部分

- **拖拽的视觉反馈**：插入位置指示线、拖到后代时的拒绝提示属于渲染样式，断言能验结果（树/磁盘不变），验不了过程中画了什么。
- **窗口抢焦点**：无法完全避免，见 §1。

## 7. 性能参考

| 阶段 | 耗时 |
| --- | --- |
| 复制 `test-vault/sandbox`（149 KB） | 12 ms |
| 启动到 `remote` 可用 | 370–530 ms |
| 启动到 `.sp-row` 出现（profile 已初始化） | 约 740 ms |
| 串跑 7 个读场景 | 约 12.2 s |
| 完整串跑（信任 + 9 条 + 重启） | 约 67 s |
| 退出到端口关闭 | 150–260 ms |

首启新 profile 时 Obsidian 会自己下载一次 `obsidian-1.15.1.asar`（24 MB）到 profile 目录，有网络请求和额外耗时。**复用预置好的 profile 模板**可以避开这一步，也顺带避开信任弹窗。

## 8. Phase B 实现（`tests/e2e/`）

### 怎么跑

```bash
npm run test:e2e          # 不可用时打印 SKIP 原因并以 0 退出
npm run test:e2e:strict   # 不可用时以 1 退出；发版前用这个
```

可选参数与环境变量：

| 用法 | 作用 |
| --- | --- |
| `--only=tree` | 只跑 slug 或文件名匹配的用例 |
| `--verbose` | 打印启动、信任、端口等步骤 |
| `SP_E2E_TRACE=1` | 打印超过 300 ms 的 CDP 调用与等待，用来定位慢在哪 |
| `SP_E2E_SANDBOX=<dir>` | 换一份样例库（默认 `test-vault/sandbox`） |
| `SP_E2E_TEMPLATE=<dir>` | 使用已初始化的 profile 模板（默认每次新建） |

不通过 `npm test` 触发：vitest 的 `include` 是 `tests/**/*.test.ts`，e2e 用 `.mjs`，两套互不影响，`npm run build` 的 `tsc` 也不会收它们。

### 覆盖范围

| 用例 | 清单条目 | 断言落点 |
| --- | --- | --- |
| `01-tree` 树结构与计数 | 1–3 | 12 行的顺序、缩进、计数、父页面/分组判定，包含 `_assets` |
| `02-open-highlight` 打开并高亮 | 4 | `getActiveFile()`、`.is-current`、展开分组不抢高亮 |
| `03-card-view` 卡片视图 | 5 | `.sp-block-cards`、2 张卡片、描述有无 |
| `04-search` 搜索命中 | 9 | 高亮、Tab 与方向键聚焦命中行、Enter/F2/Delete 指向同一命中项、Esc 清空、无结果时无可操作行 |
| `05-create-page` 新建页面 | 10 | 磁盘 `最终测试页.md`、正文 `# 最终测试页`、树里出现 |
| `06-rename-backlink` 改名反链 | 11 | 重命名输入框填满内容行、目录改名、`笔记规范.md` 里的 `[[项目A改]]` |
| `07-restart-expanded` 重启展开态 | 27 | 重启前后 DOM 的 `expandedIds` 与 `data.json` 三方一致 |
| `08-page-root` 页面根空状态 | | 空目录可新建页面，缺失目录显示设置入口 |
| `09-block-sort` 正文块排序 | 6 | 自然名称、手动顺序、保存笔记后的修改时间顺序 |
| `10-drag-between` 跨目录拖放 | 19 | 合成拖放事件验证文件移动、侧栏行位置以及 `order.json` |
| `11-delete-preference` 删除遵循宿主偏好 | 24 | 真机通过侧栏删除，分别验证库内回收站与永久删除 |
| `12-import-files` 外部文件入库与拖放导入 | 25、桌面文件导入 | 磁盘新增、混合拖入、四类落点、重名编号、字节保留和附件操作 |
| `13-tab-reveal` 标签页右键定位到页面树 | 标签页右键定位 | 宿主标签页菜单里出现「在子页面面板中定位当前文件」、点击后祖先链展开、目标行拿到焦点环与短暂高亮 |

`07` 会在自己的临时库里退出再重启，不需要额外准备。

### 实现要点

- **外部文件拖放使用 Chromium 的文件负载**。用 `Input.dispatchDragEvent` 依次发送 `dragEnter`、`dragOver`、`drop`，在 `data.files` 传入库外临时文件的绝对路径，检查目标行和写入字节。测试直接写入库目录时，等待宿主的文件事件刷新插件索引。[外部文件导入用例](../tests/e2e/cases/12-import-files.e2e.mjs)

- **每个用例一份临时库 + 独立实例**，跑完 `app.quit()` 并删除目录。库从 `test-vault/sandbox` 复制，复制后把根目录的 `main.js` / `styles.css` / `manifest.json` 覆盖进插件目录，确保测的是当前构建而不是 sandbox 里可能过期的产物。
- **默认每次新建 profile**，靠点一次信任弹窗放行（约 0.3 s）。实测复用预置信任的 profile 时，Obsidian 会在启动阶段自动加载失败并弹「插件加载失败」，需要再显式 `enablePlugin` 一次；全新 profile 走的是首启路径，更干净。
- 信任弹窗的出现时机随库加载速度变化，代码里轮询到它再点，并且间隔 400 ms 重试（淡入动画期间点中心可能落空）。
- **先核对 profile 再操作**：从 Electron 读取 `userData` 和主进程 PID，匹配本次 profile 后才初始化或请求退出。启动器 PID 可能先退出。启动失败或请求退出后主进程仍在运行时，只终止命令行明确指向本次 profile 的进程，并复查是否还有残留。
- 最小化判据是 `isMinimized() && !isVisible() && !document.hasFocus()`。Windows 上最小化后 `isFocused()` 仍可能为 `true`，不能拿它当失败条件。

### 已知限制与踩坑

- **`Input.dispatchMouseEvent` 的 `mouseMoved` 会卡 5 s**（最小化和屏幕外都一样，像是等一个永远不来的 ack）。点击只发 `mousePressed` + `mouseReleased` 即可。跨目录拖放用例通过合成事件验证落盘与顺序，鼠标命中与拖动中的视觉反馈仍需人工检查。
- **分支动画期间子行已挂载，但可能仍被裁切**。展开后要点子行时，等 `elementFromPoint()` 命中行中心再发 CDP 点击，见 [打开并高亮用例](../tests/e2e/cases/02-open-highlight.e2e.mjs)。
- **最小化可能让 Web Animations 停帧**。验收动画时，在独立实例用 `win.webContents.setBackgroundThrottling(false)`、`win.setOpacity(0)` 及 `win.showInactive()`，等待动画实际完成；普通树用例继续使用最小化窗口。
- **嵌套展开要同时看动画和结束态**。0.1.4 的父分支使用展开开始时测得的高度。如果在这 100 ms 内切换子分支，子行可能短暂被裁切，动画结束后布局恢复。改动动画时复验切换过程和最终展开状态。
- **Obsidian 的活动文件可能先于侧栏高亮更新**。打开笔记或附件后，分别等待宿主的活动文件路径和侧栏 `.is-current`。搜索场景等高亮更新后再清空搜索并检查祖先展开状态，见 [搜索用例](../tests/e2e/cases/04-search.e2e.mjs) 和 [附件导入用例](../tests/e2e/cases/12-import-files.e2e.mjs)。
- **截图没有进用例**。恢复窗口挪到屏幕外那一步无法证明用户没看到一帧，视觉项继续人工（见 §6）。需要证据时按 §2 的「后台化」手动跑一次。
- 仍未覆盖：7–8、12–15、20–21。机制都在 §5 标了「可自动化」，属于第二批。
- 插件在**复用预置信任 profile** 时的启动加载失败，是宿主加载时序问题，不改 `src/` 的前提下用「显式 enable 一次」绕开；全新 profile 不触发。
- **「等待超时：窗口进入后台」是启动阶段的抖动，不是断言失败**。这句话来自 `minimize()`：实例就绪前要退回后台，用户断言还没开始跑。连着几条同名失败时先重跑；重跑仍失败再查是不是宿主版本把窗口唤醒了。见 [§2.36](agent-lessons.md#236-e2e-报窗口进入后台是启动阶段的环境抖动)。

### 排查顺序

1. 先看 `SKIP:` / 失败信息里的原始句子，别猜。
2. `--only=<slug> --verbose` 单独复跑一条。
3. 慢或超时加 `SP_E2E_TRACE=1`，看是哪个 CDP 调用/等待卡住。
4. 确认没有遗留实例：`Get-CimInstance Win32_Process -Filter "name='Obsidian.exe'"` 里命令行含 `sp-e2e-` 的都该是 0 条。

## 9. 社区目录验收

正式版上架后，用 Windows 上的 Obsidian 和可访问社区目录及 GitHub Release 的网络执行。

```sh
npm run test:e2e:community -- 0.2.0 0.1.4
```

- 第一个参数填目标版本。首次发布省略第二个参数。有上版时，第二个参数填上一个已发布的版本，用宿主安装器将其种到独立临时库作为升级基线。
- 脚本自行创建只含少量笔记的临时库和全新 profile。全新安装走目录的搜索、安装与启用按钮，升级走目录的更新按钮。两条路径都核对磁盘和运行版本并打开页面树；升级前后还核对已保存设置、展开状态和手动顺序。顺序文件按作用域存储各子项文件名，树行 ID 则使用带路径的 ID。
- 脚本单独运行，`test:e2e:strict` 继续验证本地构建。目录测试失败时会打印阶段、目录内容和已安装版本。镜像滞后或条目暂未出现时按 [客户端目录](obsidian-community-release.md#客户端目录) 排查。
- Obsidian 可能用独立窗口承载社区目录。搜索和点击事件使用该窗口的 DOM 与事件构造函数，列表项名称需要剥除「已安装 / Installed」后再匹配。宿主更新 UI 时从真实目录检查 DOM，再修改 [验收脚本](../tests/e2e/community.mjs)。

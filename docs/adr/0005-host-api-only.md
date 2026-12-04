# ADR-0005：只用宿主公开 API，不碰 Node 与 Electron 私有能力

- 状态：已采纳
- 日期：2026-11-16

## 背景

插件的核心动作是扫描目录、建目录、改名、移动、删除。Obsidian 跑在 Electron 上，渲染进程能拿到 Node 的 `fs`、`path`，直接操作磁盘看起来更顺手：递归删除一个 `fs.rm(recursive)` 就够，原子改名也只要一次 `rename`。

另一条路是全部走 `vault` 与 `fileManager` 的公开 API。

## 决策

- 文件系统操作一律走宿主 API。可展示节点从 `vault.getAbstractFileByPath` 和 `TFolder.children` 读取。外部文件通过 `vault.createBinary` 保存原始字节，导入和附件命名的路径冲突通过 `vault.adapter.list` 检查实际目录。其他建页、改名、删除和事件监听同样在适配层调用宿主 API。
- 插件配置目录与点号开头的旧文件不进 Vault 文件索引。顺序文件通过公开的 `vault.adapter` 读写。回归测试见 [Obsidian 适配层测试](../../tests/unit/obsidianVaultAdapter.test.ts)。
- 安装 Agent Skill 时，更新已有 `AGENTS.md` 会先校验原文备份，再通过 `vault.adapter.process` 检查内容是否仍与读取时一致。Obsidian 1.15.1 的桌面适配器会原地写入，写入中断时保留备份以便恢复。安装路径应使用库内普通目录和文件，公开适配器无法可靠识别指向库外的文件系统链接。
- 用户主动删除页面或目录时调用 `fileManager.trashFile`，由 Obsidian 的删除设置决定去向。库内回收站与永久删除的行为由[真机用例](../../tests/e2e/cases/11-delete-preference.e2e.mjs)验证。
- 配对清理通过 `vault.adapter.list` 检查实际目录内容，包含宿主索引隐藏的文件。内容检查和移入回收站是两个宿主操作，外部写入可能发生在两者之间，因此自动清理通过 `vault.trash(folder, false)` 使用可恢复的库内回收站。
- `src/` 下不得出现 `node:*`、`fs`、`path`、`electron` 的 import。构建把 `electron` 与 Node 内置模块列为 external，是为了让误引入在打包时才暴露，不是许可。
- 只有 `tests/`（真实库只读冒烟）与 `scripts/`（部署、生成测试库）可以用 Node —— 它们不随插件发布。
- 这条约束落在适配层：`src/adapters/obsidianVaultAdapter.ts` 是全项目唯一接触宿主文件 API 的地方（ADR-0003）。

## 后果

- 移动端可用。Android 与 iOS 没有 Node 运行时，一旦引入 `fs`，`isDesktopOnly` 就必须改成 `true`，插件的支持范围直接砍掉一半。
- 文件和目录的改名与移动都走 `fileManager.renameFile`。启用 Obsidian 的自动链接更新后，宿主会维护指向移动目标及目录内笔记的链接。在桌面验收时，先确认旧链接已被索引，操作后检查链接解析到新路径。
- 外部程序把文件写入库目录后，由 Obsidian 识别文件并通知插件。自动化验收分别验证宿主事件触发的索引刷新和界面拖入触发的入库写入，见 [外部文件用例](../../tests/e2e/cases/12-import-files.e2e.mjs)。
- 配对目录和同名笔记需要分别改名。操作层在第二步失败时回滚第一步（ADR-0003 的四段式）。
- 代价：目录遍历只能逐层 `listFolder`，拿不到 `fs.readdir(recursive)` 那种一次性结果。实测 671 个目录 29ms，仍在可接受范围（`docs/perf-baseline.md`）。

## 验证

```bash
grep -rn 'from "node:\|from "fs"\|from "electron"' src/   # 必须无输出
```

---
name: sub-page-release
description: 准备或发布 Sub Page 的 GitHub Release，处理首次上架、已有条目的 Obsidian 社区评审，以及核验产物和客户端安装。只部署本地笔记库时使用 sub-page-vault-deploy。
---

# 发布 Sub Page

用用户授权的范围执行。计划请求交付到计划。明确授权发布后持续跟踪到评审和可执行的安装验收。先检查工作区、远端分支、目标版本和是否已有 Release 或待审条目，从已完成阶段继续。

## 发版前预检

门户环节依赖已登录的浏览器，先把这条链路跑通再动 GitHub，省掉中途排障的时间。

1. **自动预检（第一步）**。运行 `npm run release:preflight`，它以 `BSK_AUTO_START=0` 读取 `bsk status --json` 与 `bsk browsers`，要求守护进程正常、至少 1 个浏览器已连接、`version_skew=false`。**预检全绿才允许 `npm run bump`**：`scripts/bump-version.mjs` 会在写入任何版本文件前硬校验，失败即退出且版本文件保持原样。失败时按输出执行修复：核对设备档案与扩展弹窗的 Local port，并在持久宿主后台任务运行 `bsk daemon start --foreground --port <本机端口>`。
2. **浏览器与守护进程**。`bsk browsers` 要有实例；扩展记的端口未必是默认的 52800，先读扩展存储里的 `bsk_daemon_port`，守护进程用同一端口起。自动启动在受限 Job Object 下会因 breakaway 被拒，改用后台常驻任务跑 `bsk daemon start --foreground --port <扩展记的端口>`。本机固定端口由全局规则记录（agent-me 的 `AGENTS.global.md`），此处不复制数值；换端口是用户动作，只能由用户在扩展弹窗里改。判据和两种根因见 [bsk 守护进程连不上扩展的两种原因](../../../docs/agent-lessons.md#54-bsk-守护进程连不上扩展的两种原因)。
3. **门户入口**。条目管理页是 `https://community.obsidian.md/account/plugins/sub-page`，`dev.obsidian.md` 域名已不存在，不要再当入口试。
4. **元素操作**。每轮先 `bsk cooperate sync --session <id>` 取 `observation_id` 与 `context_id`，再用 `bsk step --action click --params '{"ref":"@eN"}' --observation <obs> --context <ctx> --session <id>` 点元素，`bsk reload` 同样要带这两个参数。命令细节见 [门户自动化经验](../../../docs/agent-lessons.md#51-门户自动化先确认浏览器登录态)。

## 准备与预审

1. 从同步后的 `dev` 准备候选。用 GitHub 当前正式 Release 的标签确认基线，对照标签和候选的树计算未发布变更。先跑 `npm run release:preflight` 并确认全绿，再运行 `npm run bump -- <x.y.z>`（bump 脚本自身会硬校验预检，失败不改版本文件），按 [Release 说明格式](../../../CONTRIBUTING.md#release-说明的统一格式) 更新变更记录和版本说明。
2. 依次运行 `npm ci`、`npm run release:check`、`npm test`、`npm run build`、`npm run test:e2e:strict`。`release:check` 和 GitHub 发布工作流共用，核对版本字段和本地审阅守卫。严格 e2e 需要本机 Obsidian 与 `test-vault/sandbox`。确实不具备自动化环境时，按手动清单全量验收并记录 e2e 未执行的原因。按 [手动验收清单](../../../CONTRIBUTING.md#手动验收清单) 核对变更涉及且自动化尚未覆盖的场景。涉及安装、设置或持久化时，在隔离库用候选产物验证全新安装或上版升级。部署见 [部署 Skill](../sub-page-vault-deploy/SKILL.md)。
3. **预审门禁**。已有社区条目时，把已验收的候选推到 `dev`。用户明确要求使用工作分支时，推到指定分支。使用门户 **Review branch** 提交该候选的完整 SHA。扫描是服务端异步队列，提交后立刻用有界脚本 `node scripts/release-watch.mjs --sha <完整SHA> --kind prereview --session <bsk session>` 做多源交叉核验，不再手工盯同一门户页，也不做无限等待。脚本每轮通过 `bsk cooperate sync` + `reload` + `snapshot` 读门户 Reviews 目标 SHA 状态行，状态变化主动输出并回报 owner；核对达到 `Completed` 且 Error 数为 0 才算通过，再合入 `main`。等待期并行完成不依赖评审结果的活：dry run 与三类资产校验和核验、评审状态文档整理、隔离库安装验收准备；不要干等，也不要重复点按钮。脚本固定 deadline（默认 20 分钟、30 秒间隔），超时或状态异常会明确报错并非零退出：先排查登录态、队列或证据源，再决定重跑或停在合并前，绝不把超时当通过。候选内容有改动时用新 SHA 重新预审。评审不可用时先排查登录态与队列状态，门禁仍未通过则停在合并前。首发直接进入 GitHub Release 阶段。见 [社区发布手册](../../../docs/obsidian-community-release.md#门户评审) 与 [轮询的完成判据与超时](../../../docs/agent-lessons.md#56-轮询要有完成判据交叉核验与超时退出)。

## GitHub Release

1. 已有条目先确认候选预审已通过。候选在工作分支时先合入 `dev`，再将验收通过的内容合入 `main`。用 `git rev-parse "<候选 SHA>^{tree}" 'main^{tree}'` 核对两个树 ID 相同后再推送 `main`。在 `main` 手动运行 Release 工作流的 `dry_run=true`。核对运行的提交 SHA，记录运行链接、各资产校验和与 `checksums_digest`。用同一 SHA 的干净源码构建，运行 `node scripts/release-checksums.mjs . <checksums_digest>` 自动比对。构建输入与运行时差异的排查见 [构建证明](../../../docs/obsidian-community-release.md#构建证明)。
2. 给该 SHA 创建并推送精确的 `x.y.z` 标签。从同一 SHA 运行 `dry_run=false`，传入上一步的 `expected_checksums_digest`。工作流会核对 tag 指向和资产校验和。若 `main` 或候选已变化，重新核对差异并跑 dry run。
3. 下载三项独立资产，运行 `node scripts/release-checksums.mjs <下载目录> <checksums_digest>`。逐个核验构建证明，命令见 [构建证明](../../../docs/obsidian-community-release.md#构建证明)。Release 落地后用 `node scripts/release-watch.mjs --sha <发布SHA> --kind release --session <bsk session>` 做多源交叉核验：脚本同时核对门户评审 Completed 且 Error 为 0，以及 `gh release view <manifest版本> --repo aStudyMachine/sub-page --json tagName,assets` 的 tag 与三项资产齐全。状态变化即输出并主动回报 owner；等待期并行整理评审状态文档、准备隔离库安装验收；超时或交叉核验不一致会非零退出，先核实证据再继续，不能把单一边结果当结论。

## 社区评审与安装

1. 首次提交时，在已登录的开发者门户关联 GitHub，确认账号和仓库，由用户确认需要其本人同意的声明。提交公开仓库，等正式报告通过后发布条目。已有条目使用 **Check for new releases**，跟踪目标版本的正式报告。登录态或自动刷新异常时，查阅 [门户自动化经验](../../../docs/agent-lessons.md#51-门户自动化先确认浏览器登录态)。
2. 用 `node scripts/release-watch.mjs --sha <目标SHA> --kind release --session <bsk session>` 做多源交叉核验，不再手工刷新或只盯门户同一页：脚本读目标版本报告状态行并交叉核验 GitHub Release 与三项资产，核对达到 `Completed`、零 Error、Build verification Pass。状态变化主动输出并回报 owner；等待期并行整理评审状态文档、准备隔离库安装验收。固定 deadline 到点仍无结论会非零退出，按超时处理排查登录态/队列/证据源，不无限等待。正式版触发 Error 时，修复后升版并按授权发布。记录 Warning、Recommendation 及其处理结果。
3. 验证公开条目。运行 `npm run test:e2e:community -- <目标版本> [上一个已发布版本]`，已有上版时传两个版本。Windows 自动化不可用时，用隔离库手动验收检索、安装、启用、适用的升级及数据保留。目录版本滞后时，按 [客户端目录](../../../docs/obsidian-community-release.md#客户端目录) 核对镜像、持续复验并记录仍待验证的路径。
4. 把候选和正式 SHA、评审结果、构建验证及实际安装路径补到 [已发布版本的评审状态](../../../docs/obsidian-community-release.md#已发布版本的评审状态)。汇报版本、GitHub/社区链接、各笔推送目标、正式报告、资产核验和两类 e2e 或相应手动验收的结果。

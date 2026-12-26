# Obsidian 社区发布手册

发版步骤见 [Sub Page 发布 Skill](../.agents/skills/sub-page-release/SKILL.md)。这里说明如何定位各阶段的状态和核对证据。

## 门户评审

| 场景 | 入口 | 核对内容 |
| --- | --- | --- |
| 首次上架 | 公开 GitHub Release 后，在开发者门户关联 GitHub，再用 **New plugin** 提交仓库 | 默认分支 manifest、对应的精确 `x.y.z` 标签和三个独立资产。正式报告通过后在门户点击 **Publish** |
| 已有条目预审（发版硬门禁） | 条目管理中的 **Review branch** | 输入已推送的候选提交完整 SHA。等待该 SHA 的报告达到 `Completed` 且零 Error 后再合入 `main` |
| 已有条目发正式版 | 条目管理中的 **Check for new releases** | 目标版本正式报告 `Completed`、零 Error、Build verification Pass |

**Review branch** 扫描候选 SHA 的源代码和依赖。**Build verification** 在正式评审中重建源码并比对 GitHub Release 资产。打标签前，用同一 SHA 的干净构建与 GitHub dry run 核对三个资产的校验和。 [条目管理指南](https://docs.obsidian.md/community-directory/manage-entry)

条目管理页固定是 `https://community.obsidian.md/account/plugins/sub-page`，`dev.obsidian.md` 这个域名已不存在。扫描在服务端异步执行，触发后用有界轮询读目标版本的状态行并做多源交叉核验，不要重复点按钮。 [轮询的完成判据与超时](agent-lessons.md#56-轮询要有完成判据交叉核验与超时退出)

`Pending` 和 “A scan has been queued” 表示进入队列。**Check for new releases** 可能跳到确认页。返回条目页刷新，按版本或候选 SHA 打开对应报告。Warning 和 Recommendation 可逐项评估。主动删除页面遵循宿主偏好，自动清理空目录固定走库内回收站以便恢复，剪贴板写入由用户操作触发。修复正式版的 Error 需要升版。 [空目录清理决策](adr/0005-host-api-only.md) [首次提交指南](https://docs.obsidian.md/Plugins/Releasing/Submit%20your%20plugin)

## 构建证明

Release 必须单独提供 `main.js`、`manifest.json`、`styles.css`。每项是独立的证明对象。0.1.0 曾只证明 ZIP，门户因此提示独立资产缺证明。0.1.1 移除 ZIP 并给每项生成证明。

`node scripts/release-checksums.mjs <目录>` 对资产的原始字节计算 SHA-256，再对固定顺序、固定 LF 的校验和清单计算 `checksums_digest`。在命令最后传入预期的 `checksums_digest` 可在不匹配时直接失败。干净构建要对齐源码 SHA、锁文件和内嵌 Markdown 的字节（`.gitattributes` 固定 LF）。0.1.4 的本机 Node 24 和 CI Node 22 产物逐字节一致。以后如有差异，先对齐源码和行尾，再用工作流指定的 Node 版本重建。正式工作流的预期值取同一 SHA 的 dry run。

门户正式报告的 RELEASES 段只列出 `main.js` 与 `styles.css` 的 artifact attestation，`manifest.json` 的证明要本地用 `gh attestation verify` 单独核对。

下载完 Release 后，分别对三个文件运行下面的命令。替换 `FILE` 和 `RELEASE_SHA` 为实际路径和标签解引用后的完整提交 SHA。

```sh
gh attestation verify "FILE" --repo aStudyMachine/sub-page \
  --source-digest "RELEASE_SHA" --source-ref refs/heads/main \
  --signer-workflow aStudyMachine/sub-page/.github/workflows/release.yml
```

随后看门户中该版本的 **Build verification**。这一项核对的是门户重建结果，GitHub attestation 核对的是下载文件的构建来源。

## 客户端目录

社区网站版本、官方目录镜像和客户端搜索可能在不同时间更新。客户端搜不到时，先核对镜像里的 `id: sub-page` 和 `repo: aStudyMachine/sub-page`；能搜到但只有旧版时，记录客户端实际显示的版本并等待后续同步。用隔离库验收客户端搜索、安装、启用和升级，命令与判据见 [社区目录验收](ui-cdp-harness.md#9-社区目录验收)。 [Sub Page 社区页面](https://community.obsidian.md/plugins/sub-page) [官方目录镜像](https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugins.json)

镜像待同步期间，可通过隔离 Obsidian 实例调用宿主安装器做补充验证。0.1.1 在 Obsidian 1.15.1 通过 `app.plugins.installPlugin(repo, version, entry)` 验证了下载、启用及从 0.1.0 升级。调用前确认宿主内部方法在实例中可用。该次安装的 `main.js` 带有宿主追加的换行与 `/* nosourcemap */`，Release 原始字节应取直接下载的资产。汇报时分别记录宿主安装器和社区目录按钮的验证结果。

## 已发布版本的评审状态

这里只记评审与构建的证据；每个版本改了什么见 [CHANGELOG](../CHANGELOG.md) 与 `docs/release-notes/<version>.md`。

| 版本 | 评审 SHA | Error / Warning / Recommendation | Build verification | 证据 |
| --- | --- | --- | --- | --- |
| 0.1.0 | 首次上架，正式评审 | 0 / 13 / 4 | Pass | [Release](https://github.com/aStudyMachine/sub-page/releases/tag/0.1.0) |
| 0.1.1 | 预审 + 正式评审 | 0 / 2 / 1 | Pass | [Release](https://github.com/aStudyMachine/sub-page/releases/tag/0.1.1) |
| 0.1.2 | 正式评审 | 0 / 2 / 1 | Pass（`main.js` 字节级复现） | [Release](https://github.com/aStudyMachine/sub-page/releases/tag/0.1.2) |
| 0.1.3 | 预审 `c307fe7`，正式 `7d7c4e8` | 0 / 3 / 1 | Pass | [Release](https://github.com/aStudyMachine/sub-page/releases/tag/0.1.3) |
| 0.1.4 | 候选 `c5cec258e1e279f423b464f41b1fb02531c6049f`，正式 `14b81929883942147825a38867bc5776fc552f75` | 0 / 1 / 1 | Pass（`main.js` 字节级复现） | [Release](https://github.com/aStudyMachine/sub-page/releases/tag/0.1.4) · [Dry run](https://github.com/aStudyMachine/sub-page/actions/runs/46349493941) · [正式构建](https://github.com/aStudyMachine/sub-page/actions/runs/46349596587) |
| 0.2.0 | 候选 `46b587b8f8dc7dc44be6aee7951ac6f5fa3050f1`，正式 `1e476943929a4d43c8ef15887513f70f586e890e` | 0 / 2 / 1 | Pass（`main.js` 字节级复现） | [Release](https://github.com/aStudyMachine/sub-page/releases/tag/0.2.0) · [Dry run](https://github.com/aStudyMachine/sub-page/actions/runs/47396593938) · [正式构建](https://github.com/aStudyMachine/sub-page/actions/runs/47396782977) |
| 0.2.1 | 候选 `0a5ce51efdc0fea44c8ad91d456a25e01c61a1c6`，正式 `d6c262c65092ea9c79d9800e87d2449a93d22c34` | 0 / 1 / 1 | Pass（`main.js` 字节级复现） | [Release](https://github.com/aStudyMachine/sub-page/releases/tag/0.2.1) · [Dry run](https://github.com/aStudyMachine/sub-page/actions/runs/49824143281) · [正式构建](https://github.com/aStudyMachine/sub-page/actions/runs/49824498983) |
| 0.2.2 | 候选 `5c67675521ed693d3ff832796efdf727de3a69f9`，正式 `92b1eae` | 0 / 1 / 1 | Pass（`main.js` 字节级复现） | [Release](https://github.com/aStudyMachine/sub-page/releases/tag/0.2.2) · [Dry run](https://github.com/aStudyMachine/sub-page/actions/runs/51921186918) · [正式构建](https://github.com/aStudyMachine/sub-page/actions/runs/51921275985) |

逐版的补充事实：

- 0.1.1：镜像待同步期间完成宿主直接安装与从 0.1.0 升级的验证；三个独立资产各自生成构建证明。
- 0.1.2：保留的 Recommendation 是剪贴板访问；`main.js` 字节级复现。
- 0.1.3：第三条 Warning 指向从依赖对象取出的翻译回调，调用方传入箭头函数，保留了插件实例的绑定。三个发布资产的校验和与 dry run 一致。
- 0.1.4 与 0.2.0：三个发布资产均与本机干净构建及 dry run 校验和一致，构建证明均通过；Obsidian 1.15.0 隔离库通过社区目录搜索、全新安装和启用，以及从上一版本更新并保留设置、手动排序和展开状态。
- 0.2.1：候选预审与正式评审都只报同一条 Warning（`src/adapters/obsidianVaultAdapter.ts:63` 的 `Vault.trash()`），按 [ADR-0005](adr/0005-host-api-only.md) 记录的理由保留；Recommendation 仍是剪贴板访问。正式报告的 RELEASES 段确认 `main.js` 与 `styles.css` 的 GitHub artifact attestation，`manifest.json` 的证明由本地 `gh attestation verify` 核对。三个资产的校验和与 dry run 的 `checksums_digest` 一致。社区目录页当前版本已是 0.2.1，Obsidian 1.15.0 隔离库通过社区目录搜索、全新安装和启用，以及从 0.2.0 更新并保留设置、手动排序和展开状态。
- 0.2.2：候选预审与正式评审都只报同一条 Warning 与同一条 Recommendation，三个资产的校验和与 dry run 的 `checksums_digest` 一致，本地 `gh attestation verify` 逐项通过。Obsidian 1.15.0 隔离库通过社区目录搜索、全新安装与启用，以及从 0.2.1 更新并保留设置、手动排序和展开状态。

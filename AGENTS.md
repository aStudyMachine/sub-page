# Sub Page — 给 agent 的项目说明

Obsidian 插件：把已有笔记库变成一棵 Notion 式页面树。侧栏树 + 正文里的 ```subpages 代码块，共用一份索引。

## 先读什么

- 动手前对齐用词：`GLOSSARY.md`
- 判断某个行为算不算需求：`docs/spec/sub-page-spec.md`
- 要改页面模型、路径 ID、分层边界、顺序文件或宿主 API 接入：先读 `docs/adr/`
- 要写代码、改界面、跑验收：`CONTRIBUTING.md`
- 踩坑先查：`docs/agent-lessons.md`
- 发版与社区评审：`.agents/skills/sub-page-release/SKILL.md` 与 `docs/obsidian-community-release.md`

完整文档地图见 [CONTRIBUTING.md 的「文档地图」](CONTRIBUTING.md#文档地图)。

## 三条硬约束

1. **`release.yml` 用 `workflow_dispatch` 触发，而 `workflow_dispatch` 只有在 workflow 文件已存在于默认分支时才可用**。所以「先合 main」是发版的前置条件，不是可选项。
2. **已有社区条目时，正式发布前必须用门户 Review branch 预审已推送的候选提交 SHA，报告 `Completed` 且零 Error 才能合 `main`**。修复后用新 SHA 重新预审。候选默认在 `dev` 准备，详见[发布 Skill](.agents/skills/sub-page-release/SKILL.md)。
3. **社区评审的 Error 级问题会让插件在社区目录里搜不到，而且同版本重发不会重跑评审**。修完必须再升一个版本号，不能靠重发原版本。

## 分支约定

- `dev` 是公共开发分支。开工前同步 `origin/dev`，默认直接在 `dev` 开发，按用户授权提交和推送。
- 只有用户明确要求时才从 `dev` 创建工作分支。发布时将验收通过的内容从 `dev` 合入 `main`。

## 代码约定

- 界面不碰 Vault：读走 `plugin.service`，写走 `plugin.service.operations`。这条是 `docs/adr/0003` 的核心，破了就会出现侧栏与正文块不一致。
- 路径换算只在 `src/utils/pathUtils.ts` 与 `src/models/pageId.ts` 里做，别处不要拼路径。
- `src/` 里不许出现 `node:*` / `fs` / `path` / `electron`（ADR-0005）：一旦引入，移动端立刻不可用，改名也不再维护双链。
- 注释写「为什么」。
- 文案走 `plugin.t("key")`，中英两份都要补；`npm test` 里的 i18n 用例会比对两张表的键集合。
- 中文只留一份，在 `src/i18n.ts` 的中文表里；调用点不要抄兜底串，用 `translate()` 退到中文表（见 CONTRIBUTING.md 的「数据安全约定」与「代码风格」）。
- 写文件走校验写入（`writeVerifiedText`），写入以磁盘内容为基；顺序文件弄丢只能靠重建索引重排。

## 文档约定

- **文档不是操作日志**：记录最终知识、稳定事实与重要决策，不记 Agent 做过什么；过程与进度交给 Git。
- **代码是实现事实的第一依据**：架构与模块文档必须与当前实现一致，冲突时以代码为准并回头改文档。
- **不制造文档**：没有独立维护价值的内容不单独成文件，能并入已有文档就并入。
- 调整文档结构（新增 / 合并 / 迁移 / 删除）时，同步更新 `CONTRIBUTING.md` 的文档地图与各处引用。
- 改动标题或移动文件后跑 `npm run check:docs`，相对链接与锚点由脚本校验，CI 也会跑。

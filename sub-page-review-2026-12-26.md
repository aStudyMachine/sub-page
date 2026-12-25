# Sub Page 仓库改进建议

审阅日期：2026-12-26
审阅对象：团队仓库 `sub-page`（当前 `0.2.1`，提交 `d6c262c`）

## 结论摘要

仓库整体质量明显高于一般 Obsidian 插件：领域模型、操作补偿、顺序文件校验写入、i18n 键表、CDP 端到端验收和发布门禁都有明确设计，单测规模也可观。本次没有发现大面积的实现失控，问题主要集中在**边界场景、规格与实现漂移、启动时序和跨层约束**上。

最值得先处理的是 **R1**：当「页面根」本身是一个配对目录时（例如把页面根设为演示库的 `Studio Atlas`），扫描器会把根目录的同名笔记当成普通叶子，导致根页面的子页面全部变成同级，并且对这篇笔记执行「新建子页面」会把笔记再嵌套一层。这是会改变磁盘结构的真实风险，不只是显示问题。

## 验证基线

本次只做只读审阅，未改动仓库业务代码。执行结果：

```bash
npm ci                 # 成功
npm test               # 22 个测试文件通过，309 passed / 7 skipped
npm run build          # tsc + esbuild 通过
npm run release:check  # 通过，!important 0/3
```

`tests/e2e` 需要 Windows + 真实 Obsidian，本环境未执行；本次结论不依赖 e2e 结果。R1 用临时 `FakeVault` 用例复现后已删除该临时文件，仓库保持干净。

## 优先级总览

| 编号 | 优先级 | 主题 | 主要影响 | 改动面 |
| --- | --- | --- | --- | --- |
| R1 | P0 | 页面根是配对目录时层级错位，可能把笔记嵌套成 `X/X/X.md` | 结构损坏风险 | 扫描器 + 根页面语义 |
| R2 | P1 | CI 未执行 `release:check` 与 ADR-0005 架构守卫 | 发布返工 | CI / 脚本 |
| R3 | P1 | 仓储层与适配层仍有硬编码中文，英文界面会漏中文 | 双语正确性 | 跨层 |
| R4 | P1 | 「移动到…」是自由文本输入，不是规格要求的目标列表 | 高频操作体验 | 弹窗 |
| R5 | P1 | 启动时先扫描后订阅事件、后注册视图/块，存在事件丢失与首屏错误 | 启动正确性 | 服务 + 入口 |
| R6 | P1 | 保存任意笔记会清空全部可见行的元数据缓存并整树重绘 | 大库性能 | 服务 + 视图 |
| R7 | P1 | 菜单/视图直接访问 Vault，违反 ADR-0003 | 架构一致性 | 组件 / 服务 |
| R8 | P2 | `expandedIds` 删除后不清理，且比较是 O(n²) | 数据卫生 | 设置 / 删除路径 |
| R9 | P2 | 弹窗提交失败仍关闭，用户输入丢失 | 失败恢复 | 弹窗基类 |
| R10 | P2 | `Backspace` 在非 macOS 上也会删除页面 | 误删风险 | 键盘映射 |
| R11 | P2 | 发布前没有校验 `release-notes/<version>.md` | 发布可靠性 | 发布脚本 |
| R12 | P2 | `hints` 的 localStorage 读写没有按规格吞异常 | 启动稳定性 | 单文件 |

P3 清单见文末，主要是文档漂移、死代码、可访问性和长期优化，不建议和上面几项混在一起做。

---

## P0

### R1. 页面根是配对目录时，根笔记被当成叶子，层级与写操作都会错

**证据**

- 扫描器在根层刻意不识别同名笔记：`selfFile = depth === 0 ? null : …`，见 [pageScanner.ts](file:///workspace/sub-page-i6hw57bb/src/repository/pageScanner.ts#L70-L74)。
- 用 `FakeVault` 以 `Project` 为页面根、放入 `Project/Project.md`、`Project/Child.md`、`Project/Design/Design.md`，实际得到：
  - `roots = ["Child.md", "Design", "Project.md"]`
  - `Project.md` 是 `kind: "leaf"`，`parentId: null`
  - `Child.md` 与 `Design` 也是根节点
- 演示库本身就有 `Studio Atlas/Studio Atlas.md`，而 [demo-vault.md](file:///workspace/sub-page-i6hw57bb/docs/demo-vault.md#L25) 明确指导把页面根设为 `Studio Atlas`。
- 叶子配对时目标目录是 `dirname(原笔记) + node.title`，见 [pageOperationService.ts](file:///workspace/sub-page-i6hw57bb/src/core/pageOperationService.ts#L533-L538)。因此对 `Project/Project.md` 这个「假叶子」执行「新建子页面」，会把笔记移动到 `Project/Project/Project.md`，再在 `Project/Project/` 下建子页。这是磁盘结构层面的错误。
- 同一个错误也会出现在正文块：`nodeForSourcePath` 找到的是叶子，块显示「还不是父页面」，按钮会触发上述配对。

**建议**

先把它当成防数据破坏的热修，并补一条回归用例：

1. 在 `scan` 的根层识别同名笔记，明确「页面根自身不是页面」的语义。最小改动是把根层的同名笔记从树中排除（或显示为不可拖拽的说明行），不要把它暴露成可配对的叶子。
2. 同步阻止对页面根同名笔记执行 `pairLeaf` / 「新建子页面」，直到页面根切回上一级。仅在 UI 上禁用不够，操作层也要拒绝。
3. 中期用 ADR 决定是否把页面根建模成真正的根页面。若要支持，推荐新增一个根页面节点（id 用相对根目录的笔记路径，例如 `Project.md`），子项的排序作用域仍映射到根作用域 `""`；这需要引入独立的 `orderScope`，不要在 `PageNode` 里复用 `parentId` 当排序键。
4. 回归测试至少覆盖：
   - `scan(FakeVault, "Project")` 不再产生可配对的 `Project.md` 叶子；
   - 对根层笔记执行新建子页面被拒绝，磁盘不出现 `Project/Project/Project.md`；
   - 演示库把页面根设为 `Studio Atlas` 时，树根与磁盘结构都不变。

**理由**

这是唯一一个会直接改变用户磁盘结构、且命中文档化使用场景的问题。即使短期内选择「根笔记不显示」，也比保留一个可被误操作的假叶子安全。

---

## P1

### R2. CI 只跑测试和构建，发布守卫与分层守卫没有在合入前执行

**证据**

- [ci.yml](file:///workspace/sub-page-i6hw57bb/.github/workflows/ci.yml#L18-L19) 只有 `npm test` 与 `npm run build`。
- `release:check` 只在发布工作流执行：[release.yml](file:///workspace/sub-page-i6hw57bb/.github/workflows/release.yml#L37)。
- 团队自己的教训已经记录过同类问题：`0.1.4` 的 `.style.overflowY` 单测和打包都通过，直到发布守卫才报错，见 [agent-lessons.md](file:///workspace/sub-page-i6hw57bb/docs/agent-lessons.md#L276-L286)。
- ADR-0005 要求 `src/` 不出现 `node:*` / `fs` / `path` / `electron`，目前只有文档里的 grep 命令，见 [0005-host-api-only.md](file:///workspace/sub-page-i6hw57bb/docs/adr/0005-host-api-only.md#L31-L35)，CI 没有执行。

**建议**

- 在 `ci.yml` 增加一步 `npm run release:check`。它当前只校验版本一致性与三条样式守卫，在 `dev` 和 PR 上同样适用。
- 把 ADR-0005 的 grep 做成脚本（例如 `scripts/check-architecture.mjs`），或直接并入 `release-check.mjs`：扫描 `src/` 中的 `from "node:`、`from "fs"`、`from "path"`、`from "electron"`，以及 `require("fs")` 这类变体。
- 发布工作流继续保留这些检查，形成「PR 先拦一次、发版再拦一次」的双保险。
- 顺手把 `tsconfig.json` 加上 `noUnusedLocals` 与 `noUnusedParameters`。当前全仓库只有 [pageOperationService.test.ts](file:///workspace/sub-page-i6hw57bb/tests/unit/pageOperationService.test.ts#L1) 一个未使用导入需要修掉，成本很低。

**理由**

这两条都是「已知会导致社区评审 Error 或移动端不可用」的规则，却依赖开发者记得在发版前手动跑。把它们放进 CI 是投入产出比最高的一类改进。

### R3. 仓储层与适配层仍有硬编码中文，英文界面会把中文漏给用户

**证据**

- 扫描警告直接写中文：`读不到这个目录，已跳过`、`层级超过 …`、`页面根不存在`、大小写冲突提示，见 [pageScanner.ts](file:///workspace/sub-page-i6hw57bb/src/repository/pageScanner.ts#L62-L64)、[L98-L100](file:///workspace/sub-page-i6hw57bb/src/repository/pageScanner.ts#L98-L100)、[L140-L142](file:///workspace/sub-page-i6hw57bb/src/repository/pageScanner.ts#L140-L142)、[L198-L210](file:///workspace/sub-page-i6hw57bb/src/repository/pageScanner.ts#L198-L210)。
- 顺序文件的问题文本也是中文：`无法读取顺序文件…`、`插件顺序文件的结构不对`，见 [pageOrderStore.ts](file:///workspace/sub-page-i6hw57bb/src/repository/pageOrderStore.ts#L73-L75)、[L272-L274](file:///workspace/sub-page-i6hw57bb/src/repository/pageOrderStore.ts#L272-L274)、[L307-L328](file:///workspace/sub-page-i6hw57bb/src/repository/pageOrderStore.ts#L307-L328)。
- 适配层错误文本同样是中文，最终会通过 `error.createFailed` 等模板的 `{detail}` 显示给用户，见 [obsidianVaultAdapter.ts](file:///workspace/sub-page-i6hw57bb/src/adapters/obsidianVaultAdapter.ts#L92-L100)、[L126-L129](file:///workspace/sub-page-i6hw57bb/src/adapters/obsidianVaultAdapter.ts#L126-L129)、[L143-L149](file:///workspace/sub-page-i6hw57bb/src/adapters/obsidianVaultAdapter.ts#L143-L149)。
- `PageService` 把这些原始字符串直接交给 `onProblem` / `notice`，见 [pageService.ts](file:///workspace/sub-page-i6hw57bb/src/core/pageService.ts#L43)、[L127](file:///workspace/sub-page-i6hw57bb/src/core/pageService.ts#L127)、[L265-L266](file:///workspace/sub-page-i6hw57bb/src/core/pageService.ts#L265-L266)。
- 团队自己的规则是「core 层只给键，取文案统一走 `plugin.t`」，见 [agent-lessons.md](file:///workspace/sub-page-i6hw57bb/docs/agent-lessons.md#L234-L240)。当前实现只覆盖了 `PageOperationService` 的一部分，仓储层和适配层没有跟上。

**建议**

- 把 `ScanWarning.message` 改成结构化字段：`{ kind, path, key, vars }`，由 `PageService` / 视图翻译。至少为 `read-error`、`depth-limit`、`root-missing`、`case-conflict` 补中英文键。
- 顺序文件的问题改为错误码（`read-failed`、`invalid-json`、`invalid-structure`、`write-failed`），原始错误只放在 `detail` 字段，不直接当用户文案。
- 适配层的错误可以保留技术细节，但对外抛出的 `OpResult.message` 应该是 `plugin.t` 生成的句子。建议适配层只抛带 `code` 的错误，操作层统一映射到文案键。
- 增加一个「英文界面下模拟损坏顺序文件 / 读不到目录」的测试，断言 Notice 文本是英文，而不是只断言键集合一致。

**理由**

这正是 `0.2.1` 声称修复过的问题类型；目前修复不彻底，英文用户仍会在失败路径看到中文。失败提示是社区评审和用户信任最容易感知的部分。

### R4. 「移动到…」是自由文本输入，规格要求的是合法目标列表

**证据**

- 规格第 37 条：「右键『移动到…』并从一个合法目标列表里选」，见 [sub-page-spec.md](file:///workspace/sub-page-i6hw57bb/docs/spec/sub-page-spec.md#L75)。
- 实现让用户输入目标页面的标题路径，并要求精确匹配节点 id，见 [pageModals.ts](file:///workspace/sub-page-i6hw57bb/src/modals/pageModals.ts#L248-L267)。用户必须知道 `Java/jvm` 这种内部路径写法，也没有候选提示。
- 操作层已经会拒绝自身、后代、附件目标和重名目标，见 [pageOperationService.ts](file:///workspace/sub-page-i6hw57bb/src/core/pageOperationService.ts#L384-L426)，但 UI 没有把这些合法目标提前展示出来。

**建议**

- 把 `MovePageModal` 改成目标选择器：列出所有 `isFolderNode` 的节点（父页面、分组目录）+ 「页面根」，排除自身与后代；支持按标题/路径搜索；每行显示「祖先 / 目标」路径，避免同名目标选错。
- 选择器只负责收集目标 id，最终仍走 `operations.movePage` 做完整校验；不要在两处各写一套合法性规则。
- 保留「输入路径」作为高级入口也可以，但默认交互应是列表。
- 验收：在演示库中移动 `项目A/需求` 到 `Java`、移动到根层、尝试移动到自身后代，三条都在选择器里可完成或被禁用。

**理由**

移动是高频操作，自由文本把内部路径编码暴露给了用户，既不符合规格，也提高了误操作和失败率。目标列表还能顺带解决「同名页面选错」的问题。

### R5. 启动时先扫描后订阅、后注册视图/块，存在事件丢失与首屏错误

**证据**

- `PageService.start()` 的顺序是：加载顺序文件 → 全量刷新 → 订阅事件，见 [pageService.ts](file:///workspace/sub-page-i6hw57bb/src/core/pageService.ts#L123-L130)。
- 如果在扫描期间（某目录已经被列出之后）外部新建了一篇笔记，它不会出现在本次快照里，而它的事件又发生在订阅之前，随后没有任何事件能触发补扫，树会一直缺这一篇，直到下一次文件事件或手动重建索引。
- `onload` 在 `await startWithProgress()` 之后才注册视图、代码块处理器、命令和功能区按钮，见 [main.ts](file:///workspace/sub-page-i6hw57bb/src/main.ts#L49-L62)。首扫期间打开笔记时，`subpages` 块还没有处理器；打开侧栏时视图类型可能尚未注册。
- 首扫超过 400 ms 才提示「正在建立页面索引」，但命令和面板在这之前不可用。

**建议**

- 调整 `start()`：先 `order.load()`，再 `adapter.subscribe(...)`，最后 `refresh()`。扫描期间到达的事件由现有 `scheduleRefresh` 合并成一次补扫；`handleEvent` 在索引为空时也应该安全。
- 把 `registerView`、`registerSubPageBlockProcessor`、`registerCommands`、功能区按钮提前到首扫之前。视图与正文块在索引未就绪时显示「正在建立页面索引」而不是「还不是页面」或空树。
- 增加一个可观察的 `service.isReady` / `isIndexing` 状态，让视图和块能区分「空库」与「还没扫完」。
- 补一条测试：让 `FakeVault.listFolder` 在首扫期间延迟，并在这段时间创建文件，断言最终索引包含该文件，且首屏不显示错误的空状态。

**理由**

这是启动路径上的真实竞态，且在大库、同步盘或慢磁盘上更容易出现。它不需要改数据模型，改动集中在服务的启动顺序和视图的加载态，收益明确。

### R6. 保存任意笔记会清空所有可见行的元数据缓存并整树重绘

**证据**

- `handleEvent` 对任何 `modify` / `rename` / `delete` 都执行 `metadataEpoch += 1`，见 [pageService.ts](file:///workspace/sub-page-i6hw57bb/src/core/pageService.ts#L281-L301)。
- 视图看到 epoch 变化就清空整个 `metadataCache`，见 [pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L184-L189)；正文块也清空整块元数据，见 [subPageRenderer.ts](file:///workspace/sub-page-i6hw57bb/src/views/subPageRenderer.ts#L50-L75)。
- `onChange` 的 `reason` 参数在 `main.ts` 里被忽略，见 [main.ts](file:///workspace/sub-page-i6hw57bb/src/main.ts#L41)；结果每次保存都会走完整 `render()`。
- 性能基线只测了「侧栏显示 51 行」的场景，见 [perf-baseline.md](file:///workspace/sub-page-i6hw57bb/docs/perf-baseline.md#L39-L44)，没有覆盖全部展开的大树。

**建议**

- 把 `onChange` 改成 `(reason: "refresh" | "metadata", path?: string)`。
- `modify` 事件只失效对应路径的元数据缓存，并原位更新那一行（`refreshRow` 已经存在）；只有结构变化才走全树 `render()`。
- 视图层可以完全去掉 `metadataCache`，直接依赖 `PageMetadataReader` 的 per-path 缓存；如果保留，也要按路径删除，而不是清空整张表。
- 正文块同样只失效对应 node id，让 `draw()` 重读一个节点，而不是清空整块。
- 增加一个回归/性能用例：1 000 行可见 + 修改一篇笔记，断言只触碰目标行或只发生一次受控重绘。

**理由**

当前实现把「一篇笔记正文变化」当成了「所有行的图标和描述都可能变化」。在 51 行的样本里看不出来，在大库全部展开时会明显拖慢侧栏。这是一个不需要牺牲正确性的优化。

### R7. 菜单与视图直接访问 Vault，违反 ADR-0003 的分层约束

**证据**

- ADR-0003 明确要求「界面组件（视图、行、卡片、菜单、弹窗）只依赖页面服务，不出现任何档案库或文件管理器的直接调用」，见 [0003-ui-never-touches-vault.md](file:///workspace/sub-page-i6hw57bb/docs/adr/0003-ui-never-touches-vault.md#L10-L13)。
- `pageContextMenu.ts` 作为菜单组件，却直接调用了 `app.vault.getAbstractFileByPath`、`app.metadataCache.fileToLinktext`、`app.workspace.getLeaf(...).openFile`、`app.openWithDefaultApp`、`app.showInFolder`，见 [pageContextMenu.ts](file:///workspace/sub-page-i6hw57bb/src/components/pageContextMenu.ts#L192-L245)。
- `PageTreeView` 也直接读 `workspace.getActiveFile()`，见 [pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L572-L575)。
- `main.loadTemplate()` 直接读 `app.vault`，见 [main.ts](file:///workspace/sub-page-i6hw57bb/src/main.ts#L233-L245)。`main` 是组合根，这条可以接受，但模板读取也可以放进服务以保持测试面一致。

**建议**

- 在 `PageService` 或一个新的 `PageActions` 门面中提供界面需要的窄接口：
  - `resolveFile(node)` / `openNode(node, target)`；
  - `linkTextFor(node)`（封装 `metadataCache.fileToLinktext`）；
  - `openWithDefaultApp(node)` / `revealInExplorer(node)`，由适配层实现桌面能力；
  - `loadTemplate()`。
- 菜单、树、正文块只调用这些方法，不再直接碰 `app.vault` / `app.metadataCache` / `app.workspace`。
- 用 grep 守住：`src/components`、`src/views` 中不允许出现 `app.vault`、`app.metadataCache`、`app.fileManager`；`app.workspace` 只允许出现在服务或明确的宿主接入点。

**理由**

当前的分层在核心数据路径上是成立的，但菜单这条路径绕开了服务，导致「复制链接 / 打开 / 在资源管理器中显示」这些行为和测试都游离在统一门面之外。把接口收窄后，菜单可以像其他 UI 一样用 mock 测试，也不会出现侧栏和正文块行为不一致。

---

## P2

### R8. `expandedIds` 在删除后不清理，且比较是 O(n²)

**证据**

- 改名/移动时有 `remapExpandedIds`，见 [main.ts](file:///workspace/sub-page-i6hw57bb/src/main.ts#L169-L176)；删除路径没有对应的清理。
- 视图只在渲染时做本地裁剪，不回写设置，见 [pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L198-L201)；这是为了遵守「渲染不写持久化状态」的正确约束，但代价是 `data.json` 里的失效 id 会永久保留。
- `setExpandedIds` 用 `next.every(id => settings.expandedIds.includes(id))` 做集合比较，见 [main.ts](file:///workspace/sub-page-i6hw57bb/src/main.ts#L156-L163)，展开项多时是平方级。

**建议**

- 在**非渲染路径**清理：删除操作成功后、`rebuild()` 完成后，或 `PageOperationService` 的删除分支里，调用一个 `pruneExpandedIds(existingIds)`；不要在 `render()` 里写盘。
- 比较改为 `Set`：先比较长度，再用 `Set.has`，避免每次展开都做 O(n²) 的数组包含判断。
- 增加测试：展开父页面 → 删除它 → 重开库，`data.json` 的 `expandedIds` 不含已删除 id，且其他展开项保留。

**理由**

这是长期使用后的数据卫生问题，也会放大 R6 的渲染成本。清理必须放在交互或操作路径，不能破坏团队已经踩过坑的「render 不写盘」不变量。

### R9. 弹窗提交失败仍关闭，用户输入丢失

**证据**

- `InputModal.trySubmit` 在 `await this.submit(...)` 之后无条件 `this.close()`，见 [pageModals.ts](file:///workspace/sub-page-i6hw57bb/src/modals/pageModals.ts#L79-L92)。
- 三个子类的 `submit` 在操作失败时只弹 Notice 然后 `return`，见 [pageModals.ts](file:///workspace/sub-page-i6hw57bb/src/modals/pageModals.ts#L154-L169)、[L217-L226](file:///workspace/sub-page-i6hw57bb/src/modals/pageModals.ts#L217-L226)、[L269-L282](file:///workspace/sub-page-i6hw57bb/src/modals/pageModals.ts#L269-L282)。

**建议**

- 让 `submit` 返回 `boolean` 或 `OpResult`；只有成功才关闭弹窗，失败时保持打开、保留输入并把错误显示在 `errorEl` 里。
- 对「校验通过但操作失败」的场景（同名竞争、IO 失败、回滚失败）补测试，断言弹窗未关闭且输入仍在。

**理由**

失败时逼用户重新输入一遍是最容易让用户放弃的交互之一；而 `OpResult` 已经带了可读原因，直接展示即可。

### R10. `Backspace` 在非 macOS 上也会删除页面

**证据**

- 侧栏把 `Delete` 和 `Backspace` 都映射到删除，见 [pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L471-L474)。
- 规格第 84 条只要求 `Delete`，见 [sub-page-spec.md](file:///workspace/sub-page-i6hw57bb/docs/spec/sub-page-spec.md#L156)。
- 设置里可以关闭删除确认，见 [settings.ts](file:///workspace/sub-page-i6hw57bb/src/settings.ts#L89-L93)，关闭后误触会直接删除。

**建议**

- 在 macOS 上保留 `Backspace`（它本来就是 Delete 键），其他平台只响应 `Delete`；或者要求 `Shift+Backspace` 这类明确的组合键。
- 补一条平台分支测试，至少断言 Windows/Linux 下按 `Backspace` 不触发 `requestDelete`。

**理由**

侧栏行聚焦时 `Backspace` 没有文本编辑语义，用户很容易把它当成「返回/收起」，但在关闭确认后就是一次不可逆删除。平台化处理成本很低。

### R11. 发布前没有校验 release notes 文件

**证据**

- 发布工作流直接用 `--notes-file "docs/release-notes/$VERSION.md"`，见 [release.yml](file:///workspace/sub-page-i6hw57bb/.github/workflows/release.yml#L75)。
- `release-check.mjs` 只校验版本一致性、源码样式守卫和 `!important` 数量，见 [release-check.mjs](file:///workspace/sub-page-i6hw57bb/scripts/release-check.mjs#L10-L47)，没有检查发布说明是否存在、是否符合中英双段格式。

**建议**

- 在 `release-check.mjs` 增加：
  - `docs/release-notes/<version>.md` 必须存在；
  - 文件包含 `## English` 和 `## 简体中文` 两个 H2，且顺序固定；
  - 版本号与 `manifest.json` 一致；
  - 可选：至少包含一个 `###` 小节，避免空文件。
- 把这项检查放进 CI（与 R2 一起），避免到发布 job 的后半段才失败。

**理由**

发布说明是发布工作流的输入，但当前失败点太靠后：构建、校验和、构建证明都跑完了，才因为缺文件或格式问题失败。提前校验能让发布流程更可预测。

### R12. `hints` 的 localStorage 读写没有按规格吞异常

**证据**

- `hintSeen` / `markHintSeen` 直接调用 `app.loadLocalStorage` / `app.saveLocalStorage`，没有 try/catch，见 [hints.ts](file:///workspace/sub-page-i6hw57bb/src/hints.ts#L12-L18)。
- 规格的「设置与本地状态」写明一次性教学标记「读写异常全部吞掉」，见 [sub-page-spec.md](file:///workspace/sub-page-i6hw57bb/docs/spec/sub-page-spec.md#L237-L239)。

**建议**

- `hintSeen` 捕获异常后返回 `false`；`markHintSeen` 捕获异常后静默返回。提示本身不是关键路径，不应该让 `onOpen` 失败。
- 用 stub 让 `loadLocalStorage` / `saveLocalStorage` 抛错，断言视图仍能打开。

**理由**

这是规格已经写清楚、实现漏掉的小边界；修复成本极低，但能避免某些受限环境下次要提示把整个视图打挂。

---

## P3：低优先清单

这些项不紧急，但建议排进长期维护：

1. **操作层的 `run` 契约需要兜底**：`PageOperationService.run` 只是透传 `deps.run`，见 [pageOperationService.ts](file:///workspace/sub-page-i6hw57bb/src/core/pageOperationService.ts#L80-L82)；`afterFileChange` 和 `reorderScopeInRoot` 里的 `refresh()` 如果抛错，整个方法会 reject，而 UI 的 `.then(...)` 没有 `.catch`（例如 [pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L551-L568)）。建议在 `run` 边界把未预期异常转成 `OpResult` 的 `io-error`，并补 `error.unexpected` 文案。
2. **`dispose()` 没有取消在途扫描**：[pageService.ts](file:///workspace/sub-page-i6hw57bb/src/core/pageService.ts#L132-L139) 只清定时器和订阅，`drainRefresh` 仍可能在插件卸载后调用 `onChange`。加一个 `disposed` 标记并在每个 await 后检查即可。
3. **死代码与未使用 API**：`VaultAdapter.writeText`（[vaultAdapter.ts](file:///workspace/sub-page-i6hw57bb/src/adapters/vaultAdapter.ts#L52)）在生产路径没有使用者；`PageOrderStore.removeFromScope/removeKey/remapScopeTree/removeScopeTree`（[pageOrderStore.ts](file:///workspace/sub-page-i6hw57bb/src/repository/pageOrderStore.ts#L171-L212)）大多只被测试使用；`pathDepth`（[pathUtils.ts](file:///workspace/sub-page-i6hw57bb/src/utils/pathUtils.ts#L69-L73)）无调用。删除或明确标注为测试辅助，至少先启用 `noUnusedLocals` / `noUnusedParameters`。
4. **扫描器串行遍历目录**：[pageScanner.ts](file:///workspace/sub-page-i6hw57bb/src/repository/pageScanner.ts#L96-L118) 对每个子目录逐个 `await`。当前 671 目录 29 ms 的基线还可以，不建议现在改；如果真实用户反馈慢盘首扫卡顿，再做有界并发，并保持排序与警告顺序稳定。
5. **规格与实现漂移，需要逐条决策**：
   - 搜索「自动展开祖先链」vs 实现只显示祖先路径（[spec #68](file:///workspace/sub-page-i6hw57bb/docs/spec/sub-page-spec.md#L128)、[pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L292-L307)）；
   - 叶子页面右键「创建同名目录」vs 菜单只给分组目录提供「升级为父页面」（[spec #25](file:///workspace/sub-page-i6hw57bb/docs/spec/sub-page-spec.md#L55)、[pageContextMenu.ts](file:///workspace/sub-page-i6hw57bb/src/components/pageContextMenu.ts#L60-L67)）；
   - 「实时预览只读并给提示」vs 正文块无条件渲染交互按钮（[spec](file:///workspace/sub-page-i6hw57bb/docs/spec/sub-page-spec.md#L227)、[subPageRenderer.ts](file:///workspace/sub-page-i6hw57bb/src/views/subPageRenderer.ts#L72-L122)）；
   - 顺序「跟着笔记一起被 git 带走」vs `order.json` 在插件目录（[spec #57](file:///workspace/sub-page-i6hw57bb/docs/spec/sub-page-spec.md#L101)、[ADR-0004](file:///workspace/sub-page-i6hw57bb/docs/adr/0004-order-file.md#L17)）。建议先决定产品行为，再统一改文档或实现，不要两边各写一套。
   - `gen-sandbox.mjs` 注释说「非 md 文件不进页面树」，与 ADR-0001 的附件节点和手动验收清单相反，见 [gen-sandbox.mjs](file:///workspace/sub-page-i6hw57bb/scripts/gen-sandbox.mjs#L19-L23) 与 [0001](file:///workspace/sub-page-i6hw57bb/docs/adr/0001-page-model-paired-leaf-group.md#L20)。
   - 诊断文档说「不输出文件名」，但大小写冲突警告的 `message` 会带文件名，见 [diagnostics.ts](file:///workspace/sub-page-i6hw57bb/src/core/diagnostics.ts#L8-L9) 与 [L88-L91](file:///workspace/sub-page-i6hw57bb/src/core/diagnostics.ts#L88-L91)。要么脱敏，要么改文档。
6. **可访问性与移动端细节**：
   - 树行有 `role="treeitem"`、`aria-level`、`aria-expanded`，但没有 `aria-setsize` / `aria-posinset` / `aria-current`，`.sp-item` 包装层也没有 `role="group"`，见 [treeRow.ts](file:///workspace/sub-page-i6hw57bb/src/components/treeRow.ts#L20-L35) 与 [pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L236-L247)。
   - 长按菜单没有 `preventDefault` / `touchcancel`，松手后可能同时触发一次点击打开笔记，见 [pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L503-L519)。
   - `Esc` 只在搜索框获得焦点时清空搜索，焦点在结果行上时不会清空，见 [pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L134-L142) 与 [L430-L475](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L430-L475)。
7. **测试专用分支混在生产代码里**：`renderTree` 里用 `typeof this.listEl.createDiv === "function"` 决定走分支渲染还是扁平渲染，见 [pageTreeView.ts](file:///workspace/sub-page-i6hw57bb/src/views/pageTreeView.ts#L224-L232)。这是为测试 stub 留的旁路，容易让生产路径和测试路径不一致；建议用 happy-dom/jsdom 或一个更完整的视图夹具替换，删掉这个判断。
8. **OS 垃圾文件可能进入树**：`isVisibleFile` 只排除点号开头，`Thumbs.db`、`desktop.ini` 这类文件会作为附件出现，见 [pageScanner.ts](file:///workspace/sub-page-i6hw57bb/src/repository/pageScanner.ts#L27-L29)。可以在可见文件判定里排除常见系统文件，或在 README 里说明。

## 建议的实施顺序

1. **先做 R1**：补回归测试，确定根页面语义，至少先阻止「根同名笔记被当成可配对叶子」。
2. **再做 R2**：把发布守卫和分层守卫放进 CI，防止后续改动再次引入已知 Error。
3. **然后做 R3 + R4 + R5**：分别解决双语失败提示、最高频的移动交互、启动竞态。这三项用户可感知最强。
4. **R6 + R7** 属于性能和架构投资，建议在 R5 的启动状态改造之后做，避免同时改服务和视图的时序。
5. **R8–R12** 按常规迭代排；P3 清单可以按文件归并到相邻改动里，不建议单独开一轮。

## 不建议做的事

- 不要为了 R1 直接引入 UUID 页面 ID。ADR-0002 已经论证过路径编码的收益，当前问题只需要处理根页面语义，不需要推翻模型。
- 不要在扫描器里引入完整 YAML 解析器或数据库。当前的目录扫描 + frontmatter 懒加载已经足够，增加依赖会伤害移动端体积。
- 不要在没有实测「全部展开 1 万行」之前做虚拟列表。R6 的按路径失效和原位更新成本更低，应该先做。
- 不要把 `order.json` 改存到每篇笔记的 frontmatter。ADR-0004 的集中顺序文件和校验写入是经过事故验证的选择；如果只是文档误导，改文档即可。
- 不要为「更新日志 / 验收清单 / 架构文档」再新增平行文档。仓库的文档地图已经比较完整，优先把现有文档改准。

## 附：本次审阅覆盖

- `src/` 全部模块：模型、适配层、仓储、服务、视图、组件、弹窗、i18n、设置。
- `tests/unit` 与 `tests/fixtures`；`tests/e2e` 仅阅读用例与覆盖说明，未执行。
- `docs/spec`、6 篇 ADR、`docs/agent-lessons.md`、`docs/perf-baseline.md`、`docs/ui-cdp-harness.md`、`docs/demo-vault.md`、`CONTRIBUTING.md`、`AGENTS.md`。
- `.github/workflows`、`scripts/` 的发布、部署、校验、样例库生成脚本。
- 仓库未修改业务代码；临时复现用例已删除，`git status` 保持干净。

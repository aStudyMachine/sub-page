# Agent 教训

跨会话复用的踩坑记录，按主题分组。多数条目按 **现象 → 根因 → 对策** 记录，短条目直接给结论与对策。只记稳定事实，不记修复过程。

组内编号用于交叉引用（如 §2.2）。

从其他项目继承的结论里，「tooltip 来自 aria-label」已写进 [CONTRIBUTING 代码风格](../CONTRIBUTING.md#代码风格)，「社区评审 Error 需升版本」已写进 [AGENTS.md 硬约束](../AGENTS.md#三条硬约束)，这里不再重复。

## 1. 宿主 API 与文件操作

### 1.1 宿主改名可能只是入队，超时不能直接判失败

**现象**：改名偶发报「未能确认笔记已移至」，但磁盘上文件其实已经改名了；父页面改名时还会被回滚成反向的半改名状态。

**根因**：宿主更新指向文件的链接时可能只把重命名入队就返回，`vault.on("rename")` 事件会晚到。旧实现只等一次事件，10 秒没等到就报错。

**对策**：等事件之外再加一层按路径的复核：超时后轮询几次，宿主改完会把目标对象的 `path` 改成新路径，旧路径查不到、新路径查得到也算改名成功；确认确实没改名才报失败。见 [宿主适配层](../src/adapters/obsidianVaultAdapter.ts) 与 [适配层测试](../tests/unit/obsidianVaultAdapter.test.ts)。

### 1.2 清理目录前需确认笔记已移出

Obsidian 1.15.1 正在更新链接时，`fileManager.renameFile` 可能先返回，再执行入队的重命名。适配层核对笔记路径，尚未移动时等待这篇笔记的重命名事件。清理配对目录时用磁盘列表检查隐藏文件，再移入库内回收站。见 [Obsidian 适配层测试](../tests/unit/obsidianVaultAdapter.test.ts)。

### 1.3 目录改名也要验证笔记链接

发布验收发现目录改名和跨作用域移动后，子笔记的链接仍指向旧路径。直接调用 `vault.rename` 绕开了宿主的链接维护。目录和笔记统一通过 `fileManager.renameFile`，并在样例库从链接来源打开目标笔记验证。配对目录清理的时序见 §1.2。见 [宿主 API 决策](adr/0005-host-api-only.md) 和 [适配层测试](../tests/unit/obsidianVaultAdapter.test.ts)。

### 1.4 系统回收失败可能正常返回

Obsidian 1.15.1 的 `FileManager.trashFile()` 在系统回收失败时返回 `false`，已安装的 API 类型仍声明 `Promise<void>`。把宿主结果作为 unknown 检查，遇到 `false` 先返回删除失败，保留页面和手动顺序。见 [宿主变更记录](https://obsidian.md/changelog/2026-11-12-desktop-v1.15.1/) 和 [适配层回归测试](../tests/unit/obsidianVaultAdapter.test.ts)。

### 1.5 名称校验要用原始串比，不能用 trim 后的

**现象**：名字结尾带空格的页面创建成功，但文件浏览器里看着和「不带空格」的另一个页面一模一样。

**根因**：Windows 会静默吃掉首尾空格，校验用 `rawName.trim()` 就永远看不到差异。

**对策**：`checkName` 里比较的是 `name !== rawName`，发现首尾空白直接拒绝，而不是替用户裁掉。

### 1.6 `EventRef` 没有 `off()`

**现象**：想手动摘事件监听，类型报错。

**根因**：Obsidian 的事件解绑只能通过 `plugin.registerEvent` 的自动清理，或在 `onunload` 里统一处理。

**对策**：适配层把订阅包成 `subscribe(handler) → unsubscribe`，内部持有 `EventRef` 并在 `offref` 时调用。

### 1.7 宿主 file-menu source 只能实测，别照着直觉写

**现象**：想在笔记顶部标签页右键菜单里加一条「在子页面面板中定位当前文件」，按直觉把 source 写成 `more-options` / `tab-header`，却在真机上不出现。

**根因**：`workspace.on("file-menu")` 的 source 不是公开枚举，值随宿主版本与入口变。实测 Obsidian 1.15.1：右键**当前活动**的文件标签页是 `tab-header`；右键原生文件浏览器里的文件是 `file-explorer-context-menu`；右键**后台**标签页宿主干脆不发这个事件（菜单里只有关闭、锁定、关联标签页等标签页管理项）；标签栏右侧的 chevron（堆叠标签页列表）也不发。

**对策**：先在隔离实例里挂监听器，把各种入口点一遍，把 source 记进 ADR 再写代码；过滤用白名单而不是黑名单。后台标签页拿不到文件菜单是宿主行为，插件改不了，别把需求写成「定位后台标签页」。见 [ADR-0006](adr/0006-file-menu-reveal.md)、[定位验收用例](../tests/e2e/cases/13-tab-reveal.e2e.mjs) 与 [实测记录](adr/0006-file-menu-reveal.md#实测记录obsidian-1151cdp-驱动隔离实例)。

## 2. 顺序文件与数据安全

### 2.1 顺序文件存在于磁盘也可能查不到

**现象**：拖拽改序无效，写旧顺序文件时报 `File already exists.`。

**根因**：在 Obsidian 1.15.1 中，点号开头的旧顺序文件存在于磁盘，但不在 Vault 文件索引里。查索引失败后再走新建会撞到旧文件。

**对策**：插件配置和旧顺序文件通过适配层的 `vault.adapter` 访问。验收要覆盖已存在的旧文件和重开后的顺序。迁移、写入和同步刷新规则见 [ADR-0004](adr/0004-order-file.md)。

### 2.2 顺序文件读失败不能当成「空顺序」

**现象**：某个页面根下的手动排序整段消失，其它作用域排好的顺序也一起没了。

**根因**：读顺序文件失败时旧实现把 `order` 置空却仍置 `loaded = true`，下一次写就以这张空表为基整根覆盖；写之前又没重读磁盘，于是同根下其它作用域的条目被一起抹掉。读盘临时失败（同步盘占用）与文件内容损坏是两回事：前者该保留上一次读到的内存副本并重试，后者才退回按名称排序。

**对策**：读失败保留上一份内存顺序且不置「已加载」；写入一律以磁盘内容为基，读不出来就拒绝写（宁可这次排序写不进去，也不拿空表覆盖磁盘）；写完把新顺序写回内存。见 [顺序存储](../src/repository/pageOrderStore.ts) 与 [顺序存储测试](../tests/unit/pageOrderStore.test.ts)。

### 2.3 顺序文件要原子写，不能截断重写

**现象**：顺序文件偶发变成半个 JSON，该文件里所有页面根的排序一起没了。

**根因**：常规写入走的是直接覆盖（先清空再写），中途崩盘或进程被杀就留下半个文件；同一个文件里其实已经有「暂存 + 读回校验 + 比对原文」的写法，但只用在迁移路径上。

**对策**：常规写入也走校验写入，并把读到的原文一起传下去做比对：文件被别的设备改过就抛错，调用方重读合并后再写一次，而不是覆盖掉对方的顺序。见 [顺序存储](../src/repository/pageOrderStore.ts) 与 [宿主适配层](../src/adapters/obsidianVaultAdapter.ts)。

### 2.4 文件移动成功后仍可能保存顺序失败

损坏或不可写的 `order.json` 会使顺序保存抛错，此时物理移动可能已经提交。若调用方只能看到拒绝的 Promise，树也可能没有刷新。移动完成后即刷新索引，保留实际结果并返回持久化警告。核对新路径、原顺序文件以及 UI 提示。见 [页面操作测试](../tests/unit/pageOperationService.test.ts)。

## 3. 扫描、索引与写操作

### 3.1 `descendantCount` 不能按注册顺序累加

**现象**：父页面的子页面计数偶尔少一两个，重复扫描结果还不一样。

**根因**：扫描时边 DFS 边把计数往父节点上加，但兄弟节点的注册顺序不保证，祖先可能在子孙还没注册时就结算了。

**对策**：扫描结束后用独立递归 `countPages(node)` 从临时树重算，不依赖 `Map` 的插入顺序。

### 3.2 同级同名会让排序不稳定

**现象**：`项目A/` 与 `项目A.md` 并存时，两行的相对位置在两次渲染间会变。

**根因**：`naturalCompare(title, title)` 返回 0，`Array.sort` 在相等时保持原序 —— 而原序来自目录列表的返回顺序，不稳定。

**对策**：排序加第二个比较键 `naturalCompare(title) || naturalCompare(key)`，键本身唯一。

### 3.3 相对路径拼串只能有一处

**现象**：改了几处 `.split("/").pop()` 之后，带空格与中文的页面开始出现「找不到页面」。

**根因**：业务模块各自拼路径，分隔符、`.md` 大小写、首尾斜杠的处理各不相同。

**对策**：通过 `pathUtils` 处理路径分段和拼接，扫描及文件操作统一调用 `toPageId` 换算页面根下的 ID。节点类型和显示名取自 `PageNode`。见 [页面 ID 决策](adr/0002-path-encoded-page-id.md)。

### 3.4 建子页面或拖入叶子时传所选页面 ID

**现象**：右键「新建子页面」或拖到叶子行中央，结果落在同级。

**根因**：入口为绕过叶子没有目录的限制，传了选中页面的 `parentId`。这个 ID 对应的是同级操作的目标。

**对策**：子页面操作传所选页面的 ID，让操作层完成按需配对。测试从入口验证产物路径和索引关系，移动后用返回的新 ID 展开目标。见 [页面操作测试](../tests/unit/pageOperationService.test.ts)。

### 3.5 修改共用交互时从弹窗和操作服务反查入口

**现象**：侧栏加号允许留空新建，命令面板和正文按钮仍要求名称。

**根因**：默认名称由每个入口传入可选参数。服务测试验证了传入参数后的取名规则，但遗漏参数仍能通过类型检查。

**对策**：先反查弹窗构造、共用入口和最终写入方法的调用方，核对隐蔽入口。统一的交互默认值在共用入口设置，入口测试验证目标作用域，服务测试验证留空、名称冲突和结果路径。见 [新建规范](spec/sub-page-spec.md#新建)。

### 3.6 自动解除配对也要与页面写入互斥

**现象**：扫描自动解除一个空父页面的配对时，删除原父页面可以返回成功，但笔记已经被自动移到上一级目录。

**根因**：自动解除配对会在扫描内移动笔记和删除目录。只给界面操作排队，仍会留下扫描与删除交错执行的窗口。写入前即使等待的是空值，`await` 也会让出一个微任务。

**对策**：在确认无扫描运行的同一执行段标记写入开始。外部刷新与页面写入互斥，写入内部的收尾刷新直接走扫描逻辑，避免等待自己的队列。用暂停扫描和微任务插入两种时序验收，断言笔记、目录和索引都符合写入结果。见 [页面服务回归测试](../tests/unit/pageService.test.ts)。

### 3.7 加入附件后要复查同名判定和删除默认值

页面标题 `report.pdf` 对应 `report.pdf.md`，可以与附件 `report.pdf` 并存。导入时按实际目标路径检查冲突，配对条件按 [页面模型](adr/0001-page-model-paired-leaf-group.md) 判断。删除确认框里新增附件计数后，仍按子页面数量决定是否默认勾选整目录删除。只有附件的父页面默认只删配对笔记，主动选择整目录删除会连同隐藏和未索引的文件一起处理。见 [页面操作测试](../tests/unit/pageOperationService.test.ts) 和 [删除回归用例](../tests/e2e/cases/12-import-files.e2e.mjs)。

## 4. 界面渲染与交互

### 4.1 拖拽指示线不要自己算坐标

**现象**：第一版用绝对定位的 `.sp-drop-line`，滚动、缩进、折叠都会让它错位，代码还得同步 `scrollTop`。

**根因**：DOM 已经知道自己该在哪，再算一遍只会引入第二份真相。

**对策**：只在目标行上加 `.is-drop-before` / `.is-drop-after` 类，线由 CSS 伪元素画。代码减半，也没了同步问题。

### 4.2 卡片/列表的描述是异步来的

**现象**：`show-description: true` 时第一次渲染没有描述，切走再切回来才有。

**根因**：描述在 frontmatter 里，扫描只读目录不读文件内容（读文件贵一个数量级）。

**对策**：先渲染骨架，`metadataFor(id)` 回来再补节点 —— 不要为了这一个字段把 frontmatter 读取塞回扫描。

### 4.3 侧栏图标永远是默认图标

**现象**：`icon: "📁"` 在文件里写了，侧栏一直显示兜底的 📘。

**根因**：`PageTreeView.metadataCache` 声明了但从没被填充，渲染时 `?? node.metadata` 永远落到空的 `EMPTY_METADATA`。

**对策**：`render()` 与分支展开末尾调 `ensureMetadata(rows)` 补读。树中的可见行优先原位更新；平铺搜索中仍可见的命中项需要重绘。已折叠的子行只更新缓存，整树重绘会取消正在进行的折叠动画。用延迟返回的元数据复现「展开 → 折叠 → 读取完成」，断言动画仍能走完。见 [侧栏视图测试](../tests/unit/pageTreeView.test.ts)。

### 4.4 移动端长按不该有第二套菜单

**现象**：长按只弹「重命名 / 删除」，用户找不到「移动到…」「补齐配对」。

**根因**：`Menu` 需要 `showAtMouseEvent(event)`，长按没有 `MouseEvent`，于是当初另写了两条。

**对策**：把 `openPageMenu` 拆成「算坐标」和「按坐标弹出」，长按传 `getBoundingClientRect()` 算出的点，条目共用一份。

### 4.5 侧栏留白要同时核对宿主视图和树节点深度

**现象**：缩小树行内边距后，首层仍然比原生文件列表更靠右。

**根因**：Obsidian 的 `.workspace-leaf-content .view-content` 会给视图加横向留白，页面扫描又从深度 1 开始。用深度 0 构造测试行会漏掉首层实际缩进。

**对策**：用检查器核对宿主和树行的计算样式。仅在 Sub Page 视图覆盖宿主横向留白，首层视觉缩进用 `depth - 1`，ARIA 层级沿用 `depth`。

### 4.6 当前笔记所在目录点了也折叠不了

**现象**：目录包含当前笔记时，点击折叠后立刻展开，键盘左键和「全部折叠」也会遇到这个问题。

**根因**：侧栏每次重绘都会自动展开当前笔记的祖先链，覆盖手动折叠状态。

**对策**：重绘按已有状态展示可见行，切换文件或主动定位时再展开祖先链。回归用例同时检查手动折叠后的重绘和切换笔记后的自动展开。见 [侧栏视图测试](../tests/unit/pageTreeView.test.ts)。

### 4.7 弹窗留白可能来自宿主组件的空节点

**现象**：新建和重命名弹窗的输入框曾靠右显示，左侧大片留白，输入框与按钮之间也有空隙。

**根因**：宿主 `Setting` 渲染的空信息栏仍参与 flex 布局，空校验元素也参与排版。

**对策**：新建和重命名复用 `sp-name-modal` 的布局，在该作用域内隐藏空信息栏和空错误元素。实机验收用 `getBoundingClientRect()` 比较输入框与所在行的左右边界，并在有校验错误时检查提示是否可见。见 [弹窗样式](../styles.css) 和 [重命名验收用例](../tests/e2e/cases/06-rename-backlink.e2e.mjs)。

### 4.8 侧栏单击的反馈在事件返回前验收

为双击改名延迟重绘会让高频的展开和折叠操作产生顿挫。侧栏通过菜单和 `F2` 提供改名。测试在单击回调返回后直接断言子页面行是否可见，轮询最终状态会漏掉这类延迟。见 [侧栏视图测试](../tests/unit/pageTreeView.test.ts)。

### 4.9 重开知识库后展开态全折叠：首帧 render 把空集写回设置

**现象**：data.json 里 `expandedIds` 明明有值，关闭知识库再打开后侧栏树全部折叠，且 data.json 被写成 `expandedIds: []`。

**根因（以下描述修复前的实现；构造拷贝与 render 回写现已删除）**：Obsidian 恢复 workspace 时（栈：`setViewState → open → onOpen → render`），视图可能早于插件 `loadSettings()` 完成而构造。构造函数把 `plugin.expandedIds`（此时还是默认空值）拷进 `this.expanded`，首帧 `render()` 无条件 `void setExpandedIds(this.expanded)` 把空集写回 settings——覆盖掉磁盘上已持久化的展开态。事后 `loadSettings()` 再读 data.json，读到的已是空。第一次修复试图用 `PageIndex.isReady` 门槛 + 首帧注水解决，单测全绿但实机仍复现：因为 view 首帧的 `isReady` 已为真，门槛根本没拦住，真正的写盘在 render 里。

**定位手法**：静态推理和 mock 测试都找不到（mock 直接把 expandedIds 注入 plugin，从不走「构造时空设置 → 首帧写回」链路）。在 `saveSettings`/`setExpandedIds` 里临时把调用栈 + 当时的 expandedIds 写进 data.json 的 `_diag` 字段，部署后重启一次读日志，直接看到 `onOpen → render → setExpandedIds([])` 这条链。诊断完即移除 `_diag`。

**对策**：展开态以设置为唯一真相。`render()` 每帧 `this.expanded = new Set(this.plugin.expandedIds)` 重读，prune 仅用于显示（失效 ID 不显示，但**不从设置清除**——清除必须放在非渲染路径，否则又回到渲染期回写），**render 对展开态一律不写盘**；所有变更由交互方法（toggle/键盘/expandAll/collapseAll/revealCurrent/expandPageAncestors）显式 `setExpandedIds` 落盘。这样首帧读到空设置也不会污染磁盘，设置加载完成后下一帧自然重读回来。回归用例见 [侧栏视图测试](../tests/unit/pageTreeView.test.ts)（「重绘只读设置不回写」「重绘每次都重读设置」两条）。

**可复用规则**（遇到同类生命周期/时序 bug 时照做）：

1. **mock 必须建模状态转换，不得以终态充当初态**：本次 mock 把已加载的 expandedIds 直接注入 plugin，saved 永远是「已加载」态，无从表达「构造时设置为空、磁盘有值、随后 loadSettings 才读回」，所以 253 项全绿仍漏 bug。凡涉及「初始化/恢复/生命周期」的改动，mock 要能反转初始状态并断言状态迁移。
2. **验收走原始复现路径**：生命周期/持久化修复不能只凭单测 + 静态评审，必须实机关闭-重开并核对落盘文件（data.json 的 expandedIds），而不是只看界面视觉。
3. **渲染/纯函数不得写持久化状态**：这是一条架构不变量，评审时对 render/纯函数里的写盘调用要直接判为可疑。
4. 定位手法：状态尚未就绪的时序 bug 靠静态推理反复猜很慢；临时把调用栈 + 关键状态写进 data.json 再读回，一次重启就能锁定调用链（用完即移除）。

### 4.10 树展开折叠动画需要原位保留行并释放 forwards 高度锁

**现象**：仅给 `.sp-twisty svg.svg-icon` 配置 `transition: transform 0.1s ease-in-out` 时箭头仍瞬间跳变；展开子分支后若未解除动画终态，再展开孙节点会被裁切。

**根因**：全树 `listEl.empty()` 重建时，新 DOM 节点一出生就是目标态，缺少前态到后态切换，CSS `transition` 与高度滑入均不会触发；Web Animations 使用 `fill: "forwards"` 后，动画完成仍会锁死 `height` / `minHeight`。

**对策**：非搜索模式下用 `.sp-item`（`.sp-row` + `.sp-children`）组织分支，点击或 `←`/`→` 展开折叠时原位切换父 `.sp-row` 与 `.sp-twisty`；通过 `BranchAnimator` 对齐原生文件树参数（`100ms`，展开 `cubic-bezier(0.3, 0.2, 0.5, 1)`、折叠 `cubic-bezier(0.02, 0.01, 0.47, 1)`）驱动 `.sp-children` 高度过渡，展开 `finished` 后 `cancel()` 动画以释放内联高度锁，折叠则到完成后再 `remove()`，并处理连击中断衔接与 `prefers-reduced-motion`。见 [分支过渡动画](../src/views/branchTransition.ts) 与 [侧栏视图测试](../tests/unit/pageTreeView.test.ts)。

### 4.11 侧栏刷新别做全量 DOM 操作

**现象**：万页库里保存一篇笔记或拖动文件，侧栏会卡一下。

**根因**：几处每帧或每次渲染都要扫全表的操作叠在一起 —— 找路径时遍历全部节点、dragover 每次把所有行的标记摘一遍、焦点环每次把所有行的 tabindex 重写一遍。它们单看都不慢，加起来就是每次刷新几十毫秒。

**对策**：查找走索引（路径 → 节点 id 的 Map）；标记只记自己标过的那一两行，撤销时只动它们；焦点环只改上一行和当前行；搜索输入加防抖，连续按键只算最后一次。注意别把「线性查找」改成「每次渲染重建 Map」—— 万行规模下建表比查一次表更贵。见 [页面索引](../src/repository/pageIndex.ts)、[拖拽控制器](../src/components/dragController.ts) 与 [侧栏视图](../src/views/pageTreeView.ts)。

### 4.12 中文文案只留一份，core 层不要抄兜底

**现象**：英文界面下失败原因显示中文；同一句中文散落在多处，改文案要改好几处。

**根因**：core 层直接写死中文字符串当提示，i18n 表里又有一份；两处各改各的，时间久了就对不上。

**对策**：core 层只给键，取文案统一走 `plugin.t("key")`；没有翻译器时退回中文表（`zhText`），中文表是唯一一份中文来源，调用点不再抄兜底。名称问题这类「值 → 键」的映射也抽成一份共享函数，core 与弹窗共用。见 [文案表](../src/i18n.ts)、[页面操作服务](../src/core/pageOperationService.ts) 与 [操作服务测试](../tests/unit/pageOperationService.test.ts)。

### 4.13 代码块处理器重复注册要 try/catch

抛 `Code block postprocessor for language … is already registered`，注册必须 try/catch。宿主对同一语言的后处理器只允许注册一次，重载插件或重复安装时会命中这条。

### 4.14 声明式设置项的容器是横向 flex

`render(setting)` 的容器是横向 flex，块状内容要显式 `flex-direction: column; align-items: stretch`，并覆盖空/非空两种状态。

## 5. 发布与社区门户

### 5.1 门户自动化先确认浏览器登录态

首发时 Orca 内置浏览器使用独立配置，打开了未登录页。浏览器扩展的本地监听又遇到 Windows `os error 10013`。切换到已有登录态的 Chrome 后可继续。使用 bsk 协作模式操作门户时，导航使用当前观察的 `observation_id`，元素操作取同次观察的 `ref` 和 `context`。遇到观察过期，先重新同步并读清当前页面，避免重复提交评审。评审排队后的定位方法见 [门户评审](obsidian-community-release.md#门户评审)。

可执行的顺序：先 `bsk cooperate sync --session <id>` 取回本轮的 `observation_id` 与 `context_id`，再用 `bsk step --action click --params '{"ref":"@eN"}' --observation <obs> --context <ctx> --session <id>` 点元素；`bsk reload` 同样必须带 `--observation` 与 `--context`。直接 `bsk click @eN` 或不带观察参数的 `reload` 会报「the control context no longer belongs to the current document」或「this action needs an explicit current observation」。元素引用来自 observe 输出的 `@eN`，每次页面变化后都要重新 observe，旧引用会失效。

门户条目管理页是 `https://community.obsidian.md/account/plugins/sub-page`。`dev.obsidian.md` 这个域名已不存在（DoH 返回 NXDOMAIN），访问只会卡在握手失败，不要再当入口试。

### 5.2 正式构建要在公开发布前核对 dry run

原流程打印校验和后直接创建 Release，默认分支推进或重新构建变化都可能使实际资产偏离验收结果。工作流在公开前校验标签指向本次 SHA，并将三个文件的校验和清单与 dry run 比对。下载后逐项核验字节与构建证明。见 [发布工作流](../.github/workflows/release.yml) 和 [校验脚本](../scripts/release-checksums.mjs)。

### 5.3 门户「检查新版本」的结果不在回执页

**现象**：点 **Check for new releases** 后页面一直显示「A scan has been queued.」，反复刷新或再点按钮都不出结果，看起来像卡住。

**根因**：那一页只是排队回执，评审在服务端异步执行；回执页不会随扫描进度更新，结果写在 dashboard 的 **Reviews** 列表里。

**对策**：按钮点一次就够，之后回 dashboard 看 Reviews 列表，出现目标版本行且状态为 `Completed` 再读报告。重复点不会加速，还可能重复入队。0.1.2 的扫描在排队后约十分钟完成，期间刷新回执页没有任何信息量。状态变化要主动轮询，见 §5.6。

### 5.4 bsk 守护进程连不上扩展的两种原因

**现象**：`bsk daemon start` 报 `bind WS server on 127.0.0.1:52800 ... os error 10013`；或守护进程起得来、扩展弹窗显示「已连接」，但 `bsk browsers` 为空。

**根因一**：Windows 动态保留区间覆盖了 52800（`netsh int ipv4 show excludedportrange protocol=tcp` 能看到），不是端口被进程占用，`netstat` 里没有监听者。保留区间会随系统服务启停漂移。

**根因二**：扩展实际连的端口不一定是 52800。扩展把端口记在扩展存储的 `bsk_daemon_port` 里，改过端口后连默认值就是「守护进程正常、扩展不来」。

**对策**：先分辨是哪一种。报 `10013` 就是保留区间，管理员执行 `net stop winnat` 释放后再启动，收工 `net start winnat`；守护进程正常但浏览器列表为空，就去扩展存储里读当前 `bsk_daemon_port`，用 `--port` 起在同一端口上（扩展弹窗也提供端口设置项）。守护进程自动启动在受限 Job Object 下会因 breakaway 被拒，改用后台常驻任务跑 `bsk daemon start --foreground --port <扩展记的端口>`。已建立的监听不受 `winnat` 恢复影响。

### 5.5 跳过预审直接发版，把 Error 风险留到不可逆的正式评审

**现象**：0.1.2 把 `dev` 直接合入 `main`、发 Release，再走正式评审；正式评审零 Error，结果属于侥幸。

**根因**：把「按受影响范围放行 UI 验收」扩大成了「预审也可以省」。预审是候选合入 `main` 之前唯一能拦下 Error 的环节；正式评审一旦 Error，同版本不能重发，只能升 `0.1.x+1`。

**对策**：按[门户评审门禁](obsidian-community-release.md#门户评审)操作。用已推送的完整候选 SHA 预审，候选报告 `Completed` 且零 Error 后才能合入 `main`。0.1.3 的候选预审只包含源代码和依赖扫描，Build verification 在正式评审中核对。0.2.0 使用 `dev` 上的候选 SHA 通过预审。

**沉淀经验**：时间紧时可省的只有手动 UI 清单里与改动无关的条目；预审、构建证明核验、校验和比对不在可省范围。这条已写进 `AGENTS.md` 硬约束与发布 Skill。

同类的发布守卫问题：0.1.4 的动画最初直接修改 `.style.overflowY`，单测和打包都会通过，发版守卫仍会报错。用 CSS 类管理裁切后，从候选开始就运行 `npm run release:check`；门户对候选 SHA 的评审仍走独立门禁。见 [发布检查脚本](../scripts/release-check.mjs)。

### 5.6 轮询要有完成判据、交叉核验与超时退出

**现象**：预审扫描已经 `Completed`，却还停在原地不动，用户在两轮后问「扫描已经完成了，你为什么还没有动作？你没有定时刷新浏览器的插件页吗」。0.2.2 又出现反例：只盯着门户同一页并阻塞等待，GitHub Release 已经落地却没有交叉核查，最后被 owner 打断。

**根因**：没有完成判据的轮询只是换了个姿势干等。门户扫描是服务端异步队列，页面不会自己更新，只能靠主动刷新去读状态；但只看门户一个来源也不够，发布结果可能已经落在另一个来源（GitHub Release 与资产）上，单看一页既发现不了已完成，也无法区分「等待中」和「另一侧已失败」。没有固定超时的等待还会把阻塞无限延长。

**对策**：轮询必须同时具备三件事：

1. **明确完成判据**：预审要求门户目标 SHA 的状态行达到 `Completed` 且 Error 数为 0；正式版还要看 Build verification Pass。
2. **多源交叉核验**：用双证据确认，不能只看单一页面。`node scripts/release-watch.mjs --sha <完整SHA> --kind prereview` 读门户 Reviews 状态行；`--kind release` 额外运行 `gh release view <manifest版本> --repo aStudyMachine/sub-page --json tagName,assets`，核对 Release 已落地、tag 一致且 `main.js` / `manifest.json` / `styles.css` 三项资产齐全。门户显示完成但另一侧未落地或资产缺失会明确报交叉核验不一致（类似宿主改名同时核对事件与路径的双证据思路）。
3. **固定 deadline 与超时退出**：默认 20 分钟超时、30 秒间隔，状态变化才输出并主动回报 owner；到点未满足判据就明确报错并非零退出，绝不无限等待。超时先排查登录态、队列或证据源，再决定重跑，不能把超时当通过。

点完触发扫描的按钮一次就够，不要重复点按钮。等待期间并行完成不依赖评审结果的活：核验 dry run 与资产校验和、整理评审状态文档、准备隔离库安装验收。0.2.1 的预审排队约六分钟、正式评审约四分钟，保留作时长参考。见 [有界等待与交叉核验脚本](../scripts/release-watch.mjs)。

### 5.7 评审守卫计数要用声明行正则

统计 `!important` 声明数要用声明行正则 `grep -cE '^[[:space:]]*[a-z-]+[[:space:]]*:.*!important'`，普通 grep 会把同一行的多处声明重复计数。

### 5.8 发布说明写给普通用户

**现象**：0.2.1 的发布说明发到 GitHub Release 后，用户回「太难理解了」；按「把专业词汇换成通俗词汇」重写一版后，用户又补一条规则：「不是简单地把专业词汇换成通俗词汇，而是改变整个描述角度：从『开发者修改了什么』变成『用户获得了什么』。」

**根因**：写的时候站在开发者视角讲「改了什么」。换词只解决看不懂，换角度才解决「关我什么事」。

**对策**：每条说明先回答「用户获得了什么」，写不出用户场景的就不该进发布说明。句子即使翻译成大白话，只要还是开发视角就要重写：「路径查找走索引、搜索输入防抖」→「边输入边搜不再卡顿」。写法（章节名、短标题、模板）与禁用词见 [CONTRIBUTING](../CONTRIBUTING.md#release-说明的统一格式)，那里已定好，这里不重复。

## 6. e2e 与验收环境

### 6.1 CDP 的 mouseMoved 会让每次点击卡 5 秒

**现象**：`tests/e2e/` 早期每个用例 10–16 s，单看 CDP `Input.dispatchMouseEvent` 只有 `mouseMoved` 恰好 5000–5017 ms，`mousePressed` / `mouseReleased` 都是 0–3 ms；窗口最小化和挪到屏幕外都一样。

**根因**：Electron 对 `mouseMoved` 的输入 ack 在隐藏/后台窗口上不返回，Chromium 等满 5 s 超时才放行。点击本身并不需要先移动指针，坐标已经随 pressed/released 一起传了。

**对策**：点击只发 `mousePressed` + `mouseReleased`，删掉 `mouseMoved`。整套 7 条用例从 64 s 降到 13 s。拖拽仍需要带 `buttons:1` 的 `mouseMoved`，所以拖拽用例要单独评估耗时。

### 6.2 信任弹窗的时机和「插件加载失败」都是时序问题

**现象**：全新 profile 首启时，若连上 CDP 后只查一次 `.modal.mod-trust-folder`，有时查不到；点了信任立刻调 `enablePlugin` 会弹「插件加载失败」并一直不加载。复用预置信任的 profile 时，启动阶段也会自动加载失败，手动 `enablePlugin` 一次才好。

**根因**：信任弹窗要等库加载到某一步才挂载；点完信任后 Obsidian 自己会去加载社区插件（实测约 500 ms），这段时间里再调 `enablePlugin` 会打断它。预置信任的 profile 让 Obsidian 在更早的启动阶段尝试加载，撞上插件尚未准备好的时序。

**对策**：轮询信任弹窗（不是查一次），点完先给自动加载留 8 s 再考虑显式启用；没有信任弹窗的旧 profile 等 3 s 后再显式启用。气泡里的「加载失败」不影响后续手动启用成功，但意味着这条路径要按「重试」设计，不能按「一次成功」设计。

### 6.3 spawn 到的 pid 不一定是 Obsidian 主进程

**现象**：用 `spawn(Obsidian.exe, [...])` 的返回值做 `taskkill /PID <pid> /T /F`，测试跑完仍留下整批 `--user-data-dir` 指向临时目录的 Obsidian 进程。

**根因**：Obsidian 启动器会转手拉起真正的主进程，`spawn` 得到的 pid 可能已经退出；对已退出的 pid 执行 taskkill 不会波及新主进程及其子进程。

**对策**：连上 CDP 后从渲染进程取 `require('electron').remote.process.pid`，这才是主进程。清理时先 `app.quit()` 并等端口关闭；4 s 没关再按主进程 pid 杀。测试收尾要顺手查一次 `Get-CimInstance Win32_Process -Filter "name='Obsidian.exe'"`，命令行里带 `sp-e2e-` 的应为 0 条。

### 6.4 侧栏快捷键要用宿主输入验收

**现象**：侧栏已监听 F2，搜索结果也已聚焦，但按键仍由 Obsidian 的标题编辑命令处理。

**对策**：在侧栏所属窗口的捕获阶段检查 F2，只在事件来自页面树行且已执行侧栏动作时拦截。用 CDP 发送真实键盘事件，断言打开的重命名框与聚焦的搜索命中项一致。见 [搜索验收用例](../tests/e2e/cases/04-search.e2e.mjs)。

### 6.5 磁盘新增与侧栏拖入要分别验收

磁盘已有文件但侧栏没有节点时，沿磁盘路径、宿主识别、页面根与排除设置、索引节点、可见树行依次定位。直接写隔离库目录验证宿主事件触发刷新。另把库外文件交给 Chromium 的 `data.files`，验证拖入落点、重名处理和写入字节。点击附件后分别等待宿主活动文件和侧栏 `.is-current`，两者更新时点可能不同。见 [验收手册](ui-cdp-harness.md#实现要点) 和 [外部文件用例](../tests/e2e/cases/12-import-files.e2e.mjs)。

### 6.6 e2e 报「窗口进入后台」是启动阶段的环境抖动

**现象**：一批 e2e 用例连着报「等待超时：窗口进入后台」，同一批重跑就全过。

**根因**：这句话来自实例启动收尾的 `minimize()`（`tests/e2e/lib/obsidian.mjs`）：新起的隔离实例要退回后台（最小化且失焦）才算就绪，5 秒内回不去就报这条超时。它发生在**用例断言之前**，断言压根没跑到；宿主启动时会短暂抢前台，此时用户在自己窗口里操作或别的窗口来抢焦点，就会触发。

**对策**：看到连着几条同名超时，先重跑一次；重跑还失败，再查是不是宿主版本把窗口唤醒了。别把这条当成回归去改代码。见 [验收手册](ui-cdp-harness.md#已知限制与踩坑)。

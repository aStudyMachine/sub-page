import { ItemView, Notice, TFile, WorkspaceLeaf, Platform } from "obsidian";
import { PageId } from "../models/pageId";
import { PageNode } from "../models/pageNode";
import type SubPagePlugin from "../main";
import { buildRow } from "../components/treeRow";
import { iconButton, openPage, openCreate, openPageMenu, openPageMenuAt, openRename, requestDelete } from "../components/pageContextMenu";
import { createDragController } from "../components/dragController";
import { isDescendantId } from "../core/pageOperationService";
import type { PageOperationService } from "../core/pageOperationService";
import { expandAncestors, flattenTree, navigate, pruneExpanded } from "./treeState";
import { BranchAnimator } from "./branchTransition";

import { PageMetadata } from "../models/pageMetadata";
import { hintSeen, markHintSeen } from "../hints";
import { findConflictingPlugins } from "../utils/conflictingPlugins";

export const PAGE_TREE_VIEW_TYPE = "sub-page-tree";

/**
 * 侧栏。只做三件事：读 plugin.service 的索引 → 构建行 → 把交互转交给门面。
 * 不读写文件、不判断模型规则（那些都在 core 里）。
 */
export class PageTreeView extends ItemView {
	private expanded = new Set<string>();
	private rows: PageNode[] = [];
	private listEl!: HTMLElement;
	private emptyEl!: HTMLElement;
	private searchEl!: HTMLInputElement;
	private searchTerm = "";
	private searchTimer: number | null = null;
	private focusId: PageId | null = null;
	private renderedOperations?: PageOperationService;
	private lastOpenedFile: TFile | null = null;
	private metadataCache = new Map<string, PageMetadata>();
	private metadataEpoch = -1;
	private branchItems = new Map<string, HTMLElement>();
	private animator = new BranchAnimator();
	private drag = createDragController({
		isForbidden: (draggedId, targetId) =>
			draggedId === targetId || isDescendantId(targetId as PageId, draggedId as PageId),
		onDropOn: (draggedId, targetId) => this.moveAsChild(draggedId, targetId),
		onDropBetween: (draggedId, targetId, position) => this.reorderBefore(draggedId, targetId, position),
		onDropRoot: (draggedId) => this.moveAsChild(draggedId, null),
		canDropOn: (id) => {
			const node = this.service.getNode(id as PageId);
			return !!node && node.kind !== "attachment";
		},
		onDropFiles: (targetId, files, skipped) => void this.importFiles(targetId as PageId | null, files, skipped),
	});

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: SubPagePlugin,
	) {
		super(leaf);
		// 展开态不在这里从 plugin 拷贝：视图可能早于 loadSettings 构造，
		// 那一刻的 settings 是默认空值。render() 每帧重读才是唯一入口。
	}

	private get service() {
		return this.plugin.service;
	}

	getViewType(): string {
		return PAGE_TREE_VIEW_TYPE;
	}

	getDisplayText(): string {
		return this.plugin.t("view.tree.name");
	}

	getIcon(): string {
		return "list-tree";
	}

	async onOpen(): Promise<void> {
		this.buildChrome();
		this.lastOpenedFile = this.app.workspace.getActiveFile();
		this.render();
		this.registerEvent(this.app.workspace.on("file-open", (file) => this.onFileOpen(file)));
		// 页面模型是「任意笔记都是页面」，这件事光看树看不出来 —— 第一次打开说一遍。
		if (!hintSeen(this.app, "welcome")) {
			markHintSeen(this.app, "welcome");
			new Notice(this.plugin.t("hint.welcome"), 8000);
		}
		if (findConflictingPlugins(this.app).length > 0 && !hintSeen(this.app, "folder-note")) {
			markHintSeen(this.app, "folder-note");
			new Notice(this.plugin.t("hint.folderNote"), 12000);
		}
	}

	async onClose(): Promise<void> {
		this.animator.cancelAll();
		this.branchItems.clear();
		this.cancelSearchRender();
		this.drag.destroy();
	}

	// ------------------------------------------------------------ 搜索输入

	/** 搜索输入的防抖：连续按键只算最后一次。 */
	private scheduleSearchRender(): void {
		this.cancelSearchRender();
		this.searchTimer = window.setTimeout(() => {
			this.searchTimer = null;
			this.render();
		}, 150);
	}

	private cancelSearchRender(): void {
		if (this.searchTimer === null) return;
		window.clearTimeout(this.searchTimer);
		this.searchTimer = null;
	}

	// ------------------------------------------------------------ 骨架

	private buildChrome(): void {
		const container = this.contentEl;
		container.empty();
		container.addClass("sp-sidebar");

		const toolbar = container.createDiv({ cls: "sp-toolbar" });
		this.searchEl = toolbar.createEl("input", {
			cls: "sp-search",
			attr: { type: "search", placeholder: this.plugin.t("action.search"), "aria-label": this.plugin.t("action.search") },
		});
		// 先更新可操作的行，避免按 Tab 后仍能操作上一条查询的结果。
		this.searchEl.addEventListener("input", () => {
			this.searchTerm = this.searchEl.value;
			// 每按一个键都要全库搜索并重画整棵树，太重：等手停下来再算。
			this.scheduleSearchRender();
		});
		this.searchEl.addEventListener("keydown", (event: KeyboardEvent) => {
			if (event.key === "Escape" && this.searchEl.value !== "") {
				event.stopPropagation();
				this.searchEl.value = "";
				this.searchTerm = "";
				this.cancelSearchRender();
				this.render();
			}
		});
		iconButton(toolbar, "plus", this.plugin.t("action.newPage")).addEventListener("click", () =>
			openCreate(this.plugin, null),
		);

		this.listEl = container.createDiv({ cls: "sp-tree", attr: { role: "tree", "aria-label": this.plugin.t("view.tree.name") } });
		this.listEl.addEventListener("contextmenu", (event) => {
			if (event.target === this.listEl) {
				event.preventDefault();
				openPageMenu(this.plugin, event, { node: null });
			}
		});
		this.listEl.addEventListener("keydown", (event) => this.onKeyDown(event));
		const ownerWindow = this.listEl.ownerDocument.defaultView;
		if (ownerWindow) {
			// 侧栏行聚焦时优先处理 F2，避免宿主把按键交给正文标题。
			this.registerDomEvent(ownerWindow, "keydown", (event) => {
				if (event.key !== "F2" || !this.listEl.contains(event.target as Node | null)) return;
				this.onKeyDown(event);
				if (event.defaultPrevented) event.stopPropagation();
			}, true);
		}
		this.listEl.addEventListener("focusout", (event) => {
			if (!this.listEl.contains(event.relatedTarget as Node | null)) {
				this.listEl.querySelector(".is-focused")?.removeClass("is-focused");
			}
		});
		this.emptyEl = container.createDiv({ cls: "sp-empty" });
		this.drag.attach(this.listEl, this.emptyEl);
	}

	// ------------------------------------------------------------ 渲染

	/** 设置里的展开状态被整体搬动过（改名 / 移动）后，视图收下新版而不是自己再算一遍。 */
	applyExpanded(ids: ReadonlySet<string>): void {
		this.expanded = new Set(ids);
	}

	render(): void {
		if (!this.listEl) return;
		this.animator.cancelAll();
		this.branchItems.clear();
		const restoreFocus = this.listEl.contains(this.listEl.ownerDocument.activeElement);
		const operations = this.service.operations;
		if (this.metadataEpoch !== this.service.metadataEpoch) {
			this.metadataEpoch = this.service.metadataEpoch;
			this.metadataCache.clear();
		}
		if (this.renderedOperations !== operations) {
			this.renderedOperations = operations;
			this.focusId = null;
			this.drag.reset();
		}
		// 展开态以设置为唯一真相，每帧重读。视图可能早于 loadSettings 构造，
		// 构造时拿到的是默认空值；若在首帧把空集写回设置，就会把持久化的展开态洗掉。
		// 因此 render 只读不写，变更一律由交互方法显式 setExpandedIds 落盘。
		this.expanded = new Set(this.plugin.expandedIds);
		const snapshotIds = new Set(Array.from(this.service.index.current.nodes.keys()) as string[]);
		// 失效 ID 只在显示层裁掉，不回写设置——回写只能由交互方法做。
		this.expanded = pruneExpanded(this.expanded, snapshotIds);

		if (this.searchTerm.trim() !== "") {
			this.renderSearch();
		} else {
			this.renderTree();
		}
		const focusId = this.rows.find((row) => row.id === this.focusId)?.id ?? this.rows[0]?.id ?? null;
		this.setFocusRing(focusId, restoreFocus);
		if (!focusId && restoreFocus) this.searchEl.focus();
		void this.ensureMetadata(this.rows);
	}

	private renderTree(): void {
		this.rows = flattenTree({
			getRoots: () => this.service.getRoots(),
			getChildren: (id) => this.service.getChildren(id),
			expanded: this.expanded,
		});

		this.listEl.empty();
		this.listEl.removeClass("is-search");
		const current = this.currentPageId();
		if (typeof this.listEl.createDiv === "function") {
			for (const root of this.service.getRoots()) {
				this.appendBranch(this.listEl, root, current);
			}
		} else {
			for (const node of this.rows) {
				this.appendRow(node, { expanded: this.expanded.has(node.id), current: node.id === current });
			}
		}
		this.renderEmptyState();
	}

	private appendBranch(container: HTMLElement, node: PageNode, current: PageId | null): void {
		const isExpanded = this.expanded.has(node.id);
		const itemEl = container.createDiv({ cls: "sp-item", attr: { "data-item-id": node.id } });
		this.branchItems.set(node.id, itemEl);
		this.appendRow(node, { expanded: isExpanded, current: node.id === current }, itemEl);
		if (isExpanded && node.childIds.length > 0) {
			const childrenEl = itemEl.createDiv({ cls: "sp-children" });
			for (const child of this.service.getChildren(node.id)) {
				this.appendBranch(childrenEl, child, current);
			}
		}
	}

	/**
	 * 图标和描述在 frontmatter 里，扫描时读不到（读文件比读目录贵一个数量级）。
	 * 所以先按缺省图标画出来，读到真实值后尽量原位替换单行，避免全树重绘打断展开动画。
	 */
	private async ensureMetadata(nodes: PageNode[]): Promise<void> {
		const epoch = this.service.metadataEpoch;
		const missing = nodes.filter((node) => node.filePath && !this.metadataCache.has(node.id));
		if (missing.length === 0) return;
		let needsFullRender = false;
		for (const node of missing) {
			if (this.metadataCache.has(node.id)) continue;
			const metadata = await this.service.metadataFor(node.id).catch(() => node.metadata);
			if (epoch !== this.service.metadataEpoch) return;
			if (this.metadataCache.has(node.id)) continue;
			this.metadataCache.set(node.id, metadata);
			// 已折叠的子行只需缓存元数据。搜索中的可见行没有 branchItems，仍需重绘。
			if ((metadata.icon || metadata.description) && !this.refreshRow(node) &&
				this.rows.some((row) => row.id === node.id)) {
				needsFullRender = true;
			}
		}
		if (needsFullRender) this.render();
	}

	private refreshRow(node: PageNode): boolean {
		const itemEl = this.branchItems.get(node.id);
		if (!itemEl) return false;
		const oldRow = findDirectChild(itemEl, "sp-row");
		if (!oldRow) return false;
		const hadFocus = oldRow.hasClass("is-focused");
		const wasActive = oldRow.ownerDocument.activeElement === oldRow;
		const tabIndex = oldRow.getAttribute("tabindex") ?? "-1";
		const newRow = this.createInteractiveRow(node, {
			expanded: this.expanded.has(node.id),
			current: node.id === this.currentPageId(),
		});
		newRow.setAttribute("tabindex", tabIndex);
		newRow.toggleClass("is-focused", hadFocus);
		oldRow.replaceWith(newRow);
		if (wasActive) newRow.focus();
		return true;
	}

	private renderSearch(): void {
		const hits = this.rows = this.service.search(this.searchTerm);
		this.listEl.empty();
		this.listEl.addClass("is-search");
		if (hits.length === 0) {
			this.listEl.createDiv({ cls: "sp-empty-hint", text: this.plugin.t("notice.noMatches") });
		}
		for (const node of hits) {
			const trail = this.service
				.getAncestors(node.id)
				.map((ancestor) => ancestor.title)
				.join(" / ");
			this.appendRow(node, { expanded: false, current: false, trail, highlight: this.searchTerm, showTwisty: false });
		}
		this.emptyEl.empty();
	}

	private appendRow(
		node: PageNode,
		options: { expanded: boolean; current: boolean; trail?: string; highlight?: string; showTwisty?: boolean },
		container: HTMLElement = this.listEl,
	): void {
		container.appendChild(this.createInteractiveRow(node, options));
	}

	private createInteractiveRow(
		node: PageNode,
		options: { expanded: boolean; current: boolean; trail?: string; highlight?: string; showTwisty?: boolean },
	): HTMLElement {
		const row = buildRow({
			node,
			...options,
			metadata: this.metadataCache.get(node.id) ?? node.metadata,
		});
		const operations = this.service.operations;
		row.addEventListener("focus", () => this.setFocusRing(node.id, false));
		row.addEventListener("click", (event) => this.onRowClick(event, node));
		row.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.focusId = node.id;
			openPageMenu(this.plugin, event, { node });
		});
		// 移动端没有右键：长按 500ms 弹出同一套菜单。
		if (!Platform.isDesktopApp) this.attachLongPress(row, node, operations);
		return row;
	}

	private renderEmptyState(): void {
		this.emptyEl.empty();
		if (this.rows.length > 0) return;
		const { pageRoot: root, rootMissing } = this.service.index.current;
		if (rootMissing) {
			// 页面根不存在与页面根为空要分开说 —— 前者是配置错了。
			this.emptyEl.createDiv({ cls: "sp-empty-text", text: this.plugin.t("notice.rootMissing", { path: root }) });
			const pick = this.emptyEl.createEl("button", { text: this.plugin.t("action.chooseRoot") });
			pick.addEventListener("click", () => {
				// 打开插件设置页，让用户自己选目录 —— 不在这里猜一个目录名。
				this.plugin.openSettings();
			});
			return;
		}
		this.emptyEl.createDiv({ cls: "sp-empty-text", text: this.plugin.t("notice.empty") });
		const create = this.emptyEl.createEl("button", { text: this.plugin.t("action.newPage"), cls: "mod-cta" });
		create.addEventListener("click", () => openCreate(this.plugin, null));
	}

	// ------------------------------------------------------------ 交互

	private onRowClick(event: MouseEvent, node: PageNode): void {
		this.focusId = node.id;
		const target = event.target as HTMLElement;
		const canToggle = node.childIds.length > 0 && !this.searchTerm.trim();
		const clickedTwisty = canToggle && Boolean(target.closest(".sp-twisty"));
		const opensNote = node.kind !== "group" && !clickedTwisty;
		const shouldToggleParent = node.kind === "parent" && canToggle &&
			(clickedTwisty || !this.expanded.has(node.id) || this.currentPageId() === node.id);
		if ((node.kind === "group" && canToggle) || shouldToggleParent) this.toggle(node);
		this.setFocusRing(node.id);
		if (opensNote) void openPage(this.plugin, node);
	}

	private toggle(node: PageNode): void {
		this.setBranchExpanded(node, !this.expanded.has(node.id));
	}

	private setBranchExpanded(node: PageNode, expand: boolean): void {
		if (node.childIds.length === 0) return;
		if (expand) this.expanded.add(node.id);
		else this.expanded.delete(node.id);
		void this.plugin.setExpandedIds(this.expanded);

		const itemEl = this.branchItems.get(node.id);
		if (!itemEl) {
			this.render();
			return;
		}
		this.rows = flattenTree({
			getRoots: () => this.service.getRoots(),
			getChildren: (id) => this.service.getChildren(id),
			expanded: this.expanded,
		});
		const row = findDirectChild(itemEl, "sp-row");
		if (row) {
			row.setAttribute("aria-expanded", String(expand));
			const twisty = row.querySelector<HTMLElement>(".sp-twisty");
			twisty?.toggleClass("is-open", expand);
			twisty?.querySelector<HTMLElement>(".sp-twisty-fallback")?.toggleClass("is-open", expand);
		}
		const existingChildren = findDirectChild(itemEl, "sp-children");
		if (expand) {
			const fromHeight = existingChildren ? (this.animator.cancel(node.id) ?? 0) : undefined;
			const childrenEl = existingChildren ?? itemEl.createDiv({ cls: "sp-children" });
			if (existingChildren) {
				this.clearDescendantBranches(existingChildren, node.id);
				existingChildren.empty();
			}
			const current = this.currentPageId();
			for (const child of this.service.getChildren(node.id)) {
				this.appendBranch(childrenEl, child, current);
			}
			this.animator.expand(node.id, childrenEl, fromHeight);
			void this.ensureMetadata(this.rows);
		} else if (existingChildren) {
			this.clearDescendantBranches(existingChildren, node.id);
			this.animator.collapse(node.id, existingChildren);
		}
	}

	private clearDescendantBranches(container: HTMLElement, rootId: string): void {
		for (const el of Array.from(container.querySelectorAll<HTMLElement>(".sp-item"))) {
			const id = el.getAttribute("data-item-id");
			if (!id || id === rootId) continue;
			this.animator.cancel(id);
			this.branchItems.delete(id);
		}
	}

	private onKeyDown(event: KeyboardEvent): void {
		const target = event.target as HTMLElement | null;
		const id = target?.closest(".sp-row")?.getAttribute("data-id");
		const node = this.rows.find((row) => row.id === id);
		if (!node) return;
		const map: Record<string, "up" | "down" | "left" | "right" | "home" | "end"> = {
			ArrowUp: "up",
			ArrowDown: "down",
			ArrowLeft: "left",
			ArrowRight: "right",
			Home: "home",
			End: "end",
		};
		const direction = map[event.key];
		if (direction) {
			event.preventDefault();
			if (this.searchTerm.trim() && (direction === "left" || direction === "right")) return;
			const result = navigate(this.rows, node.id, direction, this.expanded);
			if (result.focusId) {
				this.focusId = result.focusId;
				if (result.expanded !== null) {
					const targetNode = this.service.index.current.nodes.get(result.focusId)
						?? this.rows.find((row) => row.id === result.focusId);
					if (targetNode) this.setBranchExpanded(targetNode, result.expanded);
					else {
						if (result.expanded) this.expanded.add(result.focusId);
						else this.expanded.delete(result.focusId);
						void this.plugin.setExpandedIds(this.expanded);
						this.render();
					}
				}
				this.setFocusRing(result.focusId);
			}
			return;
		}
		// Windows/Linux 的 Backspace 是退格键，不承载删除页面；仅 macOS 沿用 Backspace 删除。
		const isDeleteKey = event.key === "Delete" || (event.key === "Backspace" && Platform.isMacOS);
		if (event.key === "Enter") {
			event.preventDefault();
			void openPage(this.plugin, node);
		} else if (event.key === "F2") {
			event.preventDefault();
			openRename(this.plugin, node);
		} else if (isDeleteKey) {
			event.preventDefault();
			void requestDelete(this.plugin, node);
		}
	}

	private setFocusRing(id: PageId | null, focus = true): void {
		if (!this.listEl) return;
		const previousId = this.focusId;
		this.focusId = id;
		// 只动上一次和这一次的两行：全量遍历要逐行改属性，万行规模下每次按键都扫一遍太贵。
		const previous = previousId && previousId !== id ? this.rowFor(previousId) : undefined;
		const target = this.rowFor(id);
		if (previous) {
			previous.toggleClass("is-focused", false);
			previous.setAttribute("tabindex", "-1");
		}
		if (target) {
			target.toggleClass("is-focused", focus || target === target.ownerDocument.activeElement);
			target.setAttribute("tabindex", "0");
			if (focus) target.focus();
		}
	}

	/** 找某一行的元素。展开态的行挂在分支容器里，搜索结果没有分支容器。 */
	private rowFor(id: string | null): HTMLElement | undefined {
		if (!id) return undefined;
		const item = this.branchItems.get(id);
		if (item) return findDirectChild(item, "sp-row");
		return this.listEl.querySelector<HTMLElement>(`.sp-row[data-id="${cssEscape(id)}"]`) ?? undefined;
	}

	private attachLongPress(row: HTMLElement, node: PageNode, operations: PageOperationService): void {
		let timer: number | null = null;
		row.addEventListener("touchstart", () => {
			timer = window.setTimeout(() => {
				if (!row.isConnected || !this.service.isCurrentOperationSource(operations)) return;
				const rect = row.getBoundingClientRect();
				// 长按弹的是同一套菜单：移动端没有右键，条目不该有两份实现。
				openPageMenuAt(this.plugin, { x: rect.left + 24, y: rect.top + rect.height / 2 }, { node });
			}, 500);
		});
		const cancel = () => {
			if (timer !== null) window.clearTimeout(timer);
			timer = null;
		};
		row.addEventListener("touchend", cancel);
		row.addEventListener("touchmove", cancel);
	}

	// ------------------------------------------------------------ 拖拽落点

	private async importFiles(targetId: PageId | null, files: File[], skipped: number): Promise<void> {
		if (skipped || files.length === 0) new Notice(this.plugin.t("notice.importFilesOnly"));
		if (files.length === 0) return;
		const operations = this.renderedOperations;
		if (!operations || !this.service.isCurrentOperationSource(operations)) {
			new Notice(this.plugin.t("error.pageRootChanged"));
			return;
		}
		const result = await operations.importFiles(targetId, files);
		if (!result.ok) {
			new Notice(result.message);
			return;
		}
		const { parentId, imported, failures } = result.value;
		new Notice(this.plugin.t("notice.imported", { count: imported }));
		if (failures.length) new Notice(this.plugin.t("notice.importFailed", { detail: failures.join("\n") }), 8000);
		if (result.warning) new Notice(result.warning);
		if (!this.service.isCurrentOperationSource(operations)) return;
		if (parentId) {
			const ancestors = this.service.getAncestors(parentId).map((node) => node.id);
			this.expanded = expandAncestors(this.expanded, [...ancestors, parentId]);
			void this.plugin.setExpandedIds(this.expanded);
		}
		this.searchEl.value = this.searchTerm = "";
		this.cancelSearchRender();
		this.render();
	}

	private moveAsChild(draggedId: string, targetId: string | null): void {
		const operations = this.service.operations;
		void operations.movePage(draggedId as PageId, targetId as PageId | null).then((result) => {
			if (!result.ok) {
				new Notice(result.message);
				return;
			}
			if (result.warning) new Notice(result.warning);
			if (targetId && this.service.isCurrentOperationSource(operations) && this.expandPageAncestors(result.value)) this.render();
		});
	}

	private reorderBefore(draggedId: string, targetId: string, position: "before" | "after"): void {
		void this.service.operations.moveBeside(draggedId as PageId, targetId as PageId, position).then((result) => {
			if (!result.ok) new Notice(result.message);
			else if (result.warning) new Notice(result.warning);
		});
	}

	// ------------------------------------------------------------ 当前页面

	private currentPageId(file = this.app.workspace.getActiveFile()): PageId | null {
		if (!(file instanceof TFile)) return null;
		return this.service.nodeForFilePath(file.path)?.id ?? null;
	}

	private expandPageAncestors(id: PageId): boolean {
		const ancestors = this.service.getAncestors(id).map((node) => node.id);
		const expanded = expandAncestors(this.expanded, ancestors);
		if (expanded.size === this.expanded.size) return false;
		this.expanded = expanded;
		void this.plugin.setExpandedIds(this.expanded);
		return true;
	}

	/** 切换文件时才自动展开，保留用户对当前文件所在目录的折叠操作。 */
	private onFileOpen(file: TFile | null): void {
		if (file === this.lastOpenedFile) return;
		this.lastOpenedFile = file;
		const id = this.currentPageId(file);
		if (id && this.expandPageAncestors(id)) this.render();
		for (const row of Array.from(this.listEl.querySelectorAll<HTMLElement>(".sp-row"))) {
			row.toggleClass("is-current", row.getAttribute("data-id") === id);
		}
		this.listEl.querySelector<HTMLElement>(`.sp-row.is-current`)?.scrollIntoView({ block: "nearest" });
	}

	/** 展开/折叠当前页面的整条祖先链，命令面板用。 */
	expandAll(): void {
		const ids = new Set<string>();
		for (const node of this.service.nodes) {
			if (node.childIds.length > 0) ids.add(node.id);
		}
		this.expanded = ids;
		void this.plugin.setExpandedIds(this.expanded);
		this.render();
	}

	collapseAll(): void {
		this.expanded = new Set();
		void this.plugin.setExpandedIds(this.expanded);
		this.render();
	}

	/** 主动定位会退出搜索并展开当前文件的祖先链。 */
	revealCurrent(): void {
		const id = this.currentPageId();
		if (!id) return;
		this.revealPage(id);
	}

	/**
	 * 把指定页面定位到眼前：展开祖先链、滚动到该行、移焦点环，再短暂高亮一下。
	 * 目标由调用方给 —— 标签页右键定位的是那一个标签页的文件，未必是当前活动文件。
	 */
	revealPage(id: PageId): void {
		if (!this.service.index.current.nodes.has(id)) return;
		this.searchTerm = "";
		if (this.searchEl) this.searchEl.value = "";
		this.cancelSearchRender();
		// expandPageAncestors 变化时已落盘；没变化则无需写。
		this.expandPageAncestors(id);
		this.render();
		this.setFocusRing(id);
		const row = this.listEl?.querySelector<HTMLElement>(`.sp-row[data-id="${cssEscape(id)}"]`);
		row?.scrollIntoView({ block: "nearest" });
		this.flashRow(row);
	}

	/**
	 * 短暂高亮落点。被定位的行若不是当前活动文件，行上不会常驻高亮，
	 * 这一下动画是唯一的落点信号，所以不能省。
	 * 同一行连续定位时动画不会重播：摘掉类、强制回流，再挂回去。
	 */
	private flashRow(row: HTMLElement | null | undefined): void {
		if (!row) return;
		row.removeClass("is-revealed");
		void row.offsetWidth;
		row.addClass("is-revealed");
	}
}

/** 属性选择器里的 id 可能含引号或中文标点，转义一次再查。 */
function cssEscape(value: string): string {
	return value.replace(/["\\]/g, "\\$&");
}

function findDirectChild(parent: HTMLElement, className: string): HTMLElement | undefined {
	for (const child of Array.from(parent.children)) {
		const el = child as HTMLElement & { hasClass?: (cls: string) => boolean };
		if (typeof el.hasClass === "function" ? el.hasClass(className) : el.classList?.contains(className)) {
			return el;
		}
	}
	return undefined;
}

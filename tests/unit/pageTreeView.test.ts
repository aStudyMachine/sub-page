import { TFile, WorkspaceLeaf } from "obsidian";
import { expect, it, vi } from "vitest";
import type SubPagePlugin from "../../src/main";
import type { PageId } from "../../src/models/pageId";
import type { PageNode } from "../../src/models/pageNode";
import { PageTreeView } from "../../src/views/pageTreeView";

const { platform, requestDelete } = vi.hoisted(() => ({
	platform: { isDesktopApp: true, isMacOS: false },
	requestDelete: vi.fn(),
}));

vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	Platform: platform,
	setIcon: (el: { createSpan?: (opts?: { cls?: string }) => unknown }) => {
		el.createSpan?.({ cls: "svg-icon" });
	},
	Modal: class {},
	ItemView: class {
		constructor(leaf: { app: unknown }) {
			Object.assign(this, { app: leaf.app });
		}
		registerEvent() {}
	},
}));

vi.mock("../../src/components/pageContextMenu", async (importOriginal) => ({
	...await importOriginal<typeof import("../../src/components/pageContextMenu")>(),
	requestDelete,
}));

const folder = {
	id: "jvm" as PageId, kind: "group", childIds: ["jvm/gc" as PageId], filePath: null,
} satisfies Partial<PageNode>;
const note = { id: "jvm/gc" as PageId, childIds: [], filePath: "jvm/gc.md" };
const other = { id: "home" as PageId, childIds: [], filePath: "home.md" };
const parent = { ...folder, kind: "parent", filePath: "jvm/jvm.md" } satisfies Partial<PageNode>;

async function openTree(
	initiallyExpanded: string[] = [folder.id],
	branch: Partial<PageNode> = folder,
) {
	let activeFile = Object.assign(new TFile(), { path: note.filePath });
	let onFileOpen: (file: TFile | null) => void = () => {};
	const workspace = {
		getActiveFile: () => activeFile,
		getLeaf: () => ({ openFile }),
		on: (_event: string, callback: typeof onFileOpen) => { onFileOpen = callback; },
	};
	const file = Object.assign(new TFile(), { path: branch.filePath });
	const openFile = vi.fn(async (_file: TFile) => {});
	let saved = new Set(initiallyExpanded);
	let setCalls = 0;
	const movePage = vi.fn(async (_source: PageId, _target: PageId) => ({ ok: true, value: note.id }));
	const index = { current: { nodes: new Map([branch, note, other].map((node) => [node.id, node])) } };
	const plugin = {
		app: { workspace, vault: { getAbstractFileByPath: () => file } },
		get expandedIds() { return new Set(saved); },
		setExpandedIds: (ids: Set<string>) => { saved = new Set(ids); setCalls += 1; },
		service: {
			operations: { movePage },
			isCurrentOperationSource: () => true,
			index,
			getRoots: () => [branch, other],
			getChildren: () => [note],
			getAncestors: (id: PageId) => id === note.id ? [folder] : [],
			nodeForFilePath: (path: string) => [branch, note, other].find((node) => node.filePath === path),
		},
	} as unknown as SubPagePlugin;
	const leaf = { app: { workspace, loadLocalStorage: () => true } } as unknown as WorkspaceLeaf;
	const view = new PageTreeView(leaf, plugin);
	const rows: { id: PageId; current: boolean }[] = [];
	// 行的类与滚动次数单独记：rows 的形状有别的用例在断言，不能往里塞字段。
	const rowClasses = new Map<PageId, Set<string>>();
	const rowScrolls = new Map<PageId, number>();
	const rowEl = (row: { id: PageId; current: boolean }) => ({
		ownerDocument: { activeElement: null },
		getAttribute: () => row.id,
		toggleClass: (name: string, enabled: boolean) => {
			if (name === "is-current") row.current = enabled;
			const classes = rowClasses.get(row.id) ?? new Set<string>();
			if (enabled) classes.add(name);
			else classes.delete(name);
			rowClasses.set(row.id, classes);
		},
		setAttribute: () => {},
		focus: () => {},
		addClass: (name: string) => {
			const classes = rowClasses.get(row.id) ?? new Set<string>();
			classes.add(name);
			rowClasses.set(row.id, classes);
		},
		removeClass: (name: string) => {
			rowClasses.get(row.id)?.delete(name);
		},
		hasClass: (name: string) => rowClasses.get(row.id)?.has(name) ?? false,
		scrollIntoView: () => {
			rowScrolls.set(row.id, (rowScrolls.get(row.id) ?? 0) + 1);
		},
	});
	Object.assign(view, {
		buildChrome: () => {},
		listEl: {
			ownerDocument: { activeElement: null },
			contains: () => false,
			children: [],
			empty: () => { rows.length = 0; },
			removeClass: () => {},
			querySelectorAll: () => rows.map(rowEl),
			querySelector: (selector: string) => {
				const match = /data-id="([^"]*)"/.exec(selector);
				if (!match) return null;
				const row = rows.find((item) => item.id === match[1]);
				return row ? rowEl(row) : null;
			},
		},
		appendRow: (node: PageNode, options: { current: boolean }) => rows.push({ id: node.id, current: options.current }),
		renderEmptyState: () => {},
		ensureMetadata: async () => {},
	});
	await view.onOpen();
	return {
		view,
		rows,
		saved: () => [...saved],
		setCalls: () => setCalls,
		setSaved: (ids: string[]) => { saved = new Set(ids); },
		rowClasses: (id: PageId) => [...(rowClasses.get(id) ?? [])],
		rowScrolls: (id: PageId) => rowScrolls.get(id) ?? 0,
		movePage,
		openFile,
		clickFolder: (selector: ".sp-twisty" | ".sp-icon" | null = null) => view["onRowClick"](
			{ target: { closest: (query: string) => query === selector ? {} : null } } as unknown as MouseEvent,
			branch as PageNode,
		),
		press: (key: string) => {
			const event = {
				key,
				target: { closest: () => ({ getAttribute: () => folder.id }) },
				preventDefault: vi.fn(),
			};
			view["onKeyDown"](event as unknown as KeyboardEvent);
			return event;
		},
		open: (path: string) => {
			if (path !== activeFile.path) activeFile = Object.assign(new TFile(), { path });
			onFileOpen(activeFile);
		},
	};
}

it("点击父页面标题或图标立即展开并打开笔记，点击折叠箭头只切换展开状态", async () => {
	const tree = await openTree([], parent);
	tree.clickFolder();
	expect(tree.openFile).toHaveBeenCalledWith(expect.objectContaining({ path: parent.filePath }));
	expect(tree.rows.map((row) => row.id)).toContain(note.id);
	tree.clickFolder(".sp-twisty");
	expect(tree.rows.map((row) => row.id)).not.toContain(note.id);
	tree.clickFolder(".sp-twisty");
	expect(tree.rows.map((row) => row.id)).toContain(note.id);
	expect(tree.openFile).toHaveBeenCalledTimes(1);

	tree.clickFolder(".sp-twisty");
	expect(tree.rows.map((row) => row.id)).not.toContain(note.id);
	tree.clickFolder(".sp-icon");
	expect(tree.openFile).toHaveBeenCalledTimes(2);
	expect(tree.rows.map((row) => row.id)).toContain(note.id);
	tree.open(parent.filePath);
	tree.clickFolder(".sp-icon");
	expect(tree.openFile).toHaveBeenCalledTimes(3);
	expect(tree.rows.map((row) => row.id)).not.toContain(note.id);
});

it.each([note.filePath, other.filePath])("从 %s 打开已展开的父页面时保留子页面，再点才折叠", async (path) => {
	const tree = await openTree([parent.id], parent);
	tree.open(path);
	tree.clickFolder();
	expect(tree.openFile).toHaveBeenCalledWith(expect.objectContaining({ path: parent.filePath }));
	expect(tree.rows.map((row) => row.id)).toContain(note.id);
	expect(tree.saved()).toEqual([parent.id]);
	tree.open(parent.filePath);
	expect(tree.rows).toContainEqual({ id: parent.id, current: true });
	tree.clickFolder();
	expect(tree.rows.map((row) => row.id)).not.toContain(note.id);
	expect(tree.saved()).toEqual([]);
});

it("当前笔记位于分组内时，点击和键盘仍可折叠或展开分组", async () => {
	const tree = await openTree();
	tree.clickFolder();
	expect(tree.saved()).toEqual([]);
	tree.view.render();
	tree.open(note.filePath);
	expect(tree.rows.map((row) => row.id)).toEqual([folder.id, other.id]);
	tree.clickFolder();
	expect(tree.rows).toContainEqual({ id: note.id, current: true });
	tree.press("ArrowLeft");
	expect(tree.rows.map((row) => row.id)).toEqual([folder.id, other.id]);
	tree.press("ArrowRight");
	expect(tree.rows).toContainEqual({ id: note.id, current: true });
});

it("拖入页面后使用移动结果展开目标的祖先链", async () => {
	const tree = await openTree([]);
	const previousTargetId = "jvm.md" as PageId;
	tree.view["moveAsChild"](note.id, previousTargetId);
	await vi.waitFor(() => expect(tree.saved()).toEqual([folder.id]));
	expect(tree.movePage).toHaveBeenCalledWith(note.id, previousTargetId);
	expect(tree.rows.map((row) => row.id)).toContain(note.id);
});

it("首次重绘保留折叠状态，切换笔记和主动定位仍会展开祖先链", async () => {
	const tree = await openTree([]);
	expect(tree.saved()).toEqual([]);
	tree.open(other.filePath);
	expect(tree.rows).toContainEqual({ id: other.id, current: true });
	tree.open(note.filePath);
	expect(tree.saved()).toEqual([folder.id]);
	expect(tree.rows).toContainEqual({ id: note.id, current: true });
	tree.view.collapseAll();
	expect(tree.saved()).toEqual([]);
	tree.view.revealCurrent();
	expect(tree.rows).toContainEqual({ id: note.id, current: true });
});

it("定位指定页面会展开祖先链、滚动到该行并短暂高亮", async () => {
	const tree = await openTree([]);
	tree.view.revealPage(note.id);
	expect(tree.saved()).toEqual([folder.id]);
	expect(tree.rows.map((row) => row.id)).toContain(note.id);
	expect(tree.rowScrolls(note.id)).toBe(1);
	expect(tree.rowClasses(note.id)).toContain("is-revealed");
});

it("定位树里没有的页面时不动任何状态", async () => {
	const tree = await openTree([]);
	tree.view.revealPage("missing" as PageId);
	expect(tree.saved()).toEqual([]);
	expect(tree.rows.map((row) => row.id)).not.toContain("missing");
});

it("仅 macOS 用 Backspace 删除页面，Windows/Linux 只响应 Delete", async () => {
	const tree = await openTree();
	const previous = platform.isMacOS;
	try {
		requestDelete.mockClear();
		platform.isMacOS = false;
		const backspace = tree.press("Backspace");
		expect(requestDelete).not.toHaveBeenCalled();
		expect(backspace.preventDefault).not.toHaveBeenCalled();
		const del = tree.press("Delete");
		expect(requestDelete).toHaveBeenCalledTimes(1);
		expect(del.preventDefault).toHaveBeenCalledTimes(1);

		requestDelete.mockClear();
		platform.isMacOS = true;
		const macBackspace = tree.press("Backspace");
		expect(requestDelete).toHaveBeenCalledTimes(1);
		expect(macBackspace.preventDefault).toHaveBeenCalledTimes(1);
		tree.press("Delete");
		expect(requestDelete).toHaveBeenCalledTimes(2);
	} finally {
		platform.isMacOS = previous;
		requestDelete.mockClear();
	}
});

it("重绘只读设置不回写：构造时设置为空也不会把空展开态洗掉", async () => {
	// 真实根因：视图构造早于 loadSettings，首帧 render 曾把空集写回设置，
	// 覆盖掉已持久化的展开态。现在 render 一律不写，改动只由交互落盘。
	const tree = await openTree([], folder);
	expect(tree.setCalls()).toBe(0);
	// 设置加载完成后重绘，从设置重新读取展开态。
	tree.setSaved([folder.id]);
	tree.view.render();
	expect(tree.rows.map((row) => row.id)).toContain(note.id);
	// 重绘仍然不写盘。
	expect(tree.setCalls()).toBe(0);
	expect(tree.saved()).toEqual([folder.id]);
});

it("重绘每次都重读设置，折叠态在连续重绘间保持稳定", async () => {
	const tree = await openTree([folder.id], folder);
	expect(tree.rows.map((row) => row.id)).toContain(note.id);
	// 外部（loadSettings/remap）更新了设置，下一次重绘要跟上。
	tree.setSaved([]);
	tree.view.render();
	expect(tree.rows.map((row) => row.id)).not.toContain(note.id);
	tree.setSaved([folder.id]);
	tree.view.render();
	expect(tree.rows.map((row) => row.id)).toContain(note.id);
	expect(tree.setCalls()).toBe(0);
});

it("展开折叠原位切换父行箭头且不重建父行 DOM，metadata 刷新不打断动画", async () => {
	interface DomStub {
		tag: string;
		parent: DomStub | null;
		children: DomStub[];
		classes: Set<string>;
		attrs: Record<string, string>;
		style: { overflowY: string; setProperty(name: string, value: string): void };
		ownerDocument: { activeElement: null; defaultView: null };
		scrollHeight: number;
		text: string;
		animateCalls: number;
		finishLast?: () => void;
		addClass(...names: string[]): void;
		removeClass(...names: string[]): void;
		toggleClass(name: string, force: boolean): void;
		hasClass(name: string): boolean;
		setAttribute(name: string, value: string): void;
		getAttribute(name: string): string | null;
		removeAttribute(name: string): void;
		setText(value: string): void;
		appendText(value: string): void;
		hasChildNodes(): boolean;
		empty(): void;
		remove(): void;
		appendChild(child: DomStub): void;
		replaceWith(next: DomStub): void;
		addEventListener(): void;
		contains(target: unknown): boolean;
		focus(): void;
		getBoundingClientRect(): { height: number };
		createDiv(opts?: { cls?: string; attr?: Record<string, string>; text?: string }): DomStub;
		createSpan(opts?: { cls?: string; text?: string }): DomStub;
		querySelector(selector: string): DomStub | null;
		querySelectorAll(selector: string): DomStub[];
		animate(): Animation;
	}
	const makeEl = (tag: string, opts?: { cls?: string; attr?: Record<string, string>; text?: string }): DomStub => {
		const el: DomStub = {
			tag,
			parent: null,
			children: [],
			classes: new Set((opts?.cls ?? "").split(/\s+/).filter(Boolean)),
			attrs: { ...(opts?.attr ?? {}) },
			style: { overflowY: "", setProperty: () => {} },
			ownerDocument: { activeElement: null, defaultView: null },
			scrollHeight: 80,
			text: opts?.text ?? "",
			animateCalls: 0,
			addClass: (...names) => names.forEach((n) => el.classes.add(n)),
			removeClass: (...names) => names.forEach((n) => el.classes.delete(n)),
			toggleClass: (name, force) => { if (force) el.classes.add(name); else el.classes.delete(name); },
			hasClass: (name) => el.classes.has(name),
			setAttribute: (name, value) => { el.attrs[name] = value; },
			getAttribute: (name) => el.attrs[name] ?? null,
			removeAttribute: (name) => { delete el.attrs[name]; },
			setText: (value) => { el.text = value; },
			appendText: (value) => { el.text += value; },
			hasChildNodes: () => el.children.length > 0,
			empty: () => { el.children.length = 0; },
			remove: () => {
				if (!el.parent) return;
				const idx = el.parent.children.indexOf(el);
				if (idx >= 0) el.parent.children.splice(idx, 1);
				el.parent = null;
			},
			appendChild: (child) => { child.parent = el; el.children.push(child); },
			replaceWith: (next) => {
				if (!el.parent) return;
				const idx = el.parent.children.indexOf(el);
				if (idx >= 0) { next.parent = el.parent; el.parent.children[idx] = next; }
				el.parent = null;
			},
			addEventListener: () => {},
			contains: () => false,
			focus: () => {},
			getBoundingClientRect: () => ({ height: el.scrollHeight }),
			createDiv: (childOpts) => { const c = makeEl("div", childOpts); el.appendChild(c); return c; },
			createSpan: (childOpts) => { const c = makeEl("span", childOpts); el.appendChild(c); return c; },
			querySelector: (selector) => el.querySelectorAll(selector)[0] ?? null,
			querySelectorAll: (selector) => {
				const cls = selector.startsWith(".") ? selector.slice(1) : "";
				const found: DomStub[] = [];
				const walk = (node: DomStub) => {
					for (const child of node.children) {
						if (cls && child.classes.has(cls)) found.push(child);
						walk(child);
					}
				};
				walk(el);
				return found;
			},
			animate: () => {
				el.animateCalls += 1;
				let resolve!: () => void;
				let reject!: () => void;
				const finished = new Promise<Animation>((res, rej) => {
					resolve = () => res(animation);
					reject = () => rej(new Error("aborted"));
				});
				const animation = { cancel: () => reject(), finished } as unknown as Animation;
				el.finishLast = resolve;
				return animation;
			},
		};
		return el;
	};

	vi.stubGlobal("createDiv", (opts?: { cls?: string; attr?: Record<string, string>; text?: string }) => makeEl("div", opts));
	try {
		const fullParent: PageNode = {
			id: parent.id!, title: "JVM", kind: "parent", filePath: parent.filePath!, key: "jvm",
			folderPath: "jvm", parentId: null, depth: 1, childIds: [note.id],
			descendantCount: 1, attachmentCount: 0, metadata: {}, modifiedAt: 0, createdAt: 0,
		};
		const fullNote: PageNode = {
			id: note.id, title: "GC", kind: "leaf", filePath: note.filePath, key: "gc.md",
			folderPath: "jvm", parentId: parent.id!, depth: 2, childIds: [],
			descendantCount: 0, attachmentCount: 0, metadata: {}, modifiedAt: 0, createdAt: 0,
		};
		let resolveNoteMeta!: (meta: { icon?: string; description?: string }) => void;
		let saved = new Set<string>();
		const listEl = makeEl("div", { cls: "sp-tree" });
		const plugin = {
			app: {
				workspace: { getActiveFile: () => null, getLeaf: () => ({ openFile: async () => {} }), on: () => {} },
				vault: { getAbstractFileByPath: () => null },
				loadLocalStorage: () => true,
			},
			get expandedIds() { return new Set(saved); },
			setExpandedIds: (ids: Set<string>) => { saved = new Set(ids); },
			service: {
				operations: {},
				metadataEpoch: 1,
				isCurrentOperationSource: () => true,
				index: { current: { nodes: new Map([[fullParent.id, fullParent], [fullNote.id, fullNote]]) } },
				getRoots: () => [fullParent],
				getChildren: (id: PageId) => (id === fullParent.id ? [fullNote] : []),
				getAncestors: () => [],
				nodeForFilePath: () => null,
				metadataFor: (id: PageId) => id === fullNote.id
					? new Promise((res) => { resolveNoteMeta = res; })
					: Promise.resolve({}),
			},
		} as unknown as SubPagePlugin;
		const view = new PageTreeView({ app: plugin.app } as unknown as WorkspaceLeaf, plugin);
		Object.assign(view, { buildChrome: () => {}, listEl, renderEmptyState: () => {} });
		await view.onOpen();

		const parentItem = listEl.children[0];
		const parentRowBefore = parentItem.children[0];
		const twistyBefore = parentRowBefore.querySelector(".sp-twisty")!;
		expect(parentRowBefore.getAttribute("aria-expanded")).toBe("false");
		expect(twistyBefore.hasClass("is-open")).toBe(false);

		view["onRowClick"]({ target: { closest: (q: string) => q === ".sp-twisty" ? twistyBefore : null } } as unknown as MouseEvent, fullParent);
		expect(parentItem.children[0]).toBe(parentRowBefore);
		expect(parentRowBefore.getAttribute("aria-expanded")).toBe("true");
		expect(twistyBefore.hasClass("is-open")).toBe(true);
		const childrenEl = parentItem.children[1];
		expect(childrenEl.hasClass("sp-children")).toBe(true);
		expect(childrenEl.animateCalls).toBe(1);

		// 子节点异步读取出自定义图标时，只原位替换子行，不销毁父行和正在动画的 .sp-children。
		await vi.waitFor(() => expect(resolveNoteMeta).toBeTypeOf("function"));
		resolveNoteMeta({ icon: "🔥" });
		await Promise.resolve();
		await Promise.resolve();
		expect(parentItem.children[0]).toBe(parentRowBefore);
		expect(parentItem.children[1]).toBe(childrenEl);

		// 完成展开动画后，再点击折叠，childrenEl 保留并在动画完成后才移除。
		childrenEl.finishLast?.();
		await Promise.resolve();
		await Promise.resolve();

		view["onRowClick"]({ target: { closest: (q: string) => q === ".sp-twisty" ? twistyBefore : null } } as unknown as MouseEvent, fullParent);
		expect(parentItem.children[0]).toBe(parentRowBefore);
		expect(parentRowBefore.getAttribute("aria-expanded")).toBe("false");
		expect(twistyBefore.hasClass("is-open")).toBe(false);
		expect(childrenEl.hasClass("is-collapsing")).toBe(true);
		expect(parentItem.children).toContain(childrenEl);

		childrenEl.finishLast?.();
		await Promise.resolve();
		await Promise.resolve();
		expect(parentItem.children).not.toContain(childrenEl);

		// 子页元数据返回时分支已开始折叠，更新缓存不应触发全树重绘。
		view["metadataCache"].delete(fullNote.id);
		view["setBranchExpanded"](fullParent, true);
		const collapsingChildren = parentItem.children[1];
		view["setBranchExpanded"](fullParent, false);
		resolveNoteMeta({ icon: "🔥" });
		await vi.waitFor(() => expect(view["metadataCache"].get(fullNote.id)).toEqual({ icon: "🔥" }));
		expect(listEl.children[0]).toBe(parentItem);
		expect(collapsingChildren.hasClass("is-animating")).toBe(true);
		collapsingChildren.finishLast?.();
		await Promise.resolve();
		expect(parentItem.children).not.toContain(collapsingChildren);
	} finally {
		vi.unstubAllGlobals();
	}
});

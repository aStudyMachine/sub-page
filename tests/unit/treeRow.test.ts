import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildRow } from "../../src/components/treeRow";
import type { PageId } from "../../src/models/pageId";
import type { PageNode } from "../../src/models/pageNode";

const setIconMock = vi.fn();

vi.mock("obsidian", async (importOriginal) => ({
	...await importOriginal<typeof import("obsidian")>(),
	Platform: { isDesktopApp: true },
	setIcon: (el: HTMLElement, icon: string) => setIconMock(el, icon),
}));

interface FakeElement {
	tag: string;
	classes: Set<string>;
	attrs: Record<string, string>;
	styles: Record<string, string>;
	children: FakeElement[];
	text: string;
	addClass(...names: string[]): void;
	removeClass(...names: string[]): void;
	setAttribute(name: string, value: string): void;
	setText(value: string): void;
	appendText(value: string): void;
	empty(): void;
	hasChildNodes(): boolean;
	createSpan(opts?: { cls?: string; text?: string }): FakeElement;
	createEl(tag: string, opts?: { cls?: string; text?: string }): FakeElement;
	style: { setProperty(name: string, value: string): void };
}

function createFakeElement(tag: string, opts?: { cls?: string; text?: string }): FakeElement {
	const classes = new Set((opts?.cls ?? "").split(/\s+/).filter(Boolean));
	const attrs: Record<string, string> = {};
	const styles: Record<string, string> = {};
	const children: FakeElement[] = [];
	const el: FakeElement = {
		tag,
		classes,
		attrs,
		styles,
		children,
		text: opts?.text ?? "",
		addClass: (...names) => names.forEach((name) => classes.add(name)),
		removeClass: (...names) => names.forEach((name) => classes.delete(name)),
		setAttribute: (name, value) => { attrs[name] = value; },
		setText: (value) => { el.text = value; },
		appendText: (value) => { el.text += value; },
		empty: () => { children.length = 0; el.text = ""; },
		hasChildNodes: () => children.length > 0,
		createSpan: (childOpts) => {
			const child = createFakeElement("span", childOpts);
			children.push(child);
			return child;
		},
		createEl: (childTag, childOpts) => {
			const child = createFakeElement(childTag, childOpts);
			children.push(child);
			return child;
		},
		style: {
			setProperty: (name, value) => { styles[name] = value; },
		},
	};
	return el;
}

const parentNode: PageNode = {
	id: "jvm" as PageId,
	title: "JVM",
	kind: "parent",
	key: "jvm",
	filePath: "jvm/jvm.md",
	folderPath: "jvm",
	parentId: null,
	depth: 1,
	childIds: ["jvm/gc" as PageId],
	descendantCount: 1,
	attachmentCount: 0,
	metadata: {},
	modifiedAt: 0,
	createdAt: 0,
};

const leafNode: PageNode = {
	...parentNode,
	id: "home" as PageId,
	title: "Home",
	kind: "leaf",
	key: "home.md",
	filePath: "home.md",
	folderPath: "",
	childIds: [],
	descendantCount: 0,
	attachmentCount: 0,
};

beforeEach(() => {
	setIconMock.mockReset();
	setIconMock.mockImplementation((el: FakeElement) => {
		el.createEl("svg");
	});
	Reflect.set(globalThis, "createDiv", (opts?: { cls?: string; text?: string }) => createFakeElement("div", opts));
});

afterEach(() => {
	Reflect.deleteProperty(globalThis, "createDiv");
});

it("有子节点的行渲染折叠箭头，展开态带 is-open，叶子行保留透明占位", () => {
	const collapsedRow = buildRow({ node: parentNode, expanded: false, current: false }) as unknown as FakeElement;
	const collapsedTwisty = collapsedRow.children[0];
	expect(collapsedTwisty.classes.has("sp-twisty")).toBe(true);
	expect(collapsedTwisty.classes.has("is-open")).toBe(false);
	expect(collapsedTwisty.classes.has("is-empty")).toBe(false);
	expect(collapsedTwisty.attrs["aria-hidden"]).toBe("true");
	expect(setIconMock).toHaveBeenCalledWith(collapsedTwisty, "right-triangle");

	const expandedRow = buildRow({ node: parentNode, expanded: true, current: false }) as unknown as FakeElement;
	expect(expandedRow.children[0].classes.has("is-open")).toBe(true);

	const leafRow = buildRow({ node: leafNode, expanded: false, current: false }) as unknown as FakeElement;
	const leafTwisty = leafRow.children[0];
	expect(leafTwisty.classes.has("sp-twisty")).toBe(true);
	expect(leafTwisty.classes.has("is-empty")).toBe(true);
});

it("搜索展平结果不渲染折叠箭头槽位，未渲染 SVG 时使用文本兜底", () => {
	const searchRow = buildRow({
		node: parentNode,
		expanded: false,
		current: false,
		trail: "Root",
		showTwisty: false,
	}) as unknown as FakeElement;
	expect(searchRow.children[0].classes.has("sp-icon")).toBe(true);

	setIconMock.mockImplementation(() => {});
	const fallbackRow = buildRow({ node: parentNode, expanded: true, current: false }) as unknown as FakeElement;
	const twisty = fallbackRow.children[0];
	expect(twisty.classes.has("sp-twisty-fallback")).toBe(true);
	expect(twisty.classes.has("is-open")).toBe(true);
	expect(twisty.text).toBe("▸");
});

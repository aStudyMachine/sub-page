// 直接引夹具而不是 "obsidian"：夹具里的 Menu 记着条目，官方 .d.ts 里的 Menu 不记。
// 运行时 "obsidian" 已被别名指到同一个夹具文件，两边拿到的是同一个类。
import { Menu, TFile, TFolder } from "../fixtures/obsidian";
import { expect, it, vi } from "vitest";
import { registerFileMenu } from "../../src/components/fileMenu";
import type SubPagePlugin from "../../src/main";

type FileMenuHandler = (menu: Menu, file: unknown, source: string) => void;

function createPlugin(nodeForPath?: (path: string) => { id: string } | undefined) {
	const handlers: FileMenuHandler[] = [];
	const activateTree = vi.fn(async () => {});
	const revealPage = vi.fn();
	const plugin = {
		registerEvent: () => {},
		app: {
			workspace: {
				on: (event: string, callback: FileMenuHandler) => {
					if (event === "file-menu") handlers.push(callback);
					return { event };
				},
			},
		},
		service: { nodeForFilePath: (path: string) => nodeForPath?.(path) },
		t: (key: string) => key,
		activateTree,
		getTreeView: () => ({ revealPage }),
	} as unknown as SubPagePlugin;

	return {
		plugin,
		handlers,
		activateTree,
		revealPage,
		fire: (source: string, path = "jvm/gc.md", file?: unknown) => {
			const menu = new Menu();
			for (const handler of handlers) handler(menu, file ?? Object.assign(new TFile(), { path }), source);
			return menu;
		},
	};
}

it("只在标签页来源的菜单里加定位条目", () => {
	const tree = createPlugin(() => ({ id: "jvm/gc" }));
	registerFileMenu(tree.plugin);

	expect(tree.fire("tab-header").items).toHaveLength(1);
	expect(tree.fire("more-options").items).toHaveLength(1);
	// 原生文件浏览器里已经有「在文件列表中显示当前文件」，两个浏览器的条目语义打架，不加。
	expect(tree.fire("file-explorer-context-menu").items).toHaveLength(0);
});

it("条目文案与图标固定，置灰状态按树里有没有节点判定", () => {
	const tree = createPlugin(() => ({ id: "jvm/gc" }));
	registerFileMenu(tree.plugin);

	const enabled = tree.fire("tab-header").items[0];
	expect(enabled.title).toBe("menu.revealInTree");
	expect(enabled.icon).toBe("list-tree");
	expect(enabled.disabled).toBe(false);

	const missing = createPlugin(() => undefined);
	registerFileMenu(missing.plugin);
	const disabled = missing.fire("tab-header").items[0];
	expect(disabled.disabled).toBe(true);
});

it("点击条目会打开面板并定位到菜单对应的那一页", async () => {
	const tree = createPlugin((path) => (path === "jvm/gc.md" ? { id: "jvm/gc" } : undefined));
	registerFileMenu(tree.plugin);

	const item = tree.fire("tab-header", "jvm/gc.md").items[0];
	item.clickHandler?.();

	await vi.waitFor(() => expect(tree.revealPage).toHaveBeenCalledWith("jvm/gc"));
	expect(tree.activateTree).toHaveBeenCalled();
});

it("条目置灰时点了也不会定位", async () => {
	const tree = createPlugin(() => undefined);
	registerFileMenu(tree.plugin);

	const item = tree.fire("tab-header").items[0];
	item.clickHandler?.();

	await Promise.resolve();
	expect(tree.activateTree).not.toHaveBeenCalled();
	expect(tree.revealPage).not.toHaveBeenCalled();
});

it("菜单对应的是文件夹时不加条目", () => {
	const tree = createPlugin(() => ({ id: "Java" }));
	registerFileMenu(tree.plugin);

	expect(tree.fire("tab-header", "Java", new TFolder()).items).toHaveLength(0);
});

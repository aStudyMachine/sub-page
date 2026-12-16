import { TFile } from "obsidian";
import type { Menu, TAbstractFile } from "obsidian";
import type SubPagePlugin from "../main";

/**
 * 宿主文件菜单里的「在子页面面板中定位当前文件」。
 *
 * 宿主只提供「往菜单里追加条目」的接口，位置由宿主的版式决定，
 * 插件不去插队 —— 插队要依赖宿主 DOM，宿主改版就会错位。
 */

/**
 * 只在标签页的菜单里加这个条目。
 *
 * 实测（Obsidian 1.15.1，CDP 驱动真实实例）：
 * - 右键当前文件标签页 → source = "tab-header"，菜单里带文件相关条目（重命名、删除文件…）；
 * - 右键原生文件浏览器里的文件 → source = "file-explorer-context-menu"，
 *   那里已经有「在文件列表中显示当前文件」，语义重复，不加；
 * - 右键**后台**标签页时宿主不触发 file-menu（只给标签页管理项），插件无处可加。
 */
const TAB_MENU_SOURCES = new Set(["tab-header", "more-options"]);

export function registerFileMenu(plugin: SubPagePlugin): void {
	plugin.registerEvent(
		plugin.app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile, source: string) => {
			if (!TAB_MENU_SOURCES.has(source)) return;
			if (!(file instanceof TFile)) return;
			const node = plugin.service.nodeForFilePath(file.path);
			menu.addItem((item) =>
				item
					.setTitle(plugin.t("menu.revealInTree"))
					.setIcon("list-tree")
					// 条目恒显示、目标不在树里就置灰：菜单结构稳定，用户才知道这个功能存在。
					.setDisabled(!node)
					.onClick(() => {
						if (!node) return;
						void plugin.activateTree().then(() => plugin.getTreeView()?.revealPage(node.id));
					}),
			);
		}),
	);
}

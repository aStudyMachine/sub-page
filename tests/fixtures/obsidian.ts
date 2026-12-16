// npm 包只提供类型，宿主运行时由集成测试按需模拟。
export class TFile {}
export class TFolder {}

/** 单元测试只需要记住菜单里有哪些条目、能不能点。 */
export class MenuItem {
	title = "";
	icon: string | null = null;
	disabled = false;
	clickHandler: (() => void) | null = null;

	setTitle(title: string): this {
		this.title = title;
		return this;
	}

	setIcon(icon: string | null): this {
		this.icon = icon;
		return this;
	}

	setDisabled(disabled: boolean): this {
		this.disabled = disabled;
		return this;
	}

	onClick(handler: () => void): this {
		this.clickHandler = handler;
		return this;
	}
}

export class Menu {
	readonly items: MenuItem[] = [];

	addItem(build: (item: MenuItem) => void): this {
		const item = new MenuItem();
		build(item);
		this.items.push(item);
		return this;
	}

	addSeparator(): this {
		return this;
	}

	showAtPosition(): this {
		return this;
	}
}

export { normalizePath } from "../../src/utils/pathUtils";

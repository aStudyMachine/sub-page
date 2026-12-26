import type { App } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type SubPagePlugin from "../../src/main";
import type { PageId } from "../../src/models/pageId";
import type { PageNode } from "../../src/models/pageNode";
import { CreatePageModal, MovePageModal, RenamePageModal } from "../../src/modals/pageModals";

vi.mock("obsidian", () => {
	class FakeElement {
		textContent = "";
		value = "";
		children: FakeElement[] = [];
		classes = new Set<string>();
		listeners = new Map<string, Array<(event?: unknown) => void>>();

		createDiv(opts?: { cls?: string; text?: string }): FakeElement {
			return this.append(opts);
		}
		createEl(_tag: string, opts?: { cls?: string; text?: string }): FakeElement {
			return this.append(opts);
		}
		private append(opts?: { cls?: string; text?: string }): FakeElement {
			const el = new FakeElement();
			if (opts?.cls) el.addClass(...opts.cls.split(/\s+/).filter(Boolean));
			if (opts?.text !== undefined) el.textContent = opts.text;
			this.children.push(el);
			return el;
		}
		addClass(...names: string[]): void {
			for (const name of names) this.classes.add(name);
		}
		toggleClass(name: string, force?: boolean): void {
			if (force === undefined ? !this.classes.has(name) : force) this.classes.add(name);
			else this.classes.delete(name);
		}
		setText(value: string): void {
			this.textContent = value;
		}
		empty(): void {
			this.children = [];
			this.textContent = "";
		}
		addEventListener(type: string, handler: (event?: unknown) => void): void {
			const handlers = this.listeners.get(type) ?? [];
			handlers.push(handler);
			this.listeners.set(type, handlers);
		}
		focus(): void {}
		select(): void {}
	}

	class FakeSetting {
		constructor(_container: unknown) {}

		addText(build: (text: unknown) => void): this {
			const inputEl = new FakeElement();
			const text = {
				inputEl,
				setPlaceholder(_value: string) { return text; },
				setValue(value: string) { inputEl.value = value; return text; },
				onChange(_callback: () => void) { return text; },
				getValue() { return inputEl.value; },
			};
			build(text);
			return this;
		}

		setClass(_cls: string): this {
			return this;
		}
	}

	class FakeModal {
		closed = false;
		contentEl = new FakeElement();
		titleEl = new FakeElement();
		modalEl = new FakeElement();

		constructor(_app: unknown) {}

		open(): void {
			this.onOpen();
		}
		close(): void {
			this.closed = true;
			this.onClose();
		}
		onOpen(): void {}
		onClose(): void {}
	}

	return {
		Modal: FakeModal,
		Notice: class {},
		Setting: FakeSetting,
		TextComponent: class {},
	};
});

function createNode(id: string, overrides: Partial<PageNode> = {}): PageNode {
	const title = overrides.title ?? id.replace(/\.md$/, "");
	return {
		id: id as PageId,
		kind: "leaf",
		title,
		key: `${title}.md`,
		depth: 1,
		parentId: null,
		childIds: [],
		filePath: id,
		folderPath: "",
		metadata: {},
		descendantCount: 0,
		attachmentCount: 0,
		modifiedAt: 0,
		createdAt: 0,
		...overrides,
	};
}

function setup() {
	const node = createNode("笔记.md", { title: "旧名" });
	const target = createNode("目标", { kind: "group", title: "目标", filePath: null, folderPath: "目标" });
	const operations = {
		createPage: vi.fn(),
		renamePage: vi.fn(),
		movePage: vi.fn(),
	};
	const plugin = {
		app: {},
		t: (key: string) => key,
		loadTemplate: vi.fn(async () => ""),
		service: {
			operations,
			isCurrentOperationSource: (source: unknown) => source === operations,
			getNode: (id: PageId | null) => id === node.id ? node : id === target.id ? target : undefined,
			getChildren: () => [],
			nodes: [node, target],
		},
	} as unknown as SubPagePlugin;
	return { plugin, operations, node, target };
}

async function submit(modal: unknown): Promise<void> {
	await (modal as { trySubmit(): Promise<void> }).trySubmit();
}

function isClosed(modal: unknown): boolean {
	return (modal as { closed: boolean }).closed;
}

function errorText(modal: unknown): string {
	return (modal as { errorEl: HTMLElement }).errorEl.textContent ?? "";
}

describe("输入弹窗提交结果", () => {
	beforeEach(() => {
		vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("新建页面同名竞争失败时保留弹窗与输入，成功后关闭", async () => {
		const { plugin, operations } = setup();
		const onCreated = vi.fn();
		const modal = new CreatePageModal({} as App, plugin, {
			parentId: null,
			defaultTitle: "未命名",
			onCreated,
		});
		modal.open();
		modal["input"].setValue("重名");

		const failure = { ok: false, reason: "name-conflict", message: "同级已有同名页面" } as const;
		operations.createPage.mockResolvedValueOnce(failure);
		await submit(modal);
		expect(isClosed(modal)).toBe(false);
		expect(errorText(modal)).toBe(failure.message);
		expect(modal["input"].inputEl.value).toBe("重名");
		expect(onCreated).not.toHaveBeenCalled();

		operations.createPage.mockResolvedValueOnce({ ok: true, value: "重名.md" });
		await submit(modal);
		expect(isClosed(modal)).toBe(true);
		expect(onCreated).toHaveBeenCalledWith("重名.md");
	});

	it("重命名同名竞争失败时保留弹窗与输入，成功后关闭", async () => {
		const { plugin, operations, node } = setup();
		const modal = new RenamePageModal({} as App, plugin, node);
		modal.open();
		expect(modal["input"].inputEl.value).toBe("旧名");
		modal["input"].setValue("新名");

		const failure = { ok: false, reason: "name-conflict", message: "同级已有同名页面" } as const;
		operations.renamePage.mockResolvedValueOnce(failure);
		await submit(modal);
		expect(isClosed(modal)).toBe(false);
		expect(errorText(modal)).toBe(failure.message);
		expect(modal["input"].inputEl.value).toBe("新名");
		expect(operations.renamePage).toHaveBeenCalledWith(node.id, "新名");

		operations.renamePage.mockResolvedValueOnce({ ok: true, value: "新名" });
		await submit(modal);
		expect(isClosed(modal)).toBe(true);
	});

	it("移动遇到 IO 失败时保留弹窗与输入，成功后关闭", async () => {
		const { plugin, operations, node, target } = setup();
		const modal = new MovePageModal({} as App, plugin, node);
		modal.open();
		modal["input"].setValue("目标");

		const failure = { ok: false, reason: "io-error", message: "移动失败：磁盘只读" } as const;
		operations.movePage.mockResolvedValueOnce(failure);
		await submit(modal);
		expect(isClosed(modal)).toBe(false);
		expect(errorText(modal)).toBe(failure.message);
		expect(modal["input"].inputEl.value).toBe("目标");
		expect(operations.movePage).toHaveBeenCalledWith(node.id, target.id);

		operations.movePage.mockResolvedValueOnce({ ok: true, value: node.id });
		await submit(modal);
		expect(isClosed(modal)).toBe(true);
	});
});

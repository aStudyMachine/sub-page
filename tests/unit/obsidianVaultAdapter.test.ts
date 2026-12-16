import { expect, it, vi } from "vitest";

vi.stubGlobal("window", globalThis);
import { type App, TFile, TFolder } from "obsidian";
import { ObsidianVaultAdapter } from "../../src/adapters/obsidianVaultAdapter";
import { PageService } from "../../src/core/pageService";
import { DEFAULT_SETTINGS } from "../../src/models/settings";
import { LEGACY_ORDER_FILE_NAME } from "../../src/repository/pageOrderStore";

it("将用户删除交给宿主并区分系统回收失败与旧版成功返回值", async () => {
	const file = Object.assign(new TFile(), { path: "note.md" });
	const trashFile = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(undefined);
	const adapter = new ObsidianVaultAdapter({
		vault: { getAbstractFileByPath: () => file },
		fileManager: { trashFile },
	} as unknown as App);

	await expect(adapter.trash(file.path)).rejects.toThrow(file.path);
	await expect(adapter.trash(file.path)).resolves.toBeUndefined();
	expect(trashFile.mock.calls).toEqual([[file], [file]]);
});

it("覆盖 AGENTS.md 中途失败时保留已校验的原文备份", async () => {
	const path = "AGENTS.md";
	const disk = new Map([[path, "原有规则"]]);
	const adapter = new ObsidianVaultAdapter({
		vault: { adapter: {
			read: async (name: string) => disk.get(name),
			write: async (name: string, content: string) => { disk.set(name, content); },
			remove: async (name: string) => { disk.delete(name); },
			process: async (name: string, edit: (value: string) => string) => {
				edit(disk.get(name)!);
				disk.set(name, "");
				throw new Error("写入中断");
			},
		} },
	} as unknown as App);
	await expect(adapter.writeVerifiedText(path, "新规则", "原有规则", true)).rejects.toThrow(/原文备份：AGENTS\.md\..+\.backup/);
	const backup = [...disk.keys()].find((name) => name.endsWith(".backup"));
	expect(backup).toBeDefined();
	expect(disk.get(backup!)).toBe("原有规则");
});

it("宿主先返回时，等到原笔记实际移出才结束重命名", async () => {
	const note = Object.assign(new TFile(), { path: "项目/项目.md" });
	const ref = {};
	const on = vi.fn<(event: string, handler: (file: TFile) => void) => object>(() => ref);
	const offref = vi.fn();
	const adapter = new ObsidianVaultAdapter({
		vault: { getAbstractFileByPath: () => note, on, offref },
		fileManager: { renameFile: async () => undefined },
	} as unknown as App);

	const done = vi.fn();
	const moving = adapter.renameFile(note.path, "项目.md").then(done);
	await Promise.resolve();
	const [event, renamed] = on.mock.calls[0]!;
	expect(event).toBe("rename");
	renamed(Object.assign(new TFile(), { path: "项目.md" }));
	expect(offref).not.toHaveBeenCalled();
	expect(done).not.toHaveBeenCalled();
	note.path = "项目.md";
	renamed(note);
	await moving;
	expect(offref).toHaveBeenCalledWith(ref);
	expect(done).toHaveBeenCalledTimes(1);
});

it("事件没来但笔记已移走时按实际结果判断，不报失败", async () => {
	const note = Object.assign(new TFile(), { path: "项目/项目.md" });
	const moved = Object.assign(new TFile(), { path: "项目.md" });
	const on = vi.fn(() => ({}));
	const offref = vi.fn();
	let finished = false;
	const adapter = new ObsidianVaultAdapter({
		vault: {
			// 宿主改完后旧路径查不到、新路径能查到，正如真实行为。
			getAbstractFileByPath: (path: string) =>
				path === "项目/项目.md" ? (finished ? null : note) : path === "项目.md" && finished ? moved : null,
			on,
			offref,
		},
		fileManager: {
			// 宿主把改名入队就返回：目标对象的路径还没改，事件也没派发。
			renameFile: async () => { finished = true; },
		},
	} as unknown as App);

	vi.useFakeTimers();
	try {
		const moving = adapter.renameFile(note.path, "项目.md");
		await vi.advanceTimersByTimeAsync(12_000);
		await expect(moving).resolves.toBeUndefined();
	} finally {
		vi.useRealTimers();
	}
});

it("事件没来且笔记确实没移走时报失败", async () => {
	const note = Object.assign(new TFile(), { path: "项目/项目.md" });
	const on = vi.fn(() => ({}));
	const offref = vi.fn();
	const adapter = new ObsidianVaultAdapter({
		vault: { getAbstractFileByPath: (path: string) => (path === "项目/项目.md" ? note : null), on, offref },
		fileManager: { renameFile: async () => undefined },
	} as unknown as App);

	vi.useFakeTimers();
	try {
		const moving = adapter.renameFile(note.path, "项目.md");
		const failed = expect(moving).rejects.toThrow("未能确认笔记已移至");
		await vi.advanceTimersByTimeAsync(12_000);
		await failed;
	} finally {
		vi.useRealTimers();
	}
});

it("重命名目录也由 FileManager 更新子页面的链接", async () => {
	const folder = Object.assign(new TFolder(), { path: "项目" });
	const renameFile = vi.fn(async (target: TFolder, path: string) => { target.path = path; });
	const adapter = new ObsidianVaultAdapter({
		vault: { getAbstractFileByPath: () => folder },
		fileManager: { renameFile },
	} as unknown as App);

	await adapter.renameFolder("项目", "新项目");
	expect(renameFile).toHaveBeenCalledWith(folder, "新项目");
});

it("清理空目录时检查磁盘隐藏文件，并使用库内回收站", async () => {
	const folder = new TFolder();
	const trash = vi.fn();
	const list = vi.fn()
		.mockResolvedValueOnce({ files: ["项目/.hidden"], folders: [] })
		.mockResolvedValueOnce({ files: [], folders: [] });
	const adapter = new ObsidianVaultAdapter({
		vault: { getAbstractFileByPath: () => folder, adapter: { list }, trash },
	} as unknown as App);

	expect(await adapter.trashEmptyFolder("项目")).toBe(false);
	expect(trash).not.toHaveBeenCalled();
	expect(await adapter.trashEmptyFolder("项目")).toBe(true);
	expect(trash).toHaveBeenCalledWith(folder, false);
});

it("从 Vault 索引之外读取、更新并重新载入手动顺序", async () => {
	const notes = ["a.md", "b.md", "c.md"].map((path) =>
		Object.assign(new TFile(), { path, name: path, stat: { mtime: 0, ctime: 0 } }),
	);
	const root = Object.assign(new TFolder(), { children: notes });
	const orderPath = ".custom/plugins/sub-page/order.json";
	const legacy = JSON.stringify({ "": ["b.md", "c.md", "a.md"] });
	const disk = new Map([[LEGACY_ORDER_FILE_NAME, legacy]]);
	const adapter = new ObsidianVaultAdapter({
		vault: {
			getAbstractFileByPath: (path: string) => (path === "/" ? root : null),
			create: async (path: string, contents: string) => {
				if (disk.has(path)) throw new Error("File already exists.");
				disk.set(path, contents);
			},
			adapter: {
				exists: async (path: string) => disk.has(path),
				read: async (path: string) => disk.get(path),
				write: async (path: string, contents: string) => {
					disk.set(path, contents);
				},
				rename: async (from: string, to: string) => {
					if (disk.has(to)) throw new Error("文件已存在");
					disk.set(to, disk.get(from)!);
					disk.delete(from);
				},
				remove: async (path: string) => { disk.delete(path); },
				// 宿主的比对写入：回调收到原文，返回值才会落盘。
				process: async (path: string, fn: (data: string) => string) => {
					const current = disk.get(path);
					if (current === undefined) throw new Error("文件不存在");
					const next = fn(current);
					disk.set(path, next);
					return next;
				},
			},
			on: vi.fn(),
			offref: vi.fn(),
		},
	} as unknown as App);
	const makeService = () => new PageService({
		adapter,
		orderPath,
		settings: () => DEFAULT_SETTINGS,
		onChange: vi.fn(),
	});
	const service = makeService();
	await service.start();
	try {
		expect(service.getRoots().map((node) => node.title)).toEqual(["b", "c", "a"]);
		expect(JSON.parse(disk.get(orderPath)!)).toEqual({ roots: { "": { "": ["b.md", "c.md", "a.md"] } } });
		await service.operations.reorderScope(null, ["c.md", "b.md", "a.md"]);
		expect(service.getRoots().map((node) => node.title)).toEqual(["c", "b", "a"]);
		expect(JSON.parse(disk.get(orderPath)!)).toEqual({ roots: { "": { "": ["c.md", "b.md", "a.md"] } } });
		expect(disk.get(LEGACY_ORDER_FILE_NAME)).toBe(legacy);
	} finally {
		service.dispose();
	}
	const reopened = makeService();
	await reopened.start();
	try {
		expect(reopened.getRoots().map((node) => node.title)).toEqual(["c", "b", "a"]);
	} finally {
		reopened.dispose();
	}
});

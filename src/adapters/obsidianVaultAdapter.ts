import { App, CapacitorAdapter, FileSystemAdapter, TAbstractFile, TFile, TFolder, normalizePath as obsidianNormalize } from "obsidian";
import {
	FileEntry,
	FolderEntry,
	FolderListing,
	VaultAdapter,
	VaultEvent,
} from "./vaultAdapter";
import { dirname, normalizePath } from "../utils/pathUtils";

/**
 * 真实宿主适配器：整个插件里唯一 import obsidian 文件系统 API 的地方。
 *
 * 路径在进出时都做一次规范化 —— 宿主给的路径不以 "/" 开头，而
 * getAbstractFileByPath 对大小写与斜杠很敏感，出错的代价是「文件明明在却找不到」。
 */
export class ObsidianVaultAdapter implements VaultAdapter {
	constructor(private readonly app: App) {}

	getAbsolutePath(path: string): string | null {
		const adapter = this.app.vault.adapter;
		if (adapter instanceof FileSystemAdapter || adapter instanceof CapacitorAdapter) {
			return adapter.getFullPath(normalizePath(path));
		}
		return null;
	}

	async listFolder(path: string): Promise<FolderListing | null> {
		const target = this.app.vault.getAbstractFileByPath(this.key(path));
		if (!target || !(target instanceof TFolder)) return null;
		const folders: FolderEntry[] = [];
		const files: FileEntry[] = [];
		for (const child of target.children) {
			if (child instanceof TFolder) {
				folders.push({ path: child.path, name: child.name });
			} else if (child instanceof TFile) {
				files.push({
					path: child.path,
					name: child.name,
					mtime: child.stat.mtime,
					ctime: child.stat.ctime,
				});
			}
		}
		return { folders, files };
	}

	private key(path: string): string {
		const normalized = normalizePath(path);
		return normalized === "" ? "/" : obsidianNormalize(normalized);
	}

	async listFolderContents(path: string): Promise<{ files: string[]; folders: string[] }> {
		return this.app.vault.adapter.list(normalizePath(path));
	}

	async trashEmptyFolder(path: string): Promise<boolean> {
		const folder = this.app.vault.getAbstractFileByPath(this.key(path));
		if (!(folder instanceof TFolder)) return false;
		const { files, folders } = await this.listFolderContents(path);
		if (files.length || folders.length) return false;
		// 检查后可能有同步文件写入，自动清理固定走库内回收站以便恢复。
		await this.app.vault.trash(folder, false);
		return true;
	}

	async exists(path: string): Promise<boolean> {
		const normalized = normalizePath(path);
		if (normalized === "") return true;
		return this.app.vault.getAbstractFileByPath(normalized) !== null;
	}

	async readText(path: string): Promise<string | null> {
		const normalized = normalizePath(path);
		const adapter = this.app.vault.adapter;
		// 插件配置目录和点号开头的旧顺序文件都在 Vault 文件索引之外。
		return (await adapter.exists(normalized)) ? adapter.read(normalized) : null;
	}

	async writeText(path: string, content: string): Promise<void> {
		await this.app.vault.adapter.write(normalizePath(path), content);
	}

	async writeVerifiedText(path: string, content: string, previous: string | null, keepRecoveryCopy = false): Promise<void> {
		const adapter = this.app.vault.adapter;
		const target = normalizePath(path);
		const staged = `${target}.write-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
		const backup = keepRecoveryCopy && previous !== null ? `${staged}.backup` : null;
		let writingExistingFile = false;
		let retainBackup = false;
		try {
			await adapter.write(staged, content);
			if (await adapter.read(staged) !== content) throw new Error(`文件写入校验失败：${target}`);
			if (previous === null) {
				if (await adapter.exists(target)) throw new Error(`文件已变更：${target}`);
				await adapter.rename(staged, target);
			} else {
				if (backup !== null) {
					await adapter.write(backup, previous);
					if (await adapter.read(backup) !== previous) throw new Error(`备份校验失败：${target}`);
				}
				await adapter.process(target, (current) => {
					if (current !== previous) throw new Error(`文件已变更：${target}`);
					writingExistingFile = true;
					return content;
				});
			}
			if (await adapter.read(target) !== content) throw new Error(`文件写入校验失败：${target}`);
		} catch (error) {
			// 宿主可能已经开始覆盖原文件，保留原文以备恢复。
			if (backup !== null && writingExistingFile) {
				retainBackup = true;
				throw new Error(`${String(error)}（原文备份：${backup}）`);
			}
			throw error;
		} finally {
			await adapter.remove(staged).catch(() => undefined);
			if (backup !== null && !retainBackup) await adapter.remove(backup).catch(() => undefined);
		}
	}

	async ensureConfigFolders(path: string): Promise<void> {
		const target = normalizePath(path);
		if (!target) return;
		const adapter = this.app.vault.adapter;
		const existing = await adapter.stat(target);
		if (existing?.type === "folder") return;
		if (existing) throw new Error(`同名文件占用了目录路径：${target}`);
		await this.ensureConfigFolders(dirname(target));
		try {
			await adapter.mkdir(target);
		} catch (error) {
			if ((await adapter.stat(target))?.type !== "folder") throw error;
		}
	}

	async createFolder(path: string): Promise<void> {
		const normalized = normalizePath(path);
		if (normalized === "" || (await this.exists(normalized))) return;
		await this.app.vault.createFolder(normalized);
	}

	async createFile(path: string, content: string): Promise<void> {
		const normalized = normalizePath(path);
		if (await this.exists(normalized)) throw new Error(`文件已存在：${normalized}`);
		const parent = normalized.includes("/") ? normalized.slice(0, normalized.lastIndexOf("/")) : "";
		if (parent) await this.createFolder(parent);
		await this.app.vault.create(normalized, content);
	}

	async createBinary(path: string, content: ArrayBuffer): Promise<void> {
		const target = normalizePath(path);
		if (await this.app.vault.adapter.exists(target)) throw new Error(`文件已存在：${target}`);
		await this.app.vault.createBinary(target, content);
	}

	async renameFolder(from: string, to: string): Promise<void> {
		const target = this.app.vault.getAbstractFileByPath(normalizePath(from));
		if (!(target instanceof TFolder)) throw new Error(`目录不存在：${from}`);
		// 目录下的笔记也可能被其他页面引用，交给宿主更新链接。
		await this.renameWithLinks(target, to);
	}

	async renameFile(from: string, to: string): Promise<void> {
		const target = this.app.vault.getAbstractFileByPath(normalizePath(from));
		if (!(target instanceof TFile)) throw new Error(`文件不存在：${from}`);
		await this.renameWithLinks(target, to);
	}

	private async renameWithLinks(target: TAbstractFile, to: string): Promise<void> {
		const vault = this.app.vault;
		const destination = normalizePath(to);
		await this.app.fileManager.renameFile(target, destination);
		if (target.path === destination) return;

		// 已有链接更新时，宿主可能只将重命名入队就返回。
		await new Promise<void>((resolve, reject) => {
			const ref = vault.on("rename", (file) => {
				if (file !== target || file.path !== destination) return;
				window.clearTimeout(timer);
				vault.offref(ref);
				resolve();
			});
			const timer = window.setTimeout(() => {
				vault.offref(ref);
				reject(new Error(`未能确认笔记已移至：${destination}`));
			}, 10_000);
		});
	}

	async trash(path: string): Promise<void> {
		const target = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!target) return;
		// 1.15.1 起系统回收失败返回 false，旧版类型仍声明 void。
		const result: unknown = await this.app.fileManager.trashFile(target);
		if (result === false) throw new Error(target.path);
	}

	async readFrontMatter(path: string): Promise<Record<string, unknown> | null> {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!(file instanceof TFile)) return null;
		const cache = this.app.metadataCache.getFileCache(file);
		return cache?.frontmatter ?? null;
	}

	async updateFrontMatter(path: string, mutate: (frontmatter: Record<string, unknown>) => void): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!(file instanceof TFile)) throw new Error(`文件不存在：${path}`);
		await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
			mutate(frontmatter as Record<string, unknown>);
		});
	}

	subscribe(handler: (event: VaultEvent) => void): () => void {
		const vault = this.app.vault;
		const refs = [
			vault.on("create", (file: TAbstractFile) => handler({ kind: "create", path: file.path })),
			vault.on("delete", (file: TAbstractFile) => handler({ kind: "delete", path: file.path })),
			vault.on("rename", (file: TAbstractFile, oldPath: string) =>
				handler({ kind: "rename", path: file.path, oldPath, oldName: oldPath.split("/").pop() }),
			),
			vault.on("modify", (file) => handler({
				kind: "modify",
				path: file.path,
				mtime: file instanceof TFile ? file.stat.mtime : undefined,
			})),
		];
		return () => {
			for (const ref of refs) vault.offref(ref);
		};
	}
}

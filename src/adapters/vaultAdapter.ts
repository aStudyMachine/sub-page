import { PageId } from "../models/pageId";

/**
 * 适配层接口：全项目与宿主文件系统的唯一接触点，也是唯一的测试接缝。
 * 上层的扫描器、索引、顺序存储、操作服务只依赖这个接口。
 *
 * 路径参数都是相对 vault 根的 "/" 分隔路径。
 */

export interface FolderEntry {
	path: string;
	name: string;
}

export interface FileEntry {
	path: string;
	name: string;
	/** 修改时间毫秒；假库与真实实现都必须提供。 */
	mtime: number;
	/** 创建时间毫秒。 */
	ctime: number;
}

export interface FolderListing {
	folders: FolderEntry[];
	files: FileEntry[];
}

export type VaultEventKind = "create" | "delete" | "rename" | "modify";

export interface VaultEvent {
	kind: VaultEventKind;
	/** 发生后的路径（rename 的是新路径）。 */
	path: string;
	/** rename 专用：旧路径。 */
	oldPath?: string;
	/** rename 专用：旧路径最后一段的名字。 */
	oldName?: string;
	/** modify 专用：此事件对应的文件修改时间。 */
	mtime?: number;
}

export interface VaultAdapter {
	/** 宿主可提供本机文件系统路径时返回绝对路径。 */
	getAbsolutePath?(path: string): string | null;
	/** 不存在或不是目录时返回 null，不抛异常。 */
	listFolder(path: string): Promise<FolderListing | null>;
	/** 磁盘上的直接内容，包含未进入宿主索引的文件。 */
	listFolderContents(path: string): Promise<{ files: string[]; folders: string[] }>;
	/** 重新核对目录为空，再移入库内回收站。 */
	trashEmptyFolder(path: string): Promise<boolean>;
	exists(path: string): Promise<boolean>;
	readText(path: string): Promise<string | null>;
	writeText(path: string, content: string): Promise<void>;
	writeVerifiedText(path: string, content: string, previous: string | null, keepRecoveryCopy?: boolean): Promise<void>;
	/** 使用宿主磁盘适配器逐层创建配置目录，包含索引之外的目录。 */
	ensureConfigFolders(path: string): Promise<void>;
	createFolder(path: string): Promise<void>;
	createFile(path: string, content: string): Promise<void>;
	createBinary(path: string, content: ArrayBuffer): Promise<void>;
	/** 重命名目录（不承担链接维护）。 */
	renameFolder(from: string, to: string): Promise<void>;
	/** 重命名文件，宿主负责更新指向它的链接。 */
	renameFile(from: string, to: string): Promise<void>;
	/** 按宿主的删除偏好删除用户选中的文件或目录。 */
	trash(path: string): Promise<void>;
	readFrontMatter(path: string): Promise<Record<string, unknown> | null>;
	updateFrontMatter(path: string, mutate: (frontmatter: Record<string, unknown>) => void): Promise<void>;
	subscribe(handler: (event: VaultEvent) => void): () => void;
}

export function pageIdOfPath(relativePath: string): PageId {
	return relativePath as PageId;
}

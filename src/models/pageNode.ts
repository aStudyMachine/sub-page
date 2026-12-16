import { PageId } from "./pageId";
import { PageMetadata } from "./pageMetadata";

export type NodeKind = "parent" | "leaf" | "group" | "attachment";

export interface PageNode {
	id: PageId;
	kind: NodeKind;
	/** 笔记去掉 .md，附件保留完整文件名，目录取最后一段。 */
	title: string;
	/**
	 * 这个节点在父作用域顺序文件里的键：叶子与附件是完整文件名，目录是目录名。
	 * 扫描时算出来就带着走 —— 顺序文件、排序、结构检查都要用它，
	 * 各处自己按路径重算一遍必然会长出第二套实现。
	 */
	key: string;
	depth: number;
	/** null 表示直接挂在页面根下。 */
	parentId: PageId | null;
	/** 已按顺序文件排好序的子节点。 */
	childIds: PageId[];
	/** 笔记或附件的路径；分组目录没有。 */
	filePath: string | null;
	/** 容纳子页面的目录；叶子页面为自己的父目录。 */
	folderPath: string;
	metadata: PageMetadata;
	/** 递归子页面数量，用于徽标与删除确认。 */
	descendantCount: number;
	/** 递归附件数量，用于删除确认。 */
	attachmentCount: number;
	/** 文件时间戳；分组目录为 0。正文块按 created / modified 排序时用。 */
	modifiedAt: number;
	createdAt: number;
}

export type ScanWarningKind =
	| "depth-limit"
	| "case-conflict"
	| "read-error"
	| "unpaired-folder";

export interface ScanWarning {
	kind: ScanWarningKind;
	path: string;
	message: string;
}

export interface PageTreeSnapshot {
	pageRoot: string;
	rootMissing: boolean;
	nodes: Map<PageId, PageNode>;
	roots: PageId[];
	warnings: ScanWarning[];
	folderCount: number;
	createdAt: number;
}

export function isPageNode(node: PageNode): boolean {
	return node.kind === "parent" || node.kind === "leaf";
}

export function isFolderNode(node: PageNode): boolean {
	return node.kind === "parent" || node.kind === "group";
}

import { joinPath, normalizePath } from "../utils/pathUtils";

/**
 * 页面标识。刻意做成不透明品牌类型：业务代码不该解析它的内部结构，
 * 路径 ⇄ 标识的换算只允许出现在本文件（ADR-0002）。
 *
 * 编码规则（当前实现，可替换）：
 *   - 目录型节点（父页面、分组目录）→ 相对页面根的目录路径，如 "项目A"
 *   - 文件型节点（叶子页面、附件）  → 相对页面根的完整文件路径，如 "Java/jvm/堆内存.md"
 * 两种形态天然不冲突：同名目录与同名文件可以并存，id 不同。
 *
 * "" 不是页面，而是「页面根的直属作用域」的标识（顺序文件的根键）。
 */
export type PageId = string & { readonly __brand: "PageId" };

export const ROOT_SCOPE = "" as PageId;

export function toPageId(vaultPath: string, pageRoot = ""): PageId {
	const path = normalizePath(vaultPath);
	const root = normalizePath(pageRoot);
	const underRoot = root !== "" && path.toLowerCase().startsWith(root.toLowerCase() + "/");
	return (underRoot ? path.slice(root.length + 1) : path) as PageId;
}

export function isRootScope(id: PageId | null | undefined): boolean {
	return !id || id === ROOT_SCOPE;
}

export function childIdOf(parent: PageId | null, name: string): PageId {
	return joinPath(parent ?? "", name) as PageId;
}

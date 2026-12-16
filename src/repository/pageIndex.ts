import { PageId, isRootScope } from "../models/pageId";
import { isPageNode, PageNode, PageTreeSnapshot } from "../models/pageNode";

/**
 * 内存索引：整树扫描替换快照，笔记保存仅替换对应节点。
 */
export class PageIndex {
	private snapshot: PageTreeSnapshot = {
		pageRoot: "",
		rootMissing: false,
		nodes: new Map(),
		roots: [],
		warnings: [],
		folderCount: 0,
		createdAt: 0,
	};
	/**
	 * 文件路径 → 节点 id。
	 *
	 * 找路径是高频操作（每个文件事件、每次正文块渲染、每行元数据刷新），
	 * 全表扫在万页规模上是每次 0.4 毫秒，落在事件回调里就是拖慢整个侧栏。
	 */
	private filePathIds = new Map<string, PageId>();
	/** 路径小写 → 节点 id。仅大小写不同的库里可以同时存在两份笔记。 */
	private lowerFilePathIds = new Map<string, PageId>();

	replace(snapshot: PageTreeSnapshot): void {
		this.snapshot = snapshot;
		this.rebuildPathIndex();
	}

	private rebuildPathIndex(): void {
		this.filePathIds.clear();
		this.lowerFilePathIds.clear();
		for (const node of this.snapshot.nodes.values()) {
			if (!node.filePath) continue;
			// 与旧的遍历实现保持一致：同一个路径取先出现的那一个。
			if (!this.filePathIds.has(node.filePath)) this.filePathIds.set(node.filePath, node.id);
			const lowered = node.filePath.toLowerCase();
			if (!this.lowerFilePathIds.has(lowered)) this.lowerFilePathIds.set(lowered, node.id);
		}
	}

	get current(): PageTreeSnapshot {
		return this.snapshot;
	}

	get pageRoot(): string {
		return this.snapshot.pageRoot;
	}

	get size(): number {
		return this.snapshot.nodes.size;
	}

	get warnings() {
		return this.snapshot.warnings;
	}

	getNode(id: PageId | null | undefined): PageNode | undefined {
		if (!id) return undefined;
		return this.snapshot.nodes.get(id);
	}

	getRoots(): PageNode[] {
		return this.snapshot.roots.map((id) => this.snapshot.nodes.get(id)).filter((node): node is PageNode => !!node);
	}

	getChildren(id: PageId | null): PageNode[] {
		const ids = isRootScope(id) ? this.snapshot.roots : this.snapshot.nodes.get(id as PageId)?.childIds ?? [];
		const children: PageNode[] = [];
		for (const childId of ids) {
			const node = this.snapshot.nodes.get(childId);
			if (node) children.push(node);
		}
		return children;
	}

	/** 从根到该节点的祖先链（不含自身）。 */
	getAncestors(id: PageId): PageNode[] {
		const chain: PageNode[] = [];
		let current = this.snapshot.nodes.get(id);
		while (current?.parentId) {
			const parent = this.snapshot.nodes.get(current.parentId);
			if (!parent) break;
			chain.unshift(parent);
			current = parent;
		}
		return chain;
	}

	/** 找到能容纳页面笔记的节点：文件路径 → 节点（分组目录没有文件，返回 undefined）。 */
	findByFilePath(filePath: string): PageNode | undefined {
		const exact = this.filePathIds.get(filePath);
		if (exact !== undefined) return this.snapshot.nodes.get(exact);
		// 区分大小写的库可以同时存在仅大小写不同的笔记。
		const insensitive = this.lowerFilePathIds.get(filePath.toLowerCase());
		return insensitive !== undefined ? this.snapshot.nodes.get(insensitive) : undefined;
	}

	updateModifiedAt(node: PageNode, modifiedAt: number): void {
		if (node.modifiedAt === modifiedAt) return;
		this.snapshot.nodes.set(node.id, { ...node, modifiedAt });
	}

/**
	 * 找到「这个目录本身」代表的节点（父页面或分组目录）。
	 * 不能只比 folderPath —— 目录里的每个文件都把 folderPath 指向同一个目录，
	 * 那样会随机返回目录里的某个叶子页面。目录自身的 id 就是它的相对路径。
	 */
	findByFolderPath(folderPath: string): PageNode | undefined {
		return this.snapshot.nodes.get(folderPath as PageId);
	}

	search(fragment: string): PageNode[] {
		const needle = fragment.trim().toLowerCase();
		if (needle === "") return [];
		const hits: PageNode[] = [];
		for (const node of this.snapshot.nodes.values()) {
			if (node.kind === "group") continue;
			if (node.title.toLowerCase().includes(needle)) hits.push(node);
		}
		return hits;
	}

	stats(): { pages: number; groups: number; roots: number; warnings: number } {
		let groups = 0;
		let pages = 0;
		for (const node of this.snapshot.nodes.values()) {
			if (node.kind === "group") groups += 1;
			if (isPageNode(node)) pages += 1;
		}
		return {
			pages,
			groups,
			roots: this.snapshot.roots.length,
			warnings: this.snapshot.warnings.length,
		};
	}
}

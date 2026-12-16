import { describe, expect, it } from "vitest";
import { PageIndex } from "../../src/repository/pageIndex";
import { PageId } from "../../src/models/pageId";
import { PageNode, PageTreeSnapshot } from "../../src/models/pageNode";

function node(id: string, filePath: string | null, extra: Partial<PageNode> = {}): PageNode {
	return {
		id: id as PageId,
		kind: filePath ? "leaf" : "group",
		title: id,
		key: filePath ?? id,
		depth: 0,
		parentId: null,
		childIds: [],
		filePath,
		folderPath: "",
		metadata: {},
		descendantCount: 0,
		attachmentCount: 0,
		modifiedAt: 0,
		createdAt: 0,
		...extra,
	};
}

function snapshot(nodes: PageNode[], roots: string[] = []): PageTreeSnapshot {
	const map = new Map<PageId, PageNode>();
	for (const item of nodes) map.set(item.id, item);
	return {
		pageRoot: "",
		rootMissing: false,
		nodes: map,
		roots: roots.map((id) => id as PageId),
		warnings: [],
		folderCount: 0,
		createdAt: 0,
	};
}

describe("页面索引", () => {
	it("按文件路径找到节点，大小写不同也能兜底", () => {
		const index = new PageIndex();
		index.replace(snapshot([
			node("Java/jvm/堆内存.md", "Java/jvm/堆内存.md"),
			node("Java", null),
		]));
		expect(index.findByFilePath("Java/jvm/堆内存.md")?.id).toBe("Java/jvm/堆内存.md");
		expect(index.findByFilePath("java/JVM/堆内存.md")?.id).toBe("Java/jvm/堆内存.md");
		expect(index.findByFilePath("不存在.md")).toBeUndefined();
	});

	it("精确匹配优先于大小写兜底", () => {
		const index = new PageIndex();
		index.replace(snapshot([node("A.md", "A.md"), node("a.md", "a.md")]));
		expect(index.findByFilePath("A.md")?.id).toBe("A.md");
		expect(index.findByFilePath("a.md")?.id).toBe("a.md");
	});

	it("替换快照后路径索引跟着更新", () => {
		const index = new PageIndex();
		index.replace(snapshot([node("a.md", "a.md")]));
		expect(index.findByFilePath("a.md")).toBeDefined();
		index.replace(snapshot([node("b.md", "b.md")]));
		expect(index.findByFilePath("a.md")).toBeUndefined();
		expect(index.findByFilePath("b.md")).toBeDefined();
	});

	it("更新修改时间后仍能按路径找到", () => {
		const index = new PageIndex();
		index.replace(snapshot([node("a.md", "a.md")]));
		const found = index.findByFilePath("a.md")!;
		index.updateModifiedAt(found, 42);
		expect(index.findByFilePath("a.md")?.modifiedAt).toBe(42);
	});

	it("根作用域的孩子按根列表返回", () => {
		const index = new PageIndex();
		index.replace(snapshot([node("a.md", "a.md"), node("b.md", "b.md")], ["a.md", "b.md"]));
		expect(index.getChildren(null).map((item) => item.id)).toEqual(["a.md", "b.md"]);
	});
});

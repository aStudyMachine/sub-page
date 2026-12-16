import { VaultAdapter } from "../adapters/vaultAdapter";
import { OrderMap } from "../models/pageOrder";
import { equalsPath, joinPath, normalizePath } from "../utils/pathUtils";

export const ORDER_FILE_NAME = "order.json";
export const LEGACY_ORDER_FILE_NAME = ".subpage-order.json";

type OrdersByRoot = Record<string, OrderMap>;

export interface OrderLoadResult {
	order: OrderMap;
	/** 文件存在但读不懂时给出原因，调用侧据此提示用户（不阻断使用）。 */
	problem: string | null;
}

/**
 * 顺序文件读写。
 *
 * 损坏时绝不能因此拒绝显示树：退回名称排序 + 一句可点击的提示，是唯一可接受的行为。
 * 插件顺序文件无法解析时保留原文件，以免覆盖其他页面根的数据。
 */
export class PageOrderStore {
	private order: OrderMap = {};
	private loaded = false;
	private loadProblem: string | null = null;
	/** 自写抑制：自己写文件触发的 modify 事件不该被当成外部变更再读一遍。 */
	private writing = false;
	private pending = Promise.resolve();
	private pageRoot: string;

	constructor(
		private readonly adapter: VaultAdapter,
		pageRoot: string,
		readonly path: string,
	) {
		this.pageRoot = normalizePath(pageRoot);
	}

	get current(): OrderMap {
		return this.order;
	}

	get problem(): string | null {
		return this.loadProblem;
	}

	get isWriting(): boolean {
		return this.writing;
	}

	setPageRoot(pageRoot: string): void {
		this.pageRoot = normalizePath(pageRoot);
		this.loaded = false;
		this.order = {};
		this.loadProblem = null;
	}

	async load(): Promise<OrderLoadResult> {
		const root = this.pageRoot;
		return this.enqueue(() => this.loadRoot(root));
	}

	private async loadRoot(root: string): Promise<OrderLoadResult> {
		const legacyPath = joinPath(root, LEGACY_ORDER_FILE_NAME);
		let order: OrderMap = {};
		let problem: string | null = null;
		/** 读盘失败（多半是同步盘临时占用）与「文件内容坏了」要分开处理。 */
		let readFailed = false;
		let raw: string | null = null;
		try {
			raw = await this.adapter.readText(this.path);
		} catch (error) {
			readFailed = true;
			problem = `无法读取顺序文件：${String(error)}`;
		}
		if (!readFailed) {
			try {
				const roots = parsePluginOrder(raw);
				if (roots[root] !== undefined) {
					order = roots[root];
				} else {
					const legacy = await this.adapter.readText(legacyPath);
					if (legacy !== null) {
						({ order, problem } = parseOrderFile(legacy));
						// 迁移写失败时保留刚读到的旧排序，等下次加载再试。
						if (!problem) order = await this.saveRoot(root, order, raw, true);
					}
				}
			} catch (error) {
				problem = `无法读取或迁移顺序文件：${String(error)}`;
			}
		}
		if (this.pageRoot === root) {
			if (readFailed) {
				// 读失败时保留上一次读到的顺序：置空会让下一次写入把同根下其它作用域的排序抹掉。
				this.loadProblem = problem;
				this.loaded = false;
				return { order: this.order, problem };
			}
			this.order = order;
			this.loadProblem = problem;
			this.loaded = true;
		}
		return { order, problem };
	}

	async ensureLoaded(): Promise<OrderMap> {
		if (!this.loaded) await this.load();
		return this.order;
	}

	/**
	 * 内容真的变了才重读。返回是否发生了变更。
	 *
	 * 用来接两件事：同步盘把别处的顺序文件覆盖过来（必须跟随），
	 * 以及宿主延迟送达的自写 modify（内容一样，重读只是白跑一次整树重扫）。
	 * 只比内容不比时间戳 —— 同一毫秒写两次时时间戳分不出来。
	 */
	async reloadIfChanged(): Promise<boolean> {
		const before = JSON.stringify(this.order);
		const problem = this.loadProblem;
		await this.load();
		return JSON.stringify(this.order) !== before || this.loadProblem !== problem;
	}

	matchesPath(path: string): boolean {
		return equalsPath(path, this.path);
	}

	getKeys(scope: string): string[] {
		return Object.prototype.hasOwnProperty.call(this.order, scope) ? this.order[scope] : [];
	}

	async setKeys(scope: string, keys: string[]): Promise<void> {
		const next = [...keys];
		return this.mutate((order) => this.replaceKeys(order, scope, next));
	}

	private replaceKeys(order: OrderMap, scope: string, keys: string[]): void {
		if (keys.length === 0) delete order[scope];
		else order[scope] = keys;
	}

	/** 改名时保留原来的手动排序位置。 */
	async renameKey(scope: string, oldKey: string, newKey: string, subtree?: { from: string; to: string }): Promise<void> {
		return this.mutate((order) => {
			const keys = order[scope];
			if (keys?.includes(oldKey)) order[scope] = keys.map((key) => key === oldKey ? newKey : key);
			if (subtree) this.remapScopes(order, subtree.from, subtree.to);
		});
	}

	/** 从源作用域摘掉，插到目标作用域末尾。 */
	async moveKey(fromScope: string, toScope: string, key: string, newKey = key, options: {
		subtree?: { from: string; to: string };
		destinationKeys?: string[];
		paired?: { scope: string; oldKey: string; newKey: string };
	} = {}): Promise<void> {
		if (fromScope === toScope && !options.destinationKeys) return this.renameKey(fromScope, key, newKey, options.subtree);
		return this.mutate((order) => {
			this.replaceKeys(order, fromScope, (order[fromScope] ?? []).filter((item) => item !== key));
			order[toScope] = options.destinationKeys ?? [...(order[toScope] ?? []).filter((item) => item !== newKey), newKey];
			const { paired, subtree } = options;
			if (paired && order[paired.scope]?.includes(paired.oldKey)) {
				order[paired.scope] = order[paired.scope].map((item) => item === paired.oldKey ? paired.newKey : item);
			}
			if (subtree) this.remapScopes(order, subtree.from, subtree.to);
		});
	}

	async removeFromScope(scope: string, key: string): Promise<void> {
		return this.removeEntries([{ scope, key }]);
	}

	async removeEntries(entries: readonly { scope: string; key: string }[], subtree?: string): Promise<void> {
		return this.mutate((order) => {
			for (const { scope, key } of entries) {
				if (order[scope]?.includes(key)) this.replaceKeys(order, scope, order[scope].filter((item) => item !== key));
			}
			if (subtree !== undefined) this.deleteScopeTree(order, subtree);
		});
	}

	async removeKey(key: string): Promise<void> {
		return this.mutate((order) => {
			for (const scope of Object.keys(order)) {
				if (order[scope].includes(key)) this.replaceKeys(order, scope, order[scope].filter((item) => item !== key));
			}
			delete order[key];
		});
	}

	/** 父页面改名或移动时，将整棵子树的作用域搬到新路径。 */
	async remapScopeTree(from: string, to: string): Promise<void> {
		return this.mutate((order) => this.remapScopes(order, from, to));
	}

	private remapScopes(order: OrderMap, from: string, to: string): void {
		if (from === to) return;
		for (const key of Object.keys(order)) {
			if (key !== from && !key.startsWith(from + "/")) continue;
			const next = to + key.slice(from.length);
			const keys = order[key];
			delete order[key];
			const existing = order[next] ?? [];
			order[next] = [...existing, ...keys.filter((item) => !existing.includes(item))];
		}
	}

	async removeScopeTree(scope: string): Promise<void> {
		return this.mutate((order) => this.deleteScopeTree(order, scope));
	}

	async collapseScope(root: string, scope: string, parentScope: string, folderKey: string, noteKey: string): Promise<void> {
		return this.mutate((order) => {
			const siblings = order[parentScope];
			if (siblings?.includes(folderKey)) {
				order[parentScope] = siblings.filter((key) => key !== noteKey).map((key) => key === folderKey ? noteKey : key);
			}
			this.deleteScopeTree(order, scope);
		}, normalizePath(root));
	}

	private deleteScopeTree(order: OrderMap, scope: string): void {
		for (const key of Object.keys(order)) {
			if (key === scope || key.startsWith(scope + "/")) delete order[key];
		}
	}

	async reorder(scope: string, keys: string[]): Promise<void> {
		await this.setKeys(scope, keys);
	}

	/**
	 * 所有写操作的唯一入口。
	 *
	 * 以磁盘内容为基而不是内存副本：内存里可能是上一次读取失败后的空表，
	 * 拿它当基会把同一个页面根下其它作用域的手动排序一起抹掉。
	 */
	private mutate(update: (order: OrderMap) => void, root = this.pageRoot): Promise<void> {
		return this.enqueue(async () => {
			for (let attempt = 0; attempt < 2; attempt += 1) {
				const { raw, order: current } = await this.readRootFromDisk(root);
				const draft: OrderMap = Object.assign(Object.create(null) as OrderMap, current);
				update(draft);
				if (JSON.stringify(draft) === JSON.stringify(current)) return;
				try {
					await this.saveRoot(root, draft, raw);
				} catch (error) {
					// 写入期间文件被改（多半是同步盘）：重读一次再合并，别覆盖别的设备写的顺序。
					if (attempt === 0) continue;
					throw error;
				}
				if (this.pageRoot === root) {
					this.order = draft;
					this.loadProblem = null;
				}
				return;
			}
		});
	}

	/**
	 * 读磁盘上某个页面根的顺序。读不出来就抛错：
	 * 宁可这一次排序写不进去，也不能拿空表覆盖磁盘上已有的顺序。
	 * 原文一起返回，写入时用它做比对，避免覆盖别的设备刚写的内容。
	 */
	private async readRootFromDisk(root: string): Promise<{ raw: string | null; order: OrderMap }> {
		let raw: string | null;
		try {
			raw = await this.adapter.readText(this.path);
		} catch (error) {
			throw new Error(`无法读取顺序文件，已跳过写入以免覆盖现有排序：${String(error)}`);
		}
		if (raw === null) return { raw: null, order: {} };
		const roots = parsePluginOrder(raw);
		const found = roots[root];
		return { raw, order: found ? Object.assign(Object.create(null) as OrderMap, found) : {} };
	}

	private enqueue<T>(work: () => Promise<T>): Promise<T> {
		const result = this.pending.then(work);
		this.pending = result.then(() => undefined, () => undefined);
		return result;
	}

	/**
	 * 写回磁盘。走校验写入（暂存 + 读回校验 + 比对原文）：
	 * 直接截断重写中途失败会留下半个 JSON，那个文件里所有页面根的顺序一起丢。
	 */
	private async saveRoot(root: string, order: OrderMap, raw: string | null, migrating = false): Promise<OrderMap> {
		const roots = parsePluginOrder(raw);
		// 同步文件可能在迁移读取旧文件期间到达，已有根的顺序优先。
		if (migrating && roots[root] !== undefined) return roots[root];
		roots[root] = order;
		const content = JSON.stringify({ roots }, null, 2) + "\n";
		this.writing = true;
		try {
			await this.adapter.writeVerifiedText(this.path, content, raw);
		} finally {
			this.writing = false;
		}
		return order;
	}
}

function parsePluginOrder(raw: string | null): OrdersByRoot {
	const roots = Object.create(null) as OrdersByRoot;
	if (raw === null) return roots;
	const parsed: unknown = JSON.parse(raw);
	if (!parsed || typeof parsed !== "object" || !("roots" in parsed) ||
		!parsed.roots || typeof parsed.roots !== "object" || Array.isArray(parsed.roots)) {
		throw new Error("插件顺序文件的结构不对");
	}
	for (const [root, value] of Object.entries(parsed.roots)) {
		if (!value || typeof value !== "object" || Array.isArray(value)) {
			throw new Error("插件顺序文件的结构不对");
		}
		const order = Object.create(null) as OrderMap;
		for (const [scope, keys] of Object.entries(value as Record<string, unknown>)) {
			if (!Array.isArray(keys) || !keys.every(isOrderKey)) {
				throw new Error("插件顺序文件的结构不对");
			}
			order[scope] = keys;
		}
		roots[root] = order;
	}
	return roots;
}

function isOrderKey(key: unknown): key is string {
	return typeof key === "string" && key.length > 0;
}

export function parseOrderFile(raw: string): { order: OrderMap; problem: string | null } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { order: {}, problem: "顺序文件不是合法 JSON，已退回按名称排序" };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return { order: {}, problem: "顺序文件的结构不对，已退回按名称排序" };
	}
	const order = Object.create(null) as OrderMap;
	for (const [scope, value] of Object.entries(parsed as Record<string, unknown>)) {
		if (!Array.isArray(value)) continue;
		const keys = value.filter(isOrderKey);
		if (keys.length > 0) order[scope] = keys;
	}
	return { order, problem: null };
}

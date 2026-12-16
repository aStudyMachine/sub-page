import { VaultAdapter } from "../adapters/vaultAdapter";
import { childIdOf, PageId, toPageId } from "../models/pageId";
import { isFolderNode, isPageNode, PageNode } from "../models/pageNode";
import { PageOrderStore } from "../repository/pageOrderStore";
import { DEFAULT_MAX_DEPTH, isExcludedFolder } from "../repository/pageScanner";
import { nameProblemKey, translate } from "../i18n";
import { checkName, isImportableFileName, NameProblem, numberedFileName } from "../utils/nameValidator";
import { basename, dirname, fileExtension, isMarkdownFile, joinPath, normalizePath, stripExtension } from "../utils/pathUtils";
import { AgentSkillInstaller } from "./agentSkillInstaller";

export type OpFailureReason = "invalid-name" | "name-conflict" | "not-found" | "not-allowed" | "io-error" | "page-root-changed";

export type OpResult<T = void> = { ok: true; value: T; warning?: string } | { ok: false; reason: OpFailureReason; message: string };

const ok = <T>(value: T): OpResult<T> => ({ ok: true, value });
const fail = (reason: OpFailureReason, message: string): OpResult<never> => ({ ok: false, reason, message });

export interface DeleteOptions {
	/** 连同子页面一起删除。false 时只删父页面自己的笔记，目录与子页面留下并降级为分组目录。 */
	withChildren: boolean;
}

export interface CreateOptions {
	template?: string;
	defaultTitle?: string;
}

export interface ImportFile {
	readonly name: string;
	arrayBuffer(): Promise<ArrayBuffer>;
}

export interface ImportResult {
	parentId: PageId | null;
	imported: number;
	failures: string[];
}

interface DeleteResult {
	deletedPages: number;
	deletedAttachments: number;
}

export interface OperationDeps {
	adapter: VaultAdapter;
	order: PageOrderStore;
	getNode(id: PageId): PageNode | undefined;
	/** 某个作用域当前显示顺序（已应用顺序文件）。 */
	getChildren(scope: PageId | null): PageNode[];
	getPageRoot(): string;
	getExcludedFolders?(): string[];
	collapseEmptyParents?(): boolean;
	refresh(): Promise<void>;
	/**
	 * 整棵子树的 id 变了（改名 / 移动）。展开状态是按 id 存进设置里的，
	 * 不搬的话用户排好的展开层级会在下一次 pruneExpanded 里被当成脏数据丢掉。
	 */
	renameIds?(from: string, to: string): Promise<void>;
	run?<T>(action: () => Promise<OpResult<T>>): Promise<OpResult<T>>;
	t?: (key: string, vars?: Record<string, string>) => string;
}

/**
 * 所有写操作的唯一入口。每个动作都是「校验 → 执行 → 刷新 → 补偿」：
 * 校验全部在动文件之前完成，中途失败则把已经改了的部分恢复回去。
 * 返回结果类型而不是抛异常 —— 界面需要一句能读懂的原因，而不是一个 Error 对象。
 */
export class PageOperationService {
	readonly agentSkill: AgentSkillInstaller;
	private readonly adapter: VaultAdapter;
	private readonly order: PageOrderStore;
	private readonly changingPairs = new Set<PageId>();

	constructor(private readonly deps: OperationDeps) {
		this.agentSkill = new AgentSkillInstaller(deps.adapter);
		this.adapter = deps.adapter;
		this.order = deps.order;
	}

	private run<T>(action: () => Promise<OpResult<T>>): Promise<OpResult<T>> {
		return this.deps.run ? this.deps.run(action) : action();
	}

	/**
	 * 取一条文案。没有装上翻译器时退到中文表 ——
	 * 中文只有 i18n.ts 里那一份，不在调用点再抄一遍。
	 */
	private text(key: string, vars: Record<string, string> = {}): string {
		return translate(this.deps.t, key, vars);
	}

	/** 名称不合法的提示。core 与弹窗共用一份键名映射。 */
	private nameProblem(problem: NameProblem | undefined, detail?: string): string {
		return this.text(nameProblemKey(problem), { detail: detail ?? "" });
	}

	private async afterFileChange<T>(value: T, save: () => Promise<void>): Promise<OpResult<T>> {
		let warning: string | undefined;
		try {
			await save();
		} catch (error) {
			warning = this.text("notice.pageAuxiliarySave", { detail: messageOf(error) });
		}
		await this.deps.refresh();
		return warning ? { ok: true, value, warning } : ok(value);
	}

	private abs(relative: string): string {
		return joinPath(this.deps.getPageRoot(), relative);
	}

	/**
	 * 同级重名检查。
	 *
	 * 不用 exists 逐条试，而是把父目录列出来比名字：改名时自己就是「已经存在的那个」，
	 * 只有看见列表才分得清命中的是它自己还是同名邻居。在 Windows 上 exists("Abc.md") 对
	 * 磁盘上的 abc.md 也返回真，靠路径精确比较绕不过去，只改大小写的改名会被误判成重名。
	 */
	private async checkConflict(
		folderPath: string,
		title: string,
		ignore: readonly string[] = [],
	): Promise<boolean> {
		const listing = await this.adapter.listFolder(folderPath);
		// 父目录还不存在（往空父页面里搬东西）时不可能有冲突。
		if (!listing) return false;
		const wanted = title.toLowerCase();
		const self = new Set(ignore.map((path) => normalizePath(path)));
		for (const entry of listing.folders) {
			if (entry.name.toLowerCase() !== wanted) continue;
			if (!self.has(normalizePath(entry.path))) return true;
		}
		for (const entry of listing.files) {
			if (!isMarkdownFile(entry.name)) continue;
			if (stripExtension(entry.name).toLowerCase() !== wanted) continue;
			if (!self.has(normalizePath(entry.path))) return true;
		}
		return false;
	}

	/** 改名时要把自己的旧路径从冲突检查里排掉：叶子是文件，父页面是目录加同名文件。 */
	private selfPaths(node: PageNode): string[] {
		if (!isFolderNode(node)) return node.filePath ? [node.filePath] : [];
		return node.filePath ? [node.folderPath, node.filePath] : [node.folderPath];
	}

	// ---------------------------------------------------------------- 新建

	createPage(parentId: PageId | null, rawTitle: string, options: CreateOptions = {}): Promise<OpResult<PageId>> {
		return this.run(() => this.createPageInRoot(parentId, rawTitle, options));
	}

	private async createPageInRoot(parentId: PageId | null, rawTitle: string, options: CreateOptions): Promise<OpResult<PageId>> {
		const enteredTitle = rawTitle.trim();
		const baseTitle = enteredTitle || options.defaultTitle || "";
		const check = checkName(baseTitle);
		if (!check.ok) return fail("invalid-name", this.nameProblem(check.problem, check.detail));

		const parent = parentId ? this.deps.getNode(parentId) : undefined;
		if (parentId && !parent) return fail("not-found", this.text("error.parentNotIndexed"));
		if (parent?.kind === "attachment") return this.attachmentTarget();

		const parentFolder = parent?.folderPath ?? this.deps.getPageRoot();
		let title = baseTitle;
		if (!enteredTitle) {
			for (let suffix = 2; await this.childNameTaken(parent, parentFolder, title); suffix++) {
				title = `${baseTitle} ${suffix}`;
			}
			const generatedCheck = checkName(title);
			if (!generatedCheck.ok) return fail("invalid-name", this.nameProblem(generatedCheck.problem, generatedCheck.detail));
		}

		if (parent?.kind === "leaf") {
			if (parent.title.toLowerCase() === title.toLowerCase()) {
				return fail("name-conflict", this.text("error.pairedNameConflict", { title: parent.title }));
			}
			return this.pairLeaf(parent, (folder) => this.writePage(folder, title, options));
		}

		if (await this.checkConflict(parentFolder, title)) {
			return fail("name-conflict", this.text("error.siblingNameConflict", { title }));
		}

		let id: PageId;
		try {
			id = await this.writePage(parentFolder, title, options);
		} catch (error) {
			return fail("io-error", this.text("error.createFailed", { detail: messageOf(error) }));
		}
		await this.deps.refresh();
		return ok(id);
	}

	private async childNameTaken(parent: PageNode | undefined, folder: string, title: string): Promise<boolean> {
		// 叶子即将配对，原笔记会是新目录里的第一篇。
		if (parent?.kind === "leaf") return parent.title.toLowerCase() === title.toLowerCase();
		return this.checkConflict(folder, title);
	}

	private async writePage(parentFolder: string, title: string, options: CreateOptions): Promise<PageId> {
		const filePath = joinPath(parentFolder, title + ".md");
		await this.adapter.createFile(filePath, renderTemplate(options.template, title));
		return toPageId(filePath, this.deps.getPageRoot());
	}

	// ---------------------------------------------------------------- 外部文件导入

	importFiles(parentId: PageId | null, files: readonly ImportFile[]): Promise<OpResult<ImportResult>> {
		return this.run(async () => {
			const parent = parentId ? this.deps.getNode(parentId) : undefined;
			if (parentId && !parent) return fail("not-found", this.text("error.targetNotIndexed"));
			if (parent?.kind === "attachment") return this.attachmentTarget();
			if (parent?.kind === "leaf") {
				return this.runWithPairedLeaf(parent, (folder, pairedId) => this.copyFiles(folder, pairedId, files));
			}
			try {
				const result = await this.copyFiles(parent?.folderPath ?? this.deps.getPageRoot(), parentId, files);
				await this.deps.refresh();
				return ok(result);
			} catch (error) {
				return fail("io-error", this.text("error.importFailed", { detail: messageOf(error) }));
			}
		});
	}

	private async copyFiles(folder: string, parentId: PageId | null, files: readonly ImportFile[]): Promise<ImportResult> {
		const { files: existingFiles, folders } = await this.adapter.listFolderContents(folder);
		const names = new Set([...existingFiles, ...folders].map((path) => basename(path).toLowerCase()));
		// 非根目录里同名的 Markdown 会变成配对笔记，导入时为它保留独立子节点。
		const pairedStem = parentId === null ? null : basename(folder).toLowerCase();
		const result: ImportResult = { parentId, imported: 0, failures: [] };
		for (const file of files) {
			try {
				if (!isImportableFileName(file.name)) {
					throw new Error(this.text("error.importName"));
				}
				const extension = fileExtension(file.name);
				const stem = file.name.slice(0, file.name.length - extension.length);
				let name = file.name;
				for (let number = 2; ; number++) {
					const key = name.toLowerCase();
					const wouldPair = isMarkdownFile(name) && stripExtension(key) === pairedStem;
					if (!names.has(key) && !wouldPair) break;
					name = numberedFileName(stem, extension, number);
					if (!isImportableFileName(name)) throw new Error(this.text("error.importName"));
				}
				await this.adapter.createBinary(joinPath(folder, name), await file.arrayBuffer());
				names.add(name.toLowerCase());
				result.imported++;
			} catch (error) {
				result.failures.push(`${file.name}: ${messageOf(error)}`);
			}
		}
		if (result.imported === 0) {
			const detail = result.failures.join("\n");
			throw new Error(this.text("notice.importFailed", { detail }));
		}
		return result;
	}

	private attachmentTarget(): OpResult<never> {
		return fail("not-allowed", this.text("error.attachmentTarget"));
	}

	private async fileNameTaken(folder: string, name: string, ignorePath?: string): Promise<boolean> {
		const { files, folders } = await this.adapter.listFolderContents(folder);
		return [...files, ...folders].some((path) =>
			path !== ignorePath && basename(path).toLowerCase() === name.toLowerCase());
	}

	// ---------------------------------------------------------------- 改名

	renamePage(id: PageId, rawTitle: string): Promise<OpResult<PageId>> {
		return this.run(() => this.renamePageInRoot(id, rawTitle));
	}

	private async renamePageInRoot(id: PageId, rawTitle: string): Promise<OpResult<PageId>> {
		const node = this.deps.getNode(id);
		if (!node) return fail("not-found", this.text("error.pageNotIndexed"));
		const title = rawTitle.trim();
		if (title === node.title) return ok(id);
		if (node.kind === "attachment") {
			if (!isImportableFileName(title) || fileExtension(title) !== fileExtension(node.title)) {
				return fail("invalid-name", this.text("error.attachmentName"));
			}
		} else {
			const check = checkName(title);
			if (!check.ok) return fail("invalid-name", this.nameProblem(check.problem, check.detail));
		}
		if (isFolderNode(node) && this.isExcluded(title)) {
			return fail("not-allowed", this.text("error.excludedFolderName", { detail: title }));
		}

		const parentFolder = node.parentId ? this.abs(node.parentId) : this.deps.getPageRoot();
		const conflict = node.kind === "attachment"
			? await this.fileNameTaken(parentFolder, title, node.filePath!)
			: await this.checkConflict(parentFolder, title, this.selfPaths(node));
		if (conflict) {
			return fail("name-conflict", this.text("error.siblingNameConflict", { title }));
		}

		if (!isFolderNode(node)) {
			const from = node.filePath!;
			const to = joinPath(parentFolder, node.kind === "leaf" ? title + ".md" : title);
			try {
				await this.adapter.renameFile(from, to);
			} catch (error) {
				return fail("io-error", this.text("error.renameFailed", { detail: messageOf(error) }));
			}
			return this.afterFileChange(toPageId(to, this.deps.getPageRoot()),
				() => this.order.renameKey(scopeOfNode(node), basename(from), basename(to)));
		}

		if (node.kind === "group") {
			const from = node.folderPath;
			const to = joinPath(dirname(from), title);
			try {
				await this.adapter.renameFolder(from, to);
			} catch (error) {
				return fail("io-error", this.text("error.renameFailed", { detail: messageOf(error) }));
			}
			return this.finishFolderRename(node, to, title);
	}

		// 父页面：目录与同名笔记都要改。先改目录、再改笔记；第二步失败必须把目录改回去，
		// 否则会留下「目录叫新名、笔记还叫旧名」的半个状态 —— 那棵树是自相矛盾的。
		const fromFolder = node.folderPath;
		const toFolder = joinPath(dirname(fromFolder), title);
		const fromFile = node.filePath!;
		try {
			await this.adapter.renameFolder(fromFolder, toFolder);
		} catch (error) {
			return fail("io-error", this.text("error.renameFailed", { detail: messageOf(error) }));
		}
		try {
			await this.adapter.renameFile(joinPath(toFolder, basename(fromFile)), joinPath(toFolder, title + ".md"));
		} catch (error) {
			try {
				await this.adapter.renameFolder(toFolder, fromFolder);
			} catch (rollbackError) {
				await this.deps.refresh();
				return fail("io-error", this.text("error.renameRollback",
					{ detail: `${messageOf(error)} / ${messageOf(rollbackError)}` }));
			}
			return fail("io-error", this.text("error.renameRolledBack", { detail: messageOf(error) }));
		}
		return this.finishFolderRename(node, toFolder, title);
	}

	private finishFolderRename(node: PageNode, to: string, title: string): Promise<OpResult<PageId>> {
		const id = toPageId(to, this.deps.getPageRoot());
		return this.afterFileChange(id, () => this.saveFolderChange(node.id, id,
			() => this.order.renameKey(scopeOfNode(node), node.key, title, { from: node.id, to: id })));
	}

	private async saveFolderChange(from: PageId, to: PageId, saveOrder: () => Promise<void>): Promise<void> {
		const saves = await Promise.allSettled([saveOrder(), this.deps.renameIds?.(from, to)]);
		const errors = saves.flatMap((result) => result.status === "rejected" ? [messageOf(result.reason)] : []);
		if (errors.length) throw new Error(errors.join(" / "));
	}

	// ---------------------------------------------------------------- 移动

	movePage(id: PageId, targetParentId: PageId | null): Promise<OpResult<PageId>> {
		return this.run(() => this.movePageInRoot(id, targetParentId));
	}

	moveBeside(id: PageId, targetId: PageId, position: "before" | "after"): Promise<OpResult<PageId>> {
		return this.run(async () => {
			const node = this.deps.getNode(id);
			const target = this.deps.getNode(targetId);
			if (!node || !target) return fail("not-found", this.text("error.pageNotIndexed"));
			if (id === targetId) return ok(id);
			const scope = target.parentId;
			const siblings = this.deps.getChildren(scope).filter((item) => item.id !== id).map((item) => item.key);
			const index = siblings.indexOf(target.key);
			siblings.splice(index + (position === "after" ? 1 : 0), 0, node.key);
			if (node.parentId !== scope) return this.movePageInRoot(id, scope, siblings);
			const result = await this.reorderScopeInRoot(scope, siblings);
			return result.ok ? ok(id) : result;
		});
	}

	private async movePageInRoot(id: PageId, targetParentId: PageId | null, destinationKeys?: string[]): Promise<OpResult<PageId>> {
		const node = this.deps.getNode(id);
		if (!node) return fail("not-found", this.text("error.pageNotIndexed"));
		if (targetParentId && isDescendantId(targetParentId, id)) {
			return fail("not-allowed", this.text("error.moveIntoSelfOrDescendant"));
		}
		if (normalizePath(node.parentId ?? "") === normalizePath(targetParentId ?? "")) return ok(id);

		const parent = targetParentId ? this.deps.getNode(targetParentId) : undefined;
		if (targetParentId && !parent) return fail("not-found", this.text("error.parentNotIndexed"));
		if (parent?.kind === "attachment") return this.attachmentTarget();
		if (this.exceedsFolderDepth(node, (parent?.depth ?? 0) + 1)) {
			return fail("not-allowed", this.text("error.moveDepth"));
		}

		if (parent?.kind === "leaf") {
			if (node.kind !== "attachment" && parent.title.toLowerCase() === node.title.toLowerCase()) {
				return fail("name-conflict", this.text("error.targetNameConflict", { title: node.title }));
			}
			return this.pairLeaf(
				parent,
				(folder) => this.moveIntoFolder(node, folder),
				(resultId, parentId) => this.recordMove(node, parentId, resultId, destinationKeys, parent),
			);
		}

		const targetFolder = targetParentId ? this.abs(targetParentId) : this.deps.getPageRoot();
		const conflict = node.kind === "attachment"
			? await this.fileNameTaken(targetFolder, node.title)
			: await this.checkConflict(targetFolder, node.title);
		if (conflict) {
			return fail("name-conflict", this.text("error.targetNameConflict", { title: node.title }));
		}

		let resultId: PageId;
		try {
			await this.adapter.createFolder(targetFolder);
			resultId = await this.moveIntoFolder(node, targetFolder);
		} catch (error) {
			return fail("io-error", this.text("error.moveFailed", { detail: messageOf(error) }));
		}
		return this.afterFileChange(resultId, () => this.recordMove(node, targetParentId ?? "", resultId, destinationKeys));
	}

	private exceedsFolderDepth(node: PageNode, targetDepth: number): boolean {
		if (!isFolderNode(node)) return false;
		return targetDepth > DEFAULT_MAX_DEPTH ||
			this.deps.getChildren(node.id).some((child) => this.exceedsFolderDepth(child, targetDepth + 1));
	}

	private async moveIntoFolder(node: PageNode, folder: string): Promise<PageId> {
		const from = isFolderNode(node) ? node.folderPath : node.filePath!;
		const to = joinPath(folder, basename(from));
		if (isFolderNode(node)) await this.adapter.renameFolder(from, to);
		else await this.adapter.renameFile(from, to);
		return toPageId(to, this.deps.getPageRoot());
	}

	private recordMove(node: PageNode, scope: string, resultId: PageId, destinationKeys?: string[], pairedLeaf?: PageNode): Promise<void> {
		const subtree = isFolderNode(node) ? { from: node.id, to: resultId } : undefined;
		const paired = pairedLeaf && { scope: scopeOfNode(pairedLeaf), oldKey: pairedLeaf.key, newKey: pairedLeaf.title };
		const saveOrder = () => this.order.moveKey(scopeOfNode(node), scope, node.key, undefined, { subtree, destinationKeys, paired });
		return subtree ? this.saveFolderChange(node.id, resultId, saveOrder) : saveOrder();
	}

	// ---------------------------------------------------------------- 删除

	deletePage(id: PageId, options: DeleteOptions): Promise<OpResult<DeleteResult>> {
		return this.run(() => this.deletePageInRoot(id, options));
	}

	private async deletePageInRoot(id: PageId, options: DeleteOptions): Promise<OpResult<DeleteResult>> {
		const node = this.deps.getNode(id);
		if (!node) return fail("not-found", this.text("error.pageNotIndexed"));

		if (node.kind === "parent" && !options.withChildren) {
			// 只删这一篇笔记：目录留下、子页面留下，目录降级为分组目录。
			try {
				await this.adapter.trash(node.filePath!);
			} catch (error) {
				return fail("io-error", this.text("error.deleteFailed", { detail: messageOf(error) }));
			}
			// 不摘顺序条目：目录还在，它降级成同名的分组目录，键一个字符都没变。
			// 摘掉等于把用户排好的位置悄悄打回按名排序。
			await this.deps.refresh();
			return ok({ deletedPages: 1, deletedAttachments: 0 });
		}

		const target = isFolderNode(node) ? node.folderPath : node.filePath!;
		const deletedPages = node.descendantCount + (isPageNode(node) ? 1 : 0);
		const deletedAttachments = node.attachmentCount + (node.kind === "attachment" ? 1 : 0);
		try {
			await this.adapter.trash(target);
		} catch (error) {
			return fail("io-error", this.text("error.deleteFailed", { detail: messageOf(error) }));
		}
		return this.afterFileChange({ deletedPages, deletedAttachments }, () => this.order.removeEntries(
			[{ scope: scopeOfNode(node), key: basename(target) }],
			isFolderNode(node) ? node.id : undefined,
		));
	}

	// ---------------------------------------------------------------- 配对

	/** 把分组目录或叶子页面原地升级为父页面。这是唯一的模型升级路径。 */
	pairPage(id: PageId, template?: string): Promise<OpResult<PageId>> {
		return this.run(() => this.pairPageInRoot(id, template));
	}

	private async pairPageInRoot(id: PageId, template?: string): Promise<OpResult<PageId>> {
		const node = this.deps.getNode(id);
		if (!node) return fail("not-found", this.text("error.pageNotIndexed"));
		if (node.kind === "attachment") return this.attachmentTarget();
		if (node.kind === "parent") return ok(id);

		const autoCollapse = this.deps.collapseEmptyParents?.();
		const autoCollapseProblem = this.text("error.autoCollapsePair");
		if (node.kind === "leaf") {
			return autoCollapse ? fail("not-allowed", autoCollapseProblem) : this.pairLeaf(node);
		}

		const filePath = joinPath(node.folderPath, basename(node.folderPath) + ".md");
		if (await this.adapter.exists(filePath)) return fail("name-conflict", this.text("error.sameNameNoteExists"));
		try {
			if (autoCollapse && node.childIds.length === 0) {
				const { files, folders } = await this.adapter.listFolderContents(node.folderPath);
				if (files.length === 0 && folders.length === 0) return fail("not-allowed", autoCollapseProblem);
			}
			await this.adapter.createFile(filePath, renderTemplate(template, basename(node.folderPath)));
		} catch (error) {
			return fail("io-error", this.text("error.createFailed", { detail: messageOf(error) }));
		}
		await this.deps.refresh();
		return ok(toPageId(node.folderPath, this.deps.getPageRoot()));
	}

	/** 首次添加子页面时一并配对，写入或移动失败时恢复原笔记。 */
	private pairLeaf(
		node: PageNode,
		addChild?: (folder: string) => Promise<PageId>,
		recordChildMove?: (resultId: PageId, parentId: PageId) => Promise<void>,
	): Promise<OpResult<PageId>> {
		return this.runWithPairedLeaf(node, (folder, parentId) => addChild?.(folder) ?? Promise.resolve(parentId), recordChildMove);
	}

	private async runWithPairedLeaf<T>(
		node: PageNode,
		action: (folder: string, parentId: PageId) => Promise<T>,
		recordChildMove?: (value: T, parentId: PageId) => Promise<void>,
	): Promise<OpResult<T>> {
		const from = node.filePath!;
		const folder = joinPath(dirname(from), node.title);
		const to = joinPath(folder, basename(from));
		if (this.isExcluded(node.title) || node.depth > DEFAULT_MAX_DEPTH) {
			return fail("not-allowed", this.text("error.pairDepthExceeded"));
		}
		if (this.changingPairs.has(node.id)) return fail("not-allowed", this.text("error.pairInProgress"));
		this.changingPairs.add(node.id);
		try {
			const alreadyExists = await this.adapter.exists(folder);
			if (alreadyExists) {
				const { files, folders } = await this.adapter.listFolderContents(folder);
				if (files.length || folders.length) {
					return fail("name-conflict", this.text("error.pairFolderNotEmpty"));
				}
			} else {
				await this.adapter.createFolder(folder);
			}

			let paired = false;
			const parentId = toPageId(folder, this.deps.getPageRoot());
			let value: T;
			try {
				await this.adapter.renameFile(from, to);
				paired = true;
				value = await action(folder, parentId);
			} catch (error) {
				try {
					if (paired) await this.adapter.renameFile(to, from);
					if (!alreadyExists) await this.adapter.trashEmptyFolder(folder);
				} catch (rollbackError) {
					await this.deps.refresh();
					return fail("io-error", this.text("error.operationFailedRollback", { detail: messageOf(error), detail2: messageOf(rollbackError) }));
				}
				return fail("io-error", this.text("error.operationFailed", { detail: messageOf(error) }));
			}

			// 键从「名字.md」变成「名字」，原笔记在同级的位置需要保留。
			return await this.afterFileChange(value, () => recordChildMove
				? recordChildMove(value, parentId)
				: this.order.renameKey(scopeOfNode(node), basename(from), basename(folder)));
		} catch (error) {
			return fail("io-error", this.text("error.pairFailed", { detail: messageOf(error) }));
		} finally {
			this.changingPairs.delete(node.id);
		}
	}

	unpairPage(id: PageId): Promise<OpResult<PageId>> {
		return this.run(() => this.unpairPageInRoot(id));
	}

	private async unpairPageInRoot(id: PageId): Promise<OpResult<PageId>> {
		const node = this.deps.getNode(id);
		if (!node) return fail("not-found", this.text("error.pageNotIndexed"));
		if (node.kind !== "parent") return fail("not-allowed", this.text("error.onlyParentUnpair"));

		const result = await this.collapseEmptyParent(node);
		await this.deps.refresh();
		return result;
	}

	/** 供索引发布前收尾。这里不刷新，避免重入正在执行的扫描。 */
	async collapseEmptyParent(node: PageNode, pageRoot = this.deps.getPageRoot()): Promise<OpResult<PageId>> {
		const from = node.filePath!;
		const parentFolder = dirname(node.folderPath);
		const to = joinPath(parentFolder, basename(from));
		const leafId = childIdOf(node.parentId, basename(to));
		if (this.changingPairs.has(leafId)) return fail("not-allowed", this.text("error.pairInProgress"));
		this.changingPairs.add(leafId);
		try {
			const { files, folders } = await this.adapter.listFolderContents(node.folderPath);
			if (folders.length || files.length !== 1 || files[0] !== from) {
				return fail("not-allowed", this.text("error.folderNotEmpty"));
			}
			if (await this.adapter.exists(to) || await this.checkConflict(parentFolder, node.title, [node.folderPath])) {
				return fail("name-conflict", this.text("error.targetNameConflict", { title: node.title }));
			}
			await this.adapter.renameFile(from, to);
			try {
				if (!await this.adapter.trashEmptyFolder(node.folderPath)) throw new Error(this.text("error.folderContentChanged"));
			} catch (error) {
				try {
					await this.adapter.renameFile(to, from);
				} catch (rollbackError) {
					return fail("io-error", this.text("error.noteMovedRestoreFailed", { target: to, detail: messageOf(rollbackError) }));
				}
				return fail("io-error", this.text("error.unpairFailed", { detail: messageOf(error) }));
			}
			try {
				await this.order.collapseScope(pageRoot, node.id, scopeOfNode(node), node.key, basename(to));
			} catch (error) {
				return { ok: true, value: leafId, warning: this.text("warning.orderNotSaved", { detail: messageOf(error) }) };
			}
			return ok(leafId);
		} catch (error) {
			return fail("io-error", this.text("error.unpairFailed", { detail: messageOf(error) }));
		} finally {
			this.changingPairs.delete(leafId);
		}
	}

	// ---------------------------------------------------------------- 排序

	reorderScope(scope: PageId | null, keys: string[]): Promise<OpResult> {
		return this.run(() => this.reorderScopeInRoot(scope, keys));
	}

	private async reorderScopeInRoot(scope: PageId | null, keys: string[]): Promise<OpResult> {
		try {
			await this.order.setKeys(scope ?? "", keys);
		} catch (error) {
			return fail("io-error", this.text("error.orderSave", { detail: messageOf(error) }));
		}
		await this.deps.refresh();
		return ok(undefined);
	}

	reorderOne(id: PageId, direction: "up" | "down" | "first" | "last"): Promise<OpResult> {
		return this.run(() => this.reorderOneInRoot(id, direction));
	}

	private async reorderOneInRoot(id: PageId, direction: "up" | "down" | "first" | "last"): Promise<OpResult> {
		const node = this.deps.getNode(id);
		if (!node) return fail("not-found", this.text("error.pageNotIndexed"));
		const scope = node.parentId;
		const siblings = this.deps.getChildren(scope).map((item) => item.key);
		const current = siblings.indexOf(node.key);
		if (current === -1) return fail("not-found", this.text("error.pageNotInOrder"));

		const next = [...siblings];
		next.splice(current, 1);
		const index =
			direction === "up"
				? Math.max(0, current - 1)
				: direction === "down"
					? Math.min(next.length, current + 1)
					: direction === "first"
						? 0
						: next.length;
		next.splice(index, 0, node.key);
		return this.reorderScopeInRoot(scope, next);
	}

	cleanOrderEntries(entries: readonly { scope: string; key: string }[]): Promise<OpResult> {
		return this.run(async () => {
			try {
				await this.order.removeEntries(entries);
			} catch (error) {
				return fail("io-error", this.text("error.orderSave", { detail: messageOf(error) }));
			}
			return ok(undefined);
		});
	}

	private isExcluded(name: string): boolean {
		const excluded = new Set(this.deps.getExcludedFolders?.().map((entry) => entry.toLowerCase()));
		return isExcludedFolder(name, excluded);
	}
}

function scopeOfNode(node: PageNode): string {
	return node.parentId ?? "";
}

export function isDescendantId(candidate: PageId, ancestor: PageId): boolean {
	const target = normalizePath(candidate).toLowerCase();
	const base = normalizePath(ancestor).toLowerCase();
	if (base === "") return true;
	return target === base || target.startsWith(base + "/");
}

export function renderTemplate(template: string | undefined, title: string): string {
	if (!template) return `# ${title}\n`;
	const now = new Date();
	const pad = (value: number) => String(value).padStart(2, "0");
	return template
		.replace(/\{\{title\}\}/g, title)
		.replace(/\{\{date\}\}/g, `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`)
		.replace(/\{\{time\}\}/g, `${pad(now.getHours())}:${pad(now.getMinutes())}`);
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

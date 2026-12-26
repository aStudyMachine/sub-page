import { App, Modal, Notice, Setting, TextComponent } from "obsidian";
import { nameProblemKey } from "../i18n";
import { PageId } from "../models/pageId";
import { isFolderNode, PageNode } from "../models/pageNode";
import { checkName, isImportableFileName, NameProblem } from "../utils/nameValidator";
import { fileExtension } from "../utils/pathUtils";
import type { DeleteOptions, PageOperationService } from "../core/pageOperationService";
import type SubPagePlugin from "../main";

/**
 * 弹窗基类：三个弹窗都要「输入框 + 实时校验 + 回车提交 + Esc 取消」，
 * 把这段重复的接线收在一处，子类只填内容与提交动作。
 */
abstract class InputModal extends Modal {
	protected input!: TextComponent;
	protected errorEl!: HTMLElement;
	protected submitButton!: HTMLButtonElement;
	private problem: string | null = null;
	protected readonly operations: PageOperationService;

	constructor(
		app: App,
		protected readonly plugin: SubPagePlugin,
	) {
		super(app);
		this.operations = plugin.service.operations;
	}

	abstract get titleText(): string;
	abstract get placeholderText(): string;
	abstract get initialValue(): string;
	/** 返回一句错误文案表示拒绝，返回 null 表示可以提交。 */
	abstract validate(value: string): string | null;
	/** 返回 true 表示提交成功，弹窗随之关闭；返回 false 时保留输入并显示错误。 */
	abstract submit(value: string): Promise<boolean>;

	onOpen(): void {
		this.titleEl.setText(this.titleText);
		const setting = new Setting(this.contentEl).addText((text) => {
			this.input = text;
			text.setPlaceholder(this.placeholderText)
				.setValue(this.initialValue)
				.onChange(() => this.revalidate());
			text.inputEl.addEventListener("keydown", (event: KeyboardEvent) => {
				if (event.key === "Enter") {
					event.preventDefault();
					void this.trySubmit();
				}
			});
		});
		setting.setClass("sp-modal-input");
		this.errorEl = this.contentEl.createDiv({ cls: "sp-modal-error" });

		const buttons = this.contentEl.createDiv({ cls: "sp-modal-buttons" });
		this.submitButton = buttons.createEl("button", {
			text: this.plugin.t("modal.confirm"),
			cls: "mod-cta",
		});
		this.submitButton.addEventListener("click", () => void this.trySubmit());
		buttons.createEl("button", { text: this.plugin.t("modal.cancel") }).addEventListener("click", () => this.close());

		this.revalidate();
		// 选中原名，改名时直接打就能替换。
		window.setTimeout(() => {
			this.input.inputEl.focus();
			this.input.inputEl.select();
		}, 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private revalidate(): void {
		this.problem = this.validate(this.input.getValue());
		this.errorEl.setText(this.problem ?? "");
		this.submitButton.toggleClass("is-disabled", this.problem !== null);
	}

	/** 操作层失败时把原因显示在弹窗内，弹窗保持打开供用户修改或重试。 */
	protected showError(message: string): void {
		this.errorEl.setText(message);
	}

	private async trySubmit(): Promise<void> {
		if (!this.plugin.service.isCurrentOperationSource(this.operations)) {
			new Notice(this.plugin.t("error.pageRootChanged"));
			this.close();
			return;
		}
		this.revalidate();
		if (this.problem !== null) {
			new Notice(this.problem);
			return;
		}
		if (await this.submit(this.input.getValue().trim())) this.close();
	}
}

/** 名称类弹窗的共用校验：合法名字 + 同级重名。 */
function nameProblem(plugin: SubPagePlugin, existing: PageNode[], value: string, isFolder = false): string | null {
	const trimmed = value.trim();
	const check = checkName(trimmed);
	if (!check.ok) return localizedNameProblem(plugin, check.problem, check.detail);
	const lowered = trimmed.toLowerCase();
	const clash = existing.some((node) => (isFolder || node.kind !== "attachment") && node.title.toLowerCase() === lowered);
	if (clash) return plugin.t("error.nameConflict");
	return null;
}

export function localizedNameProblem(
	plugin: SubPagePlugin,
	problem: NameProblem | undefined,
	detail?: string,
): string {
	const key = nameProblemKey(problem);
	return plugin.t(key, { detail: detail ?? "" }) === key ? plugin.t("error.invalidName") : plugin.t(key, { detail: detail ?? "" });
}

export interface CreateModalOptions {
	/** null = 页面根。 */
	parentId: PageId | null;
	/** 已经点过「新建」的位置，默认带上的名字。 */
	parentTitle?: string;
	defaultTitle: string;
	onCreated(id: PageId): void;
}

export class CreatePageModal extends InputModal {
	constructor(
		app: App,
		plugin: SubPagePlugin,
		private readonly options: CreateModalOptions,
	) {
		super(app, plugin);
		this.modalEl.addClass("sp-name-modal");
	}

	get titleText(): string {
		return this.plugin.t("modal.create.title");
	}
	get placeholderText(): string {
		return this.plugin.t("modal.create.optionalName", { title: this.options.defaultTitle });
	}
	get initialValue(): string {
		return "";
	}

	validate(value: string): string | null {
		if (value.trim() === "") return null;
		const parent = this.plugin.service.getNode(this.options.parentId);
		if (parent?.kind === "leaf" && value.trim().toLowerCase() === parent.title.toLowerCase()) {
			return this.plugin.t("error.nameConflict");
		}
		const siblings = this.plugin.service.getChildren(this.options.parentId);
		return nameProblem(this.plugin, siblings, value);
	}

	async submit(value: string): Promise<boolean> {
		const template = await this.plugin.loadTemplate();
		const result = await this.operations.createPage(this.options.parentId, value, {
			template,
			defaultTitle: this.options.defaultTitle,
		});
		if (!result.ok) {
			this.showError(result.message);
			return false;
		}
		const current = this.plugin.service.isCurrentOperationSource(this.operations);
		const title = (current ? this.plugin.service.getNode(result.value)?.title : undefined) ?? (value || this.options.defaultTitle);
		new Notice(this.plugin.t("notice.created", { title }));
		if (result.warning) new Notice(result.warning);
		if (current) this.options.onCreated(result.value);
		return true;
	}

	onOpen(): void {
		const parent = this.plugin.service.getNode(this.options.parentId);
		if (parent?.kind === "leaf") {
			this.contentEl.createDiv({
				cls: "setting-item-description",
				text: this.plugin.t("modal.create.pairParent", { title: parent.title }),
			});
		}
		super.onOpen();
	}
}

export class RenamePageModal extends InputModal {
	constructor(
		app: App,
		plugin: SubPagePlugin,
		private readonly node: PageNode,
	) {
		super(app, plugin);
		this.modalEl.addClass("sp-name-modal");
	}

	get titleText(): string {
		return this.plugin.t(this.node.kind === "attachment" ? "modal.rename.attachmentTitle" : "modal.rename.title");
	}
	get placeholderText(): string {
		return this.plugin.t("modal.create.placeholder");
	}
	get initialValue(): string {
		return this.node.title;
	}

	validate(value: string): string | null {
		if (this.node.kind === "attachment") {
			if (value === this.initialValue) return null;
			return isImportableFileName(value) && fileExtension(value) === fileExtension(this.initialValue)
				? null
				: this.plugin.t("error.attachmentName");
		}
		if (value.trim() === this.node.title) return null;
		const siblings = this.plugin.service
			.getChildren(this.node.parentId)
			.filter((sibling) => sibling.id !== this.node.id);
		return nameProblem(this.plugin, siblings, value, isFolderNode(this.node));
	}

	async submit(value: string): Promise<boolean> {
		if (value === this.node.title) return true;
		const result = await this.operations.renamePage(this.node.id, value);
		if (!result.ok) {
			this.showError(result.message);
			return false;
		}
		new Notice(this.plugin.t("notice.renamed", { title: value }));
		if (result.warning) new Notice(result.warning);
		return true;
	}
}

export class MovePageModal extends InputModal {
	constructor(
		app: App,
		plugin: SubPagePlugin,
		private readonly node: PageNode,
	) {
		super(app, plugin);
	}

	get titleText(): string {
		return this.plugin.t("modal.move.title");
	}
	get placeholderText(): string {
		return this.plugin.t("modal.move.placeholder");
	}
	get initialValue(): string {
		return "";
	}

	validate(value: string): string | null {
		const target = this.resolveTarget(value);
		if (typeof target === "string") return target;
		return null;
	}

	/** 输入的是「目标页面的标题路径」，如 `Java/jvm`；空串表示根。 */
	private resolveTarget(value: string): PageNode | null | string {
		const trimmed = value.trim();
		if (trimmed === "") return null;
		const match = this.plugin.service.nodes.find(
			(node) => isFolderNode(node) && node.id.toLowerCase() === trimmed.toLowerCase(),
		);
		if (!match) return this.plugin.t("error.notFound");
		if (match.id === this.node.id) return this.plugin.t("error.moveIntoSelf");
		if (match.id.toLowerCase().startsWith(this.node.id.toLowerCase() + "/")) {
			return this.plugin.t("error.moveIntoDescendant");
		}
		return match;
	}

	async submit(value: string): Promise<boolean> {
		const target = this.resolveTarget(value);
		if (typeof target === "string") {
			this.showError(target);
			return false;
		}
		const result = await this.operations.movePage(this.node.id, target?.id ?? null);
		if (!result.ok) {
			this.showError(result.message);
			return false;
		}
		new Notice(this.plugin.t("notice.moved", { target: value.trim() || "/" }));
		if (result.warning) new Notice(result.warning);
		return true;
	}
}

export class DeletePageModal extends Modal {
	private withChildren: boolean;

	constructor(
		app: App,
		private readonly plugin: SubPagePlugin,
		private readonly node: PageNode,
		private readonly onConfirm: (options: DeleteOptions) => void,
	) {
		super(app);
		this.withChildren = node.kind !== "parent" || node.descendantCount > 0;
	}

	onOpen(): void {
		this.titleEl.setText(this.plugin.t(this.node.kind === "attachment" ? "modal.delete.attachmentTitle" : "modal.delete.title"));
		const body = this.contentEl.createDiv({ cls: "sp-modal-body" });
		body.createEl("p", { text: this.node.title });
		const counts = { pages: this.node.descendantCount, attachments: this.node.attachmentCount };

		if (this.node.kind === "group") {
			// 分组目录没有自己的笔记，删它就是删整个目录 —— 不写清楚会把「删一个空壳」
			// 当成小事，实际连里面所有笔记一起走。
			body.createEl("p", {
				text: this.plugin.t("modal.delete.groupContents"),
			});
		}

		if (this.node.kind === "parent") {
			if (this.node.childIds.length > 0) {
				new Setting(this.contentEl)
					.setName(this.plugin.t("modal.delete.withContents"))
					.setDesc(this.plugin.t("modal.delete.noteOnly"))
					.addToggle((toggle) => toggle.setValue(this.withChildren).onChange((value) => (this.withChildren = value)));
			} else {
				this.withChildren = false;
			}
		}

		if (this.node.kind === "group" || this.node.kind === "parent") {
			body.createEl("p", { text: this.plugin.t("modal.delete.indexedContents", counts) });
		}
		body.createEl("p", { text: this.plugin.t("modal.delete.followObsidian") });

		const buttons = this.contentEl.createDiv({ cls: "sp-modal-buttons" });
		buttons
			.createEl("button", { text: this.plugin.t("modal.delete.confirm"), cls: "mod-warning" })
			.addEventListener("click", () => {
				this.onConfirm({ withChildren: this.withChildren });
				this.close();
			});
		buttons
			.createEl("button", { text: this.plugin.t("modal.cancel") })
			.addEventListener("click", () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * 通用确认框。批量动作数量到了一定规模时用 ——
 * 多一次点击，比事后修一棵改错的结构便宜。
 */
export class ConfirmModal extends Modal {
	constructor(
		app: App,
		private readonly plugin: SubPagePlugin,
		private readonly message: string,
		private readonly onConfirm: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.plugin.t("modal.confirmTitle"));
		this.contentEl.createEl("p", { text: this.message });
		const buttons = this.contentEl.createDiv({ cls: "sp-modal-buttons" });
		buttons
			.createEl("button", { text: this.plugin.t("modal.confirm"), cls: "mod-warning" })
			.addEventListener("click", () => {
				this.onConfirm();
				this.close();
			});
		buttons.createEl("button", { text: this.plugin.t("modal.cancel") }).addEventListener("click", () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

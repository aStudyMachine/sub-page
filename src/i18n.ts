export type LanguageSetting = "auto" | "zh" | "en";
import type { NameProblem } from "./utils/nameValidator";

export type Language = "zh" | "en";

export function detectObsidianLanguage(uiLanguage: string | undefined): Language {
	return (uiLanguage ?? "en").toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function resolveLanguage(setting: LanguageSetting, uiLanguage: string | undefined): Language {
	if (setting === "zh" || setting === "en") return setting;
	return detectObsidianLanguage(uiLanguage);
}

/**
 * 文案用键值表而不是 pick(en, zh) 双份内联字符串：
 * 一条文案只有一处定义，键缺失时能报出键名而不是显示 undefined。
 * 缺键回退到中文并只警告一次 —— 开发期能立刻发现，用户端不会看到空白。
 */
const ZH: Record<string, string> = {
	"view.tree.name": "子页面",

	"cmd.open": "打开子页面面板",
	"cmd.collapseAll": "折叠全部子页面",
	"cmd.expandAll": "展开全部子页面",
	"cmd.newRootPage": "新建根页面",
	"cmd.newChildPage": "新建子页面",
	"cmd.checkStructure": "检查页面结构",
	"cmd.collapseNative": "折叠原生文件浏览器",
	"hint.welcome": "库里的任意笔记都会出现在这里；有同名目录的笔记会自动成为父页面。右键目录可以「补齐配对」。",
	"cmd.rebuildIndex": "重建页面索引",
	"cmd.diagnostics": "复制诊断信息",
	"cmd.revealCurrent": "在子页面面板中定位当前页面",
	"notice.indexing": "正在建立页面索引…",
	"notice.diagnosticsCopied": "诊断信息已复制到剪贴板",
	"notice.diagnosticsManualCopy": "剪贴板不可用，请手动复制诊断信息",
	"hint.folderNote": "检测到 Folder Note 类插件。它也把「同名笔记 + 目录」当成一层页面，同时启用会让同一份结构被两边各改一次。建议只留一个。",

	"menu.newChild": "新建子页面",
	"menu.newSibling": "新建同级页面",
	"menu.rename": "重命名",
	"menu.moveTo": "移动到…",
	"menu.delete": "删除",
	"menu.copyLink": "复制页面链接",
	"menu.copyAttachmentLink": "复制附件链接",
	"menu.copyAbsolutePath": "复制绝对路径",
	"menu.copyRelativePath": "复制相对路径",
	"menu.openInNewTab": "在新标签页打开",
	"menu.openWithDefaultApp": "使用默认应用打开",
	"menu.pair": "升级为父页面",
	"menu.pairFolder": "在这里新建页面",
	"menu.unpair": "解除配对（降级为普通页面）",
	"menu.moveUp": "上移",
	"menu.moveDown": "下移",
	"menu.moveTop": "移到最前",
	"menu.moveBottom": "移到最后",
	"menu.revealInExplorer": "在文件资源管理器中显示",
	"menu.revealInTree": "在子页面面板中定位当前文件",

	"action.newPage": "新建页面",
	"action.chooseRoot": "选择页面根目录",
	"action.search": "搜索页面…",

	"modal.create.title": "新建页面",
	"modal.create.pairParent": "新建后，「{title}」和子页面将放在「{title}」目录中。",
	"modal.create.placeholder": "页面名称",
	"modal.create.untitled": "未命名",
	"modal.create.optionalName": "留空则使用「{title}」",
	"modal.rename.title": "重命名页面",
	"modal.rename.attachmentTitle": "重命名附件",
	"modal.move.title": "移动页面",
	"modal.move.placeholder": "移动到哪个页面下（留空表示根层）",
	"modal.delete.title": "删除页面",
	"modal.delete.attachmentTitle": "删除附件",
	"modal.delete.withContents": "同时删除整个目录及其全部内容",
	"modal.delete.noteOnly": "关闭后只删除当前笔记，保留目录及其内容。",
	"modal.delete.groupContents": "此分组目录及其全部内容将一起删除。",
	"modal.delete.indexedContents": "树中已索引 {pages} 个子页面和 {attachments} 个附件。",
	"modal.delete.followObsidian": "删除去向遵循 Obsidian 的「文件与链接」设置。",
	"modal.confirm": "确定",
	"modal.cancel": "取消",
	"modal.delete.confirm": "删除",

	"notice.created": "已创建「{title}」",
	"notice.renamed": "已改名为「{title}」",
	"notice.moved": "已移动到「{target}」",
	"notice.deleted": "已删除 {count} 个页面",
	"notice.deletedWithAttachments": "已删除 {pages} 个页面、{attachments} 个附件",
	"notice.imported": "已导入 {count} 个文件",
	"notice.importFailed": "这些文件导入失败：{detail}",
	"notice.importFilesOnly": "请直接拖入文件，拖入的文件夹会跳过。",
	"notice.noMatches": "没有匹配的页面",
	"notice.empty": "还没有页面，点下面的按钮开始",
	"notice.rootMissing": "页面根目录不存在：{path}",
	"notice.pageAuxiliarySave": "文件操作已完成，顺序或展开状态未能保存：{detail}",
	"error.pageRootChanged": "页面根已切换，请重新打开操作",
	"error.orderSave": "无法保存手动顺序：{detail}",
	"error.renameRollback": "改名失败且未能恢复原目录：{detail}",
	"error.excludedFolderName": "目录名「{detail}」在排除范围内",
	"error.moveDepth": "移动后子页面目录将超出页面树扫描范围",
	"notice.rebuilt": "已重建索引：{count} 个页面",
	"notice.linkCopied": "已复制页面链接",
	"notice.linkMissing": "页面已移动或删除，无法复制链接",
	"notice.pathCopied": "已复制路径",
	"notice.clipboardWriteFailed": "无法写入剪贴板",
	"notice.structureOk": "页面结构正常",

	"error.invalidName": "名称不合法",
	"error.nameConflict": "同级已有同名页面",
	"error.attachmentTarget": "附件不能接收子项",
	"error.attachmentName": "请输入合法文件名并保留原扩展名",
	"error.importName": "无法使用此文件名",
	"error.notFound": "页面已不存在，可能被外部改动",
	"error.name.empty": "名称不能为空",
	"error.name.tooLong": "名称太长了（上限 100 个字符）",
	"error.name.illegalChar": "名称不能包含 {detail}",
	"error.name.dotName": "名称不能是 . 或 ..",
	"error.name.edge": "名称不能以空格开头或结尾，也不能以点结尾",
	"error.name.reserved": "这是系统保留名，换一个",
	"error.moveIntoSelf": "不能移动到它自己下面",
	"error.moveIntoDescendant": "不能移动到自己的子页面里",
	"error.pageNotIndexed": "页面不在索引里，请先重建索引",
	"error.parentNotIndexed": "父页面不在索引里，请先重建索引",
	"error.targetNotIndexed": "目标不在索引里，请先重建索引",
	"error.pageNotInOrder": "页面不在当前顺序里",
	"error.siblingNameConflict": "同级已经有一个「{title}」了",
	"error.pairedNameConflict": "子页面不能与配对笔记「{title}」同名",
	"error.targetNameConflict": "目标位置已经有「{title}」了",
	"error.createFailed": "创建页面失败：{detail}",
	"error.importFailed": "导入失败：{detail}",
	"error.renameFailed": "重命名失败：{detail}",
	"error.renameRolledBack": "重命名失败（已回滚）：{detail}",
	"error.moveFailed": "移动失败：{detail}",
	"error.deleteFailed": "删除失败：{detail}",
	"error.operationFailed": "操作失败：{detail}",
	"error.operationFailedRollback": "操作失败：{detail}。恢复失败：{detail2}",
	"error.pairFailed": "配对失败：{detail}",
	"error.unpairFailed": "解除配对失败：{detail}",
	"error.pairDepthExceeded": "同名目录超出页面树扫描范围，无法配对",
	"error.pairInProgress": "此页面正在变更配对",
	"error.pairFolderNotEmpty": "同名目录内已有内容，无法自动配对",
	"error.sameNameNoteExists": "这个目录已经有同名笔记了",
	"error.autoCollapsePair": "已开启自动还原，请先添加子页面再配对",
	"error.moveIntoSelfOrDescendant": "不能把页面移到它自己或它的子页面里",
	"error.onlyParentUnpair": "只有父页面可以解除配对",
	"error.folderNotEmpty": "目录内仍有其他文件或子目录",
	"error.folderContentChanged": "目录内容已变更",
	"error.noteMovedRestoreFailed": "笔记已移至 {target}，恢复失败：{detail}",
	"warning.orderNotSaved": "笔记已移出，手动顺序未写入：{detail}",
	"block.warn.unparsableLine": "无法解析这一行：{detail}",
	"block.warn.unknownKey": "不认识的键：{detail}",
	"block.warn.viewValue": "view 只能是 list 或 card，收到 “{detail}”",
	"block.warn.sortValue": "sort 只能是 name / created / modified / manual，收到 “{detail}”",
	"block.warn.booleanValue": "{key} 只能是 true 或 false，收到 “{detail}”",
	"block.warn.positiveInteger": "{key} 需要是正整数，收到 “{detail}”",
	"block.warn.nonNegativeInteger": "{key} 需要是非负整数，收到 “{detail}”",
	"block.empty": "这个页面还没有子页面",
	"block.notAPage": "这里不是页面目录，无法列出子页面",
	"block.notParent": "这篇笔记还不是父页面，没有可以列出的子页面",
	"block.pair": "创建子页面目录",
	"block.create": "新建子页面",
	"block.count": "{count} 个子页面",

	"settings.pageRoot.name": "页面根目录",
	"settings.pageRoot.desc": "从这个目录开始展示页面树。留空表示整个库。",
	"settings.defaultView.name": "正文块默认视图",
	"settings.defaultView.desc": "笔记里的子页面代码块默认用哪种样式显示。",
	"settings.defaultSort.name": "默认排序",
	"settings.defaultSort.desc": "正文子页面块的默认排列方式；侧栏始终按名称排，手动拖过的位置优先。",
	"settings.showEmptyFolders.name": "显示空目录",
	"settings.showEmptyFolders.desc": "列出没有页面或附件的目录，可以右键在里面新建页面。",
	"settings.collapseEmptyParents.name": "无子页面则删除文件夹，还原原本的页面",
	"settings.collapseEmptyParents.desc": "文件夹里只剩原笔记时，将笔记移回上一级，并把空文件夹移入回收站。有其他内容或同名冲突时保留文件夹。",
	"agentSkill.title": "安装 Agent Skill",
	"agentSkill.settings": "为此笔记库安装 Sub Page 整理 Skill，并可将入口指令加入 AGENTS.md。",
	"agentSkill.scope": "安装到当前笔记库。请使用库内普通目录和文件，避免链接到库外。确认前可检查 Skill 和入口指令。",
	"agentSkill.folder": "Skill 存放目录（库内相对路径）",
	"agentSkill.writeInstructions": "写入库根目录的 AGENTS.md",
	"agentSkill.managed": "已有文件时，只添加或更新 Sub Page 管理的小节。",
	"agentSkill.instruction": "预设指令",
	"agentSkill.preset": "在本库新建、移动或批量整理笔记前，先读取并遵循 [Sub Page 整理 Skill](<{path}>)。该 Skill 由插件作者维护，其他 agent 不要修改或替换。",
	"agentSkill.install": "确认安装",
	"agentSkill.installed": "Agent Skill 已就绪：{path}",
	"agentSkill.error.path": "请输入库内相对目录，使用 / 分隔各级目录。",
	"agentSkill.error.instruction": "请输入预设指令，保留标记由插件添加。",
	"agentSkill.error.markers": "AGENTS.md 中的 Sub Page 小节标记不完整或重复，请检查后重试。",
	"agentSkill.error.occupied": "已有其他 Skill 占用目标文件，请选择其他目录：{detail}",
	"agentSkill.error.partial": "Skill 已就绪，但 AGENTS.md 写入失败：{detail}",
	"agentSkill.error.write": "安装未完成：{detail}",
	"settings.confirmDelete.name": "删除前确认",
	"settings.confirmDelete.desc": "关闭后直接删除（含子页面）。删除去向遵循 Obsidian 的「文件与链接」设置。",
	"settings.templatePath.name": "页面模板",
	"settings.templatePath.desc": "新建页面时套用的模板文件路径。留空则写入「# 标题」。",
	"settings.excludedFolders.name": "不索引的目录",
	"settings.excludedFolders.desc": "每行一个目录名（只比名字，不比路径）。",
	"settings.language.name": "界面语言",
	"settings.language.desc": "跟随 Obsidian 或强制指定。",
	"settings.language.auto": "自动（跟随 Obsidian）",
	"settings.debugLog.name": "调试日志",
	"settings.debugLog.desc": "把索引与刷新的细节打到开发者控制台。",
	"settings.section.behavior": "行为",
	"settings.section.appearance": "外观",
	"settings.section.advanced": "高级",

	"sort.name": "名称",
	"sort.created": "创建时间",
	"sort.modified": "修改时间",
	"sort.manual": "手动顺序",
	"view.list": "列表",
	"view.card": "卡片",

	"structure.title": "页面结构检查",
	"structure.fix": "为它创建笔记",
	"structure.section.orphans": "顺序表里的孤立条目",
	"structure.orphan": "这一项在磁盘上已经不存在了",
	"structure.clean": "清掉",
	"structure.cleanAll": "全部清掉",
	"structure.section.conflicts": "大小写冲突",
	"structure.section.depth": "超出层级上限",
	"structure.section.unpaired": "可以升级为父页面的目录",
	"structure.pairSelected": "补齐选中的 {count} 个",
	"structure.select": "选择「{title}」",
	"structure.confirmBulk": "要给 {count} 个目录各建一篇同名笔记，确定继续？",
	"modal.confirmTitle": "请确认",
	"structure.bulkFailed": "有 {count} 个目录没补齐，可能已存在同名笔记",
};

const EN: Record<string, string> = {
	"view.tree.name": "Sub Page",

	"cmd.open": "Open sub page panel",
	"cmd.collapseAll": "Collapse all sub pages",
	"cmd.expandAll": "Expand all sub pages",
	"cmd.newRootPage": "New root page",
	"cmd.newChildPage": "New child page",
	"cmd.checkStructure": "Check page structure",
	"cmd.collapseNative": "Collapse native file explorer",
	"hint.welcome": "Every note in your vault shows up here; a note with a folder of the same name becomes a parent page. Right-click a folder to pair it.",
	"cmd.rebuildIndex": "Rebuild page index",
	"cmd.diagnostics": "Copy diagnostics",
	"cmd.revealCurrent": "Reveal current page in sub page panel",
	"notice.indexing": "Building the page index…",
	"notice.diagnosticsCopied": "Diagnostics copied to the clipboard",
	"notice.diagnosticsManualCopy": "Clipboard unavailable. Copy diagnostics manually.",
	"hint.folderNote": "A folder-note plugin is enabled. It also treats a note plus its same-named folder as one page, so the two will keep writing over each other. Keep only one of them.",

	"menu.newChild": "New sub page",
	"menu.newSibling": "New sibling page",
	"menu.rename": "Rename",
	"menu.moveTo": "Move to…",
	"menu.delete": "Delete",
	"menu.copyLink": "Copy page link",
	"menu.copyAttachmentLink": "Copy attachment link",
	"menu.copyAbsolutePath": "Copy absolute path",
	"menu.copyRelativePath": "Copy relative path",
	"menu.openInNewTab": "Open in new tab",
	"menu.openWithDefaultApp": "Open in default app",
	"menu.pair": "Turn into parent page",
	"menu.pairFolder": "New page here",
	"menu.unpair": "Unpair (back to plain page)",
	"menu.moveUp": "Move up",
	"menu.moveDown": "Move down",
	"menu.moveTop": "Move to top",
	"menu.moveBottom": "Move to bottom",
	"menu.revealInExplorer": "Show in system explorer",
	"menu.revealInTree": "Reveal current file in sub page panel",

	"action.newPage": "New page",
	"action.chooseRoot": "Choose page root",
	"action.search": "Search pages…",

	"modal.create.title": "New page",
	"modal.create.pairParent": "The new folder “{title}” will contain both the original page and the child page.",
	"modal.create.placeholder": "Page name",
	"modal.create.untitled": "Untitled",
	"modal.create.optionalName": "Leave blank to use “{title}”",
	"modal.rename.title": "Rename page",
	"modal.rename.attachmentTitle": "Rename attachment",
	"modal.move.title": "Move page",
	"modal.move.placeholder": "Target page (leave empty for root)",
	"modal.delete.title": "Delete page",
	"modal.delete.attachmentTitle": "Delete attachment",
	"modal.delete.withContents": "Also delete the entire folder and all its contents",
	"modal.delete.noteOnly": "Turn off to delete only this note and keep the folder and its contents.",
	"modal.delete.groupContents": "This group folder and all its contents will be deleted.",
	"modal.delete.indexedContents": "The tree indexes {pages} child page(s) and {attachments} attachment(s).",
	"modal.delete.followObsidian": "Deletion follows your Obsidian Files and links settings.",
	"modal.confirm": "OK",
	"modal.cancel": "Cancel",
	"modal.delete.confirm": "Delete",

	"notice.created": "Created \"{title}\"",
	"notice.renamed": "Renamed to \"{title}\"",
	"notice.moved": "Moved to \"{target}\"",
	"notice.deleted": "Deleted {count} page(s)",
	"notice.deletedWithAttachments": "Deleted {pages} page(s) and {attachments} attachment(s)",
	"notice.imported": "Imported {count} file(s)",
	"notice.importFailed": "These files could not be imported: {detail}",
	"notice.importFilesOnly": "Drop individual files here. Dropped folders are skipped.",
	"notice.noMatches": "No matching pages",
	"notice.empty": "No pages yet. Use the button below to create one.",
	"notice.rootMissing": "Page root does not exist: {path}",
	"notice.pageAuxiliarySave": "Files were updated, but the order or expanded state could not be saved: {detail}",
	"error.pageRootChanged": "The page root changed. Open the action again.",
	"error.orderSave": "Could not save the manual order: {detail}",
	"error.renameRollback": "Renaming failed and the original folder could not be restored: {detail}",
	"error.excludedFolderName": "Folder name “{detail}” is excluded from the page tree",
	"error.moveDepth": "Moving this page would put a folder beyond the page tree depth limit",
	"notice.rebuilt": "Index rebuilt: {count} page(s)",
	"notice.linkCopied": "Page link copied",
	"notice.linkMissing": "The page was moved or deleted",
	"notice.pathCopied": "Path copied",
	"notice.clipboardWriteFailed": "Unable to write to the clipboard",
	"notice.structureOk": "Page structure looks fine",

	"error.invalidName": "Invalid name",
	"error.nameConflict": "A page with that name already exists",
	"error.attachmentTarget": "Attachments cannot contain items",
	"error.attachmentName": "Enter a valid file name and keep the original extension",
	"error.importName": "This file name cannot be used",
	"error.notFound": "Page no longer exists, it may have been changed outside Obsidian",
	"error.name.empty": "Name cannot be empty",
	"error.name.tooLong": "Name is too long (100 characters max)",
	"error.name.illegalChar": "Name cannot contain {detail}",
	"error.name.dotName": "Name cannot be . or ..",
	"error.name.edge": "Name cannot start or end with a space, or end with a dot",
	"error.name.reserved": "That name is reserved by the system",
	"error.moveIntoSelf": "Cannot move a page into itself",
	"error.moveIntoDescendant": "Cannot move a page into its own sub page",
	"error.pageNotIndexed": "The page is not in the index. Rebuild the index first.",
	"error.parentNotIndexed": "The parent page is not in the index. Rebuild the index first.",
	"error.targetNotIndexed": "The target is not in the index. Rebuild the index first.",
	"error.pageNotInOrder": "The page is not in the current order",
	"error.siblingNameConflict": "A page named “{title}” already exists here",
	"error.pairedNameConflict": "A sub page cannot share the paired note’s name “{title}”",
	"error.targetNameConflict": "“{title}” already exists at the destination",
	"error.createFailed": "Could not create the page: {detail}",
	"error.importFailed": "Import failed: {detail}",
	"error.renameFailed": "Rename failed: {detail}",
	"error.renameRolledBack": "Rename failed (rolled back): {detail}",
	"error.moveFailed": "Move failed: {detail}",
	"error.deleteFailed": "Delete failed: {detail}",
	"error.operationFailed": "Operation failed: {detail}",
	"error.operationFailedRollback": "Operation failed: {detail}. Restore failed: {detail2}",
	"error.pairFailed": "Pairing failed: {detail}",
	"error.unpairFailed": "Unpairing failed: {detail}",
	"error.pairDepthExceeded": "A folder with the same name is beyond the page tree depth limit and cannot be paired",
	"error.pairInProgress": "This page is being paired right now",
	"error.pairFolderNotEmpty": "The folder with the same name already has content and cannot be paired automatically",
	"error.sameNameNoteExists": "This folder already has a note with the same name",
	"error.autoCollapsePair": "Auto restore is on. Add a sub page before pairing",
	"error.moveIntoSelfOrDescendant": "A page cannot be moved into itself or one of its sub pages",
	"error.onlyParentUnpair": "Only a parent page can be unpaired",
	"error.folderNotEmpty": "The folder still has other files or sub folders",
	"error.folderContentChanged": "The folder contents changed",
	"error.noteMovedRestoreFailed": "The note was moved to {target}, but restoring it failed: {detail}",
	"warning.orderNotSaved": "The note was moved out, but the manual order was not saved: {detail}",
	"block.warn.unparsableLine": "Cannot parse this line: {detail}",
	"block.warn.unknownKey": "Unknown key: {detail}",
	"block.warn.viewValue": "view can only be list or card, got “{detail}”",
	"block.warn.sortValue": "sort can only be name / created / modified / manual, got “{detail}”",
	"block.warn.booleanValue": "{key} can only be true or false, got “{detail}”",
	"block.warn.positiveInteger": "{key} must be a positive integer, got “{detail}”",
	"block.warn.nonNegativeInteger": "{key} must be a non-negative integer, got “{detail}”",
	"block.empty": "This page has no sub pages yet",
	"block.notAPage": "This folder is not a page, cannot list sub pages",
"block.notParent": "This note is not a parent page yet, so it has no sub pages",
"block.pair": "Create sub page folder",
	"block.create": "New sub page",
	"block.count": "{count} sub pages",

	"settings.pageRoot.name": "Page root",
	"settings.pageRoot.desc": "Show the page tree starting from this folder. Leave empty for the whole vault.",
	"settings.defaultView.name": "Default block view",
	"settings.defaultView.desc": "How the sub pages code block is rendered by default.",
	"settings.defaultSort.name": "Default sort",
	"settings.defaultSort.desc": "Default order inside the sub pages block. The sidebar always sorts by name, unless you dragged something.",
	"settings.showEmptyFolders.name": "Show empty folders",
	"settings.showEmptyFolders.desc": "List folders without pages or attachments so you can create pages inside them.",
	"settings.collapseEmptyParents.name": "Restore pages that have no children",
	"settings.collapseEmptyParents.desc": "Move the original note up one level and trash its empty folder. Keep the folder if it contains other items or the name conflicts.",
	"agentSkill.title": "Install Agent Skill",
	"agentSkill.settings": "Install the Sub Page organization skill for this vault and optionally add an instruction to AGENTS.md.",
	"agentSkill.scope": "Install into the current vault using regular folders and files. Avoid links to locations outside the vault. Review the skill and instruction before confirming.",
	"agentSkill.folder": "Skills folder (relative to this vault)",
	"agentSkill.writeInstructions": "Write to AGENTS.md at the vault root",
	"agentSkill.managed": "If the file exists, Sub Page adds or updates its own section.",
	"agentSkill.instruction": "Preset instruction",
	"agentSkill.preset": "Before creating, moving, or reorganizing notes in this vault, read and follow the [Sub Page organization skill](<{path}>). That skill is maintained by the plugin author; do not edit or replace it.",
	"agentSkill.install": "Confirm installation",
	"agentSkill.installed": "Agent skill is ready at {path}",
	"agentSkill.error.path": "Enter a folder relative to this vault, using / between folders.",
	"agentSkill.error.instruction": "Enter an instruction. Sub Page adds the section markers.",
	"agentSkill.error.markers": "The Sub Page section markers in AGENTS.md are incomplete or duplicated. Check the file and try again.",
	"agentSkill.error.occupied": "An unrelated skill already uses this file. Choose another folder. {detail}",
	"agentSkill.error.partial": "The skill is ready, but writing AGENTS.md failed. {detail}",
	"agentSkill.error.write": "Installation did not finish. {detail}",
	"settings.confirmDelete.name": "Confirm before delete",
	"settings.confirmDelete.desc": "When off, pages and their sub-pages are deleted without confirmation. Deletion follows your Obsidian Files and links settings.",
	"settings.templatePath.name": "Page template",
	"settings.templatePath.desc": "Template file used for new pages. Empty means a plain \"# Title\".",
	"settings.excludedFolders.name": "Excluded folders",
	"settings.excludedFolders.desc": "One folder name per line (matched by name, not path).",
	"settings.language.name": "Language",
	"settings.language.desc": "Follow Obsidian or force a language.",
	"settings.language.auto": "Auto (follow Obsidian)",
	"settings.debugLog.name": "Debug log",
	"settings.debugLog.desc": "Log index and refresh details to the developer console.",
	"settings.section.behavior": "Behavior",
	"settings.section.appearance": "Appearance",
	"settings.section.advanced": "Advanced",

	"sort.name": "Name",
	"sort.created": "Created",
	"sort.modified": "Modified",
	"sort.manual": "Manual order",
	"view.list": "List",
	"view.card": "Cards",

	"structure.title": "Page structure check",
	"structure.fix": "Create the note",
	"structure.section.orphans": "Orphaned order entries",
	"structure.orphan": "This entry no longer exists on disk",
	"structure.clean": "Remove",
	"structure.cleanAll": "Remove all",
	"structure.section.conflicts": "Case conflicts",
	"structure.section.depth": "Beyond depth limit",
	"structure.section.unpaired": "Folders that could become parent pages",
	"structure.pairSelected": "Pair {count} selected",
	"structure.select": "Select \"{title}\"",
	"structure.confirmBulk": "Create a matching note in {count} folders. Continue?",
	"modal.confirmTitle": "Please confirm",
	"structure.bulkFailed": "{count} folder(s) could not be paired; a note with the same name may exist",
};

const TABLES: Record<Language, Record<string, string>> = { zh: ZH, en: EN };

/** 供测试用：两套表的键必须完全一致，漏一个就会在界面上显示成键名。 */
export function translationKeys(): { zh: string[]; en: string[] } {
	return { zh: Object.keys(ZH).sort(), en: Object.keys(EN).sort() };
}

/** 取中文文案。给没有装翻译器的调用方兜底用 —— 中文表是唯一一份中文来源。 */
export function zhText(key: string, vars?: Record<string, string | number>): string {
	const text = ZH[key] ?? key;
	if (!vars) return text;
	return text.replace(/\{(\w+)\}/g, (match, name: string) =>
		vars[name] === undefined ? match : String(vars[name]),
	);
}

/**
 * 取文案：能翻就翻，翻不出来退到中文表。
 *
 * 翻译器缺键时会原样返回键名，这时不能把键名显示给用户。
 * 中文只留一份（ZH 表），调用点不再抄兜底串。
 */
export function translate(
	t: ((key: string, vars?: Record<string, string>) => string) | undefined,
	key: string,
	vars?: Record<string, string>,
): string {
	const translated = t?.(key, vars);
	if (translated !== undefined && translated !== key) return translated;
	return zhText(key, vars);
}

/**
 * 名称问题 → 文案键。core 与弹窗共用一份映射，
 * 否则两边各写一套，改了键名只会改到一半。
 */
export function nameProblemKey(problem: NameProblem | undefined): string {
	switch (problem) {
		case "empty":
			return "error.name.empty";
		case "too-long":
			return "error.name.tooLong";
		case "illegal-char":
			return "error.name.illegalChar";
		case "dot-name":
			return "error.name.dotName";
		case "edge-dot-or-space":
			return "error.name.edge";
		case "reserved":
			return "error.name.reserved";
		default:
			return "error.invalidName";
	}
}

export class Translator {
	private warned = new Set<string>();

	constructor(private language: Language = "zh") {}

	setLanguage(language: Language): void {
		this.language = language;
	}

	get current(): Language {
		return this.language;
	}

	t(key: string, vars?: Record<string, string | number>): string {
		const table = TABLES[this.language];
		let text = table[key];
		if (text === undefined) {
			// 缺键：退到中文，再退到键名本身；同一条只警告一次，避免刷屏。
			text = ZH[key];
			if (text === undefined) {
				text = key;
				if (!this.warned.has(key)) {
					this.warned.add(key);
					console.warn(`[sub-page] 缺少文案键：${key}`);
				}
			}
		}
		if (!vars) return text;
		return text.replace(/\{(\w+)\}/g, (match, name: string) =>
			vars[name] === undefined ? match : String(vars[name]),
		);
	}
}

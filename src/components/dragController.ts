import { Platform } from "obsidian";

export interface DragHandlers {
	/** 拖拽者是否不允许落到该行（拖到自己或自己的后代上）。 */
	isForbidden(draggedId: string, targetId: string): boolean;
	onDropOn(draggedId: string, targetId: string): void;
	onDropBetween(draggedId: string, targetId: string, position: "before" | "after"): void;
	onDropRoot(draggedId: string): void;
	canDropOn(id: string): boolean;
	onDropFiles(targetId: string | null, files: File[], skipped: number): void;
}

export interface DragController {
	attach(listEl: HTMLElement, emptyEl: HTMLElement): void;
	reset(): void;
	destroy(): void;
}

/** 行的上 1/4 = 前插，下 1/4 = 后插，中间 = 成为子页面。 */
const EDGE_RATIO = 0.25;

/**
 * 桌面端 HTML5 拖放。移动端不接（触摸拖拽要 Pointer Events + 自动滚动，收益不抵复杂度）。
 * 落点反馈全部靠行上的 CSS 类，不插额外 DOM，也就没有绝对定位与滚动同步的问题。
 */
export function createDragController(handlers: DragHandlers): DragController {
	let draggedId: string | null = null;
	let list: HTMLElement | null = null;
	let empty: HTMLElement | null = null;
	/**
	 * 打过标记的行。
	 *
	 * dragover 是每帧级事件：每次都全表扫一遍行再逐个摘类，万行规模下必然卡死。
	 * 只记住自己标过的那一两行，撤销时只动它们。
	 */
	const markedRows = new Set<HTMLElement>();

	const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes("Files") ?? false;

	const mark = (row: HTMLElement, cls: string): void => {
		row.addClass(cls);
		markedRows.add(row);
	};

	const clearMarks = (): void => {
		for (const row of markedRows) {
			row.removeClass("is-drop-target");
			row.removeClass("is-drop-before");
			row.removeClass("is-drop-after");
			row.removeClass("is-dragging");
		}
		markedRows.clear();
		list?.removeClass("is-drop-root");
		empty?.removeClass("is-drop-root");
	};

	const onDragStart = (event: DragEvent): void => {
		const row = (event.target as HTMLElement | null)?.closest<HTMLElement>(".sp-row");
		const id = row?.getAttribute("data-id");
		if (!row || !id) return;
		draggedId = id;
		mark(row, "is-dragging");
		event.dataTransfer?.setData("text/plain", id);
		if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
	};

	const onDragOver = (event: DragEvent): void => {
		const external = hasFiles(event);
		if (!external && !draggedId) return;
		event.preventDefault();
		if (external) event.stopPropagation();

		const row = (event.target as HTMLElement | null)?.closest<HTMLElement>(".sp-row");
		const id = row?.getAttribute("data-id");
		clearMarks();
		if (event.dataTransfer) event.dataTransfer.dropEffect = external ? "copy" : "move";
		if (!row || !id) {
			(event.currentTarget === empty ? empty : list)?.addClass("is-drop-root");
			return;
		}
		if (external) {
			if (handlers.canDropOn(id)) mark(row, "is-drop-target");
			else if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
			return;
		}
		if (!draggedId || handlers.isForbidden(draggedId, id)) return;

		const rect = row.getBoundingClientRect();
		const ratio = rect.height === 0 ? 0.5 : (event.clientY - rect.top) / rect.height;
		if (ratio < EDGE_RATIO) mark(row, "is-drop-before");
		else if (ratio > 1 - EDGE_RATIO) mark(row, "is-drop-after");
		else if (handlers.canDropOn(id)) mark(row, "is-drop-target");
		else if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
	};

	const onDrop = (event: DragEvent): void => {
		const transfer = event.dataTransfer;
		const external = transfer && hasFiles(event);
		if (!external && !draggedId) return;
		event.preventDefault();
		const dragged = draggedId;
		const row = (event.target as HTMLElement | null)?.closest<HTMLElement>(".sp-row");
		const id = row?.getAttribute("data-id");
		const mode = !row || !id ? "root" : row.hasClass("is-drop-before") ? "before" : row.hasClass("is-drop-after") ? "after" : "on";
		draggedId = null;
		clearMarks();
		if (external) {
			event.stopPropagation();
			if (id && !handlers.canDropOn(id)) return;
			const items = Array.from(transfer.items).filter((item) => item.kind === "file");
			const files = items.length
				? items.map((item) => item.webkitGetAsEntry?.()?.isDirectory ? null : item.getAsFile())
					.filter((file): file is File => file !== null)
				: Array.from(transfer.files);
			handlers.onDropFiles(id ?? null, files, items.length ? items.length - files.length : 0);
			return;
		}
		if (!dragged) return;
		if (mode === "root" || !id) {
			handlers.onDropRoot(dragged);
			return;
		}
		if (id === dragged || handlers.isForbidden(dragged, id)) return;
		if (mode === "on") {
			if (handlers.canDropOn(id)) handlers.onDropOn(dragged, id);
		}
		else handlers.onDropBetween(dragged, id, mode);
	};

	const onDragEnd = (): void => {
		draggedId = null;
		clearMarks();
	};

	const onDragLeave = (event: DragEvent): void => {
		// 只在真正离开列表时清标记，否则跨行会一路闪。
		const next = event.relatedTarget as Node | null;
		if (!list?.contains(next) && !empty?.contains(next)) clearMarks();
	};

	return {
		attach(element: HTMLElement, emptyElement: HTMLElement): void {
			list = element;
			empty = emptyElement;
			if (!Platform.isDesktopApp) return;
			element.addEventListener("dragstart", onDragStart);
			element.addEventListener("dragend", onDragEnd);
			for (const surface of [element, emptyElement]) {
				surface.addEventListener("dragover", onDragOver, true);
				surface.addEventListener("drop", onDrop, true);
				surface.addEventListener("dragleave", onDragLeave);
			}
		},
		reset: onDragEnd,
		destroy(): void {
			onDragEnd();
			list?.removeEventListener("dragstart", onDragStart);
			list?.removeEventListener("dragend", onDragEnd);
			for (const surface of [list, empty]) {
				surface?.removeEventListener("dragover", onDragOver, true);
				surface?.removeEventListener("drop", onDrop, true);
				surface?.removeEventListener("dragleave", onDragLeave);
			}
			list = null;
			empty = null;
		},
	};
}

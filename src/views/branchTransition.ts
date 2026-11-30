/**
 * 树分支展开/折叠高度过渡，参数对齐 Obsidian 原生文件树（100ms + 对应贝塞尔曲线）。
 * 动画过程中只做视觉裁切，结束后解除裁切以便子孙继续展开。
 */
export const TREE_ANIM_DURATION_MS = 100;
export const TREE_EXPAND_EASING = "cubic-bezier(0.3, 0.2, 0.5, 1)";
export const TREE_COLLAPSE_EASING = "cubic-bezier(0.02, 0.01, 0.47, 1)";

interface ActiveTransition {
	animation: Animation;
	element: HTMLElement;
	mode: "expand" | "collapse";
}

export class BranchAnimator {
	private active = new Map<string, ActiveTransition>();

	/** 取消指定分支正在进行的动画，并返回取消瞬间的实际像素高度（供反向动画无缝衔接）。 */
	cancel(id: string): number | null {
		const entry = this.active.get(id);
		if (!entry) return null;
		const currentHeight = readVisualHeight(entry.element);
		this.active.delete(id);
		entry.animation.cancel();
		entry.element.removeClass("is-animating");
		return currentHeight;
	}

	/** 批量取消一组节点（如父级折叠时清理其子孙的残留动画）。 */
	cancelMany(ids: Iterable<string>): void {
		for (const id of ids) this.cancel(id);
	}

	/** 清空所有活跃动画（全量重绘或视图关闭时调用）。 */
	cancelAll(): void {
		for (const id of Array.from(this.active.keys())) this.cancel(id);
	}

	expand(id: string, childrenEl: HTMLElement, fromHeight?: number): void {
		const interruptedHeight = this.cancel(id);
		childrenEl.removeClass("is-collapsing");
		childrenEl.removeAttribute("aria-hidden");
		const targetHeight = childrenEl.scrollHeight;
		if (prefersReducedMotion(childrenEl) || typeof childrenEl.animate !== "function" || targetHeight <= 0) return;

		const startHeight = fromHeight ?? interruptedHeight ?? 0;
		const animation = childrenEl.animate(
			[
				{ height: `${startHeight}px`, minHeight: `${startHeight}px` },
				{ height: `${targetHeight}px`, minHeight: `${targetHeight}px` },
			],
			{ duration: TREE_ANIM_DURATION_MS, easing: TREE_EXPAND_EASING, fill: "forwards" },
		);
		this.track(id, animation, childrenEl, "expand", () => {
			animation.cancel();
		});
	}

	collapse(id: string, childrenEl: HTMLElement, onDone?: () => void): void {
		const interruptedHeight = this.cancel(id);
		childrenEl.addClass("is-collapsing");
		childrenEl.setAttribute("aria-hidden", "true");
		const startHeight = interruptedHeight ?? readVisualHeight(childrenEl) ?? childrenEl.scrollHeight;
		if (prefersReducedMotion(childrenEl) || typeof childrenEl.animate !== "function" || startHeight <= 0) {
			childrenEl.remove();
			onDone?.();
			return;
		}

		const animation = childrenEl.animate(
			[
				{ height: `${startHeight}px`, minHeight: `${startHeight}px` },
				{ height: "0px", minHeight: "0px" },
			],
			{ duration: TREE_ANIM_DURATION_MS, easing: TREE_COLLAPSE_EASING, fill: "forwards" },
		);
		this.track(id, animation, childrenEl, "collapse", () => {
			animation.cancel();
			childrenEl.remove();
			onDone?.();
		});
	}

	private track(
		id: string,
		animation: Animation,
		element: HTMLElement,
		mode: "expand" | "collapse",
		onFinished: () => void,
	): void {
		this.active.set(id, { animation, element, mode });
		element.addClass("is-animating");
		void animation.finished.then(
			() => {
				if (this.active.get(id)?.animation !== animation) return;
				this.active.delete(id);
				element.removeClass("is-animating");
				onFinished();
			},
			() => {
				if (this.active.get(id)?.animation !== animation) return;
				this.active.delete(id);
				element.removeClass("is-animating");
			},
		);
	}
}

function readVisualHeight(element: HTMLElement): number | null {
	const height = element.getBoundingClientRect?.().height;
	return typeof height === "number" && height > 0 ? height : null;
}

function prefersReducedMotion(element: HTMLElement): boolean {
	return element.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches ?? false;
}

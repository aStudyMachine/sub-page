import { describe, expect, it, vi } from "vitest";
import {
	BranchAnimator,
	TREE_ANIM_DURATION_MS,
	TREE_COLLAPSE_EASING,
	TREE_EXPAND_EASING,
} from "../../src/views/branchTransition";

interface MockChildrenEl {
	scrollHeight: number;
	classes: Set<string>;
	attrs: Record<string, string>;
	removed: boolean;
	height: number;
	ownerDocument: { defaultView: { matchMedia: ReturnType<typeof vi.fn> } };
	animateCalls: Array<{ keyframes: Keyframe[]; options: KeyframeAnimationOptions }>;
	lastAnimation: {
		cancel: ReturnType<typeof vi.fn>;
		resolve: () => void;
		reject: () => void;
	} | null;
	addClass(cls: string): void;
	removeClass(cls: string): void;
	setAttribute(name: string, value: string): void;
	removeAttribute(name: string): void;
	remove(): void;
	getBoundingClientRect(): { height: number };
	animate(keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation;
}

function createMockChildren(scrollHeight = 120, reducedMotion = false): MockChildrenEl {
	const el: MockChildrenEl = {
		scrollHeight,
		classes: new Set(),
		attrs: {},
		removed: false,
		height: scrollHeight,
		ownerDocument: { defaultView: { matchMedia: vi.fn(() => ({ matches: reducedMotion })) } },
		animateCalls: [],
		lastAnimation: null,
		addClass: (cls) => { el.classes.add(cls); },
		removeClass: (cls) => { el.classes.delete(cls); },
		setAttribute: (name, value) => { el.attrs[name] = value; },
		removeAttribute: (name) => { delete el.attrs[name]; },
		remove: () => { el.removed = true; },
		getBoundingClientRect: () => ({ height: el.height }),
		animate: (keyframes, options) => {
			el.animateCalls.push({ keyframes, options });
			let resolve!: () => void;
			let reject!: () => void;
			const finished = new Promise<Animation>((res, rej) => {
				resolve = () => res(animation);
				reject = () => rej(new Error("aborted"));
			});
			const cancel = vi.fn(() => reject());
			const animation = { cancel, finished } as unknown as Animation;
			el.lastAnimation = { cancel, resolve, reject };
			return animation;
		},
	};
	return el;
}

describe("BranchAnimator", () => {
	it("展开分支时以 0 -> scrollHeight 播放原生曲线并在完成后解除裁切", async () => {
		const animator = new BranchAnimator();
		const el = createMockChildren(160);

		animator.expand("jvm", el as unknown as HTMLElement);

		expect(el.classes.has("is-animating")).toBe(true);
		expect(el.animateCalls).toHaveLength(1);
		expect(el.animateCalls[0].keyframes).toEqual([
			{ height: "0px", minHeight: "0px" },
			{ height: "160px", minHeight: "160px" },
		]);
		expect(el.animateCalls[0].options).toEqual({
			duration: TREE_ANIM_DURATION_MS,
			easing: TREE_EXPAND_EASING,
			fill: "forwards",
		});

		el.lastAnimation!.resolve();
		await Promise.resolve();
		await Promise.resolve();
		expect(el.lastAnimation!.cancel).toHaveBeenCalledTimes(1);
		expect(el.classes.has("is-animating")).toBe(false);
	});

	it("折叠分支时标记 is-collapsing 并在动画完成后移除节点", async () => {
		const animator = new BranchAnimator();
		const el = createMockChildren(140);
		const onDone = vi.fn();

		animator.collapse("jvm", el as unknown as HTMLElement, onDone);

		expect(el.classes.has("is-collapsing")).toBe(true);
		expect(el.classes.has("is-animating")).toBe(true);
		expect(el.attrs["aria-hidden"]).toBe("true");
		expect(el.removed).toBe(false);
		expect(el.animateCalls[0].keyframes).toEqual([
			{ height: "140px", minHeight: "140px" },
			{ height: "0px", minHeight: "0px" },
		]);
		expect(el.animateCalls[0].options).toEqual({
			duration: TREE_ANIM_DURATION_MS,
			easing: TREE_COLLAPSE_EASING,
			fill: "forwards",
		});

		el.lastAnimation!.resolve();
		await Promise.resolve();
		await Promise.resolve();
		expect(el.removed).toBe(true);
		expect(el.classes.has("is-animating")).toBe(false);
		expect(onDone).toHaveBeenCalledTimes(1);
	});

	it("折叠中途再次展开时，从中断瞬间高度无缝衔接至目标高度且旧回调不再删节点", async () => {
		const animator = new BranchAnimator();
		const el = createMockChildren(180);

		animator.collapse("jvm", el as unknown as HTMLElement);
		const collapseAnim = el.lastAnimation!;
		el.height = 72;

		const fromHeight = animator.cancel("jvm") ?? 0;
		expect(fromHeight).toBe(72);
		expect(el.classes.has("is-animating")).toBe(false);
		animator.expand("jvm", el as unknown as HTMLElement, fromHeight);

		expect(el.classes.has("is-collapsing")).toBe(false);
		expect(el.attrs["aria-hidden"]).toBeUndefined();
		expect(el.animateCalls[1].keyframes[0]).toEqual({ height: "72px", minHeight: "72px" });
		expect(el.animateCalls[1].keyframes[1]).toEqual({ height: "180px", minHeight: "180px" });

		collapseAnim.resolve();
		await Promise.resolve();
		await Promise.resolve();
		expect(el.removed).toBe(false);
		expect(el.classes.has("is-animating")).toBe(true);

		el.lastAnimation!.resolve();
		await Promise.resolve();
		expect(el.classes.has("is-animating")).toBe(false);
	});

	it("动画被外部取消后解除裁切", async () => {
		const animator = new BranchAnimator();
		const el = createMockChildren();

		animator.expand("jvm", el as unknown as HTMLElement);
		el.lastAnimation!.reject();
		await Promise.resolve();

		expect(el.classes.has("is-animating")).toBe(false);
		expect(animator.cancel("jvm")).toBeNull();
	});

	it("prefers-reduced-motion 开启时跳过动画并立即完成收起", () => {
		const animator = new BranchAnimator();
		const el = createMockChildren(100, true);

		animator.expand("jvm", el as unknown as HTMLElement);
		expect(el.animateCalls).toHaveLength(0);
		expect(el.classes.has("is-animating")).toBe(false);

		animator.collapse("jvm", el as unknown as HTMLElement);
		expect(el.animateCalls).toHaveLength(0);
		expect(el.removed).toBe(true);
		expect(el.ownerDocument.defaultView.matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
	});
});

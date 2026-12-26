import type { App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { hintSeen, markHintSeen } from "../../src/hints";

describe("一次性提示标记", () => {
	it("按插件前缀读写标记", () => {
		const storage = new Map<string, unknown>();
		const app = {
			loadLocalStorage: (key: string) => storage.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => { storage.set(key, value); },
		} as unknown as App;

		expect(hintSeen(app, "welcome")).toBe(false);
		markHintSeen(app, "welcome");
		expect(storage.get("sub-page:hint:welcome")).toBe(true);
		expect(hintSeen(app, "welcome")).toBe(true);
	});

	it("localStorage 读取抛错时当作未提示", () => {
		const app = {
			loadLocalStorage: vi.fn(() => { throw new Error("storage disabled"); }),
		} as unknown as App;
		expect(hintSeen(app, "welcome")).toBe(false);
	});

	it("localStorage 写入抛错时静默返回", () => {
		const app = {
			saveLocalStorage: vi.fn(() => { throw new Error("quota exceeded"); }),
		} as unknown as App;
		expect(() => markHintSeen(app, "welcome")).not.toThrow();
		expect(app.saveLocalStorage).toHaveBeenCalledWith("sub-page:hint:welcome", true);
	});
});

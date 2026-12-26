import type { App } from "obsidian";

/**
 * 一次性提示标记。
 *
 * 存在 localStorage 而不是 data.json：这些不是用户配置，写进 data.json 会被
 * 「恢复默认设置」清掉，然后又弹一遍。localStorage 按插件 id 隔离，正好是
 * 「这台机器上这个库」的粒度。
 */
const PREFIX = "sub-page:hint:";

export function hintSeen(app: App, key: string): boolean {
	// localStorage 在受限环境或被宿主禁用时会抛错；读不出来就当成还没提示过。
	try {
		return app.loadLocalStorage(PREFIX + key) === true;
	} catch {
		return false;
	}
}

export function markHintSeen(app: App, key: string): void {
	// 记不上只会导致下次再提示一次，不打断当前渲染或打开流程。
	try {
		app.saveLocalStorage(PREFIX + key, true);
	} catch {
		// 忽略 localStorage 写入异常。
	}
}

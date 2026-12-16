import assert from "node:assert/strict";

import { clickElement, waitFor } from "../lib/dom.mjs";
import { menu, tree } from "../lib/page.mjs";

export const slug = "tab-reveal";
export const name = "标签页右键定位到页面树";
export const items = "标签页右键定位";

const TARGET = "Java/jvm/堆内存.md";

export async function run(ctx) {
  const page = ctx.page;
  const view = tree(page);

  // 打开一个嵌套的笔记，让它成为当前活动的文件标签页。
  // 宿主只给「当前活动的文件标签页」发 file-menu，后台标签页右键拿不到文件相关条目。
  await page.ev(`(async () => {
    const file = window.app.vault.getAbstractFileByPath(${JSON.stringify(TARGET)});
    if (!file) return 'missing';
    await window.app.workspace.openLinkText(file.path, '', true);
    return file.path;
  })()`);
  await waitFor(() => page.ev(`window.app.workspace.getActiveFile()?.path === ${JSON.stringify(TARGET)}`), {
    label: "目标笔记 打开为活动笔记",
  });

  // 先把树收起来：定位要能自己把祖先链展开，否则这条断言测不到定位。
  await page.ev(`window.app.commands.executeCommandById('sub-page:collapse-all')`);
  await waitFor(async () => (await view.expanded()).length === 0, { label: "树先折叠起来" });

  // 右键当前文件标签页，宿主菜单里应该多出定位条目。
  await clickElement(
    page,
    `[...document.querySelectorAll('.workspace-tab-header')].find((el) => el.dataset.type === 'markdown' && el.classList.contains('is-active'))`,
    "right",
    "当前文件标签页",
  );
  const hostMenu = menu(page);
  await hostMenu.waitOpen();
  const items = await hostMenu.items();
  assert.ok(
    items.some((text) => text.includes("在子页面面板中定位当前文件")),
    `标签页菜单里应该有定位条目，实际：${items.join(" / ")}`,
  );

  await hostMenu.click("在子页面面板中定位当前文件");

  // 落点信号：目标行被短暂高亮，焦点环也在这一行。
  await waitFor(
    () => page.ev(`!!document.querySelector('.sp-row.is-revealed[data-id="${TARGET}"]')`),
    { label: "目标行被高亮" },
  );
  assert.deepEqual(await view.focused(), [TARGET], "焦点环应该落在目标行");

  // 祖先链要自己展开：Java 与 jvm 两层都在。
  const expanded = await view.expanded();
  assert.ok(expanded.includes("Java"), `Java 应该被展开，实际展开：${expanded.join(" / ")}`);
  assert.ok(expanded.includes("Java/jvm"), `Java/jvm 应该被展开，实际展开：${expanded.join(" / ")}`);
}

import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { openFromAllByKey } from "./all";
import { createDataFolder, dismissChatSetup, frontMind, launchApp, removeDataFolder, slideToHandle } from "./app";
import { seedKeyNote } from "./editorKeyHelpers";

test("select a whole list through the handle and arrow keys", async ({}, info) => {
  test.setTimeout(120_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const rows: unknown[] = [];
  try {
    await dismissChatSetup(window);
    const id = await seedKeyNote(window, sources);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toContainText("Bullet next.");
    const read = () => editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      const selection = note.state.selection;
      let list: { from: number; to: number } | null = null;
      note.state.doc.descendants((node, pos) => {
        if (node.attrs.id === "bullets") list = { from: pos, to: pos + node.nodeSize };
      });
      return { selection: selection.toJSON(), from: selection.from, to: selection.to, list };
    });
    const list = editor.locator('ul[data-id="bullets"]');
    await list.scrollIntoViewIfNeeded();
    const handle = await slideToHandle(window, list);
    await handle.click();
    rows.push({ route: "handle click", ...(await read()) });
    await window.keyboard.press("Escape");
    rows.push({ route: "handle escape", ...(await read()) });
    for (const route of ["above-down", "first-down", "last-up", "above-right"] as const) {
      const line = route.startsWith("above") ? editor.locator('h2[data-id="heading"]') : editor.locator(`p[data-id="${route === "first-down" ? "bullet-one" : "bullet-two"}"]`);
      await line.click();
      await window.keyboard.press(route === "first-down" ? "Home" : "End");
      rows.push({ route, key: "start", ...(await read()) });
      const key = route === "last-up" ? "Shift+ArrowUp" : route === "above-right" ? "ArrowRight" : "Shift+ArrowDown";
      for (let step = 1; step <= 8; step++) {
        await window.keyboard.press(key);
        rows.push({ route, key, step, ...(await read()) });
      }
    }
    await info.attach("list-routes", { body: JSON.stringify(rows), contentType: "application/json" });
  } finally {
    await app.close();
    await removeDataFolder(data);
    await removeDataFolder(home);
    await removeDataFolder(sources);
  }
});

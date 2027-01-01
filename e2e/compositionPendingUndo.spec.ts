import { realpath } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { openFromAllByKey } from "./all";
import { createDataFolder, dismissChatSetup, frontMind, launchApp, removeDataFolder } from "./app";
import { readContent, seedKeyNote } from "./editorKeyHelpers";

async function saved(window: Page, id: string) {
  const editor = frontMind(window).getByTestId("mind-editor");
  await expect.poll(async () => {
    const content = await readContent(window, id);
    return editor.evaluate((dom, json) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      return note.schema.nodeFromJSON(json).eq(note.state.doc);
    }, content);
  }, { timeout: 5000 }).toBe(true);
  const content = await readContent(window, id);
  return editor.evaluate((dom, json) => (dom as unknown as { editor: Editor }).editor.schema.nodeFromJSON(json).toJSON(), content);
}

function words(node: JSONContent): string {
  return (node.text ?? "") + (node.content ?? []).map(words).join("");
}

function differences(before: JSONContent, after: JSONContent) {
  const current = after.content ?? [];
  return (before.content ?? []).flatMap((block) => {
    const id = block.attrs?.id;
    const found = current.find((item) => id && item.attrs?.id === id);
    if (JSON.stringify(found) === JSON.stringify(block)) return [];
    return [{ id: String(id ?? block.type), missing: !found, before: words(block), after: found ? words(found) : null }];
  });
}

for (const piece of ["pending-figure", "pending-picture"] as const)
  test(`all Undo after ${piece}`, async ({}, info) => {
    test.setTimeout(120_000);
    const data = await createDataFolder();
    const home = await realpath(await createDataFolder());
    const sources = await realpath(await createDataFolder());
    const { app, window } = await launchApp(data, { home });
    try {
      await dismissChatSetup(window);
      const id = await seedKeyNote(window, sources);
      await openFromAllByKey(window, `mind:${id}`);
      const editor = frontMind(window).getByTestId("mind-editor");
      await expect(editor).toContainText("Tail two.");
      await editor.locator('p[data-id="rewrite-before"]').click();
      await window.keyboard.press("End");
      const target = piece === "pending-figure"
        ? editor.locator('p[data-id="figure-pending-line"]').getByTestId("calculated-figure")
        : editor.getByTestId("mind-picture").last();
      await target.click();
      const selected = await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        return note.state.selection.toJSON();
      });
      expect(selected.type).toBe("node");
      const before = await saved(window, id);
      await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        const plugin = note.state.plugins.find((item) => (item as unknown as { key: string }).key === "y-undo$");
        const state = plugin?.getState(note.state) as { undoManager?: { clear(): void; stopCapturing(): void } } | undefined;
        if (!state?.undoManager) throw new Error("No undo manager");
        state.undoManager.clear();
        state.undoManager.stopCapturing();
      });
      const cdp = await window.context().newCDPSession(window);
      for (const text of ["c", "ch", "chao", "chaoxi"]) {
        await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await window.waitForTimeout(300);
      }
      await window.waitForTimeout(1000);
      await cdp.send("Input.insertText", { text: "潮汐" });
      await cdp.detach();
      const after = await saved(window, id);
      const stack = () => editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        const plugin = note.state.plugins.find((item) => (item as unknown as { key: string }).key === "y-undo$");
        const state = plugin?.getState(note.state) as { undoManager?: { undoStack: unknown[] } } | undefined;
        if (!state?.undoManager) throw new Error("No undo manager");
        return state.undoManager.undoStack.length;
      });
      const history: { press: number; remaining: number; differences: ReturnType<typeof differences> }[] = [];
      let count = 0;
      let current = after;
      while (count < 20 && await stack() > 0) {
        await window.keyboard.press("ControlOrMeta+z");
        await window.waitForTimeout(250);
        count++;
        current = await saved(window, id);
        history.push({ press: count, remaining: await stack(), differences: differences(before, current) });
      }
      const left = await stack();
      await window.evaluate(async (mindId) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const layout = await core.getLayout("main");
        for (const group of layout.groups) for (const tab of group.tabs)
          if (tab.item.kind === "mind" && tab.item.mindId === mindId)
            await core.changeLayout("main", { type: "close", tabId: tab.id });
      }, id);
      await openFromAllByKey(window, `mind:${id}`);
      const reopened = await saved(window, id);
      const result = { piece, selected, count, left, after: differences(before, after), history, final: differences(before, current), reopened: differences(before, reopened) };
      await info.attach("pending-undo", { body: JSON.stringify(result), contentType: "application/json" });
      expect(result.final.length).toBe(0);
      expect(result.reopened.length).toBe(0);
    } finally {
      await app.close();
      await removeDataFolder(data);
      await removeDataFolder(home);
      await removeDataFolder(sources);
    }
  });

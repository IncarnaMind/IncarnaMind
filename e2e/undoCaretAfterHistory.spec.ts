import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { openFromAllByKey } from "./all";
import { createDataFolder, dismissChatSetup, frontMind, launchApp, removeDataFolder } from "./app";
import { readContent, seedKeyNote } from "./audit/editorKeyHelpers";

test("Redo of Enter keeps the caret in the new paragraph beside a hidden original", async ({
  browserName: _browserName,
}, info) => {
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const trace: unknown[] = [];
  try {
    await dismissChatSetup(window);
    const id = await seedKeyNote(window, sources);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor.locator('p[data-id="removed"]')).toBeVisible();
    const snapshot = async (step: string) => {
      const state = await editor.evaluate((dom) => {
        const editor = (dom as unknown as { editor: Editor }).editor;
        const plugins = editor.state.plugins;
        const undo = plugins.find(
          (plugin) => (plugin as unknown as { key: string }).key === "y-undo$",
        );
        const sync = plugins.find(
          (plugin) => (plugin as unknown as { key: string }).key === "y-sync$",
        );
        const manager = undo?.getState(editor.state)?.undoManager;
        const binding = sync?.getState(editor.state)?.binding;
        if (!manager || !binding) throw new Error("The Note has no collaboration history.");
        const stack = (items: typeof manager.undoStack) =>
          items.map((item: { meta: Map<unknown, unknown> }) => item.meta.get(binding.type));
        const selection = editor.state.selection;
        const blocks = binding.type
          .toArray()
          .map(
            (block: {
              getAttribute(name: string): unknown;
              _item?: { id: unknown; deleted: boolean };
            }) => ({
              id: block.getAttribute("id"),
              item: block._item?.id ?? null,
              deleted: block._item?.deleted ?? null,
            }),
          );
        const events = (dom as unknown as { historyEvents?: unknown[] }).historyEvents ?? [];
        return {
          selection: {
            from: selection.from,
            to: selection.to,
            parent: selection.$head.parent.type.name,
            text: selection.$head.parent.textContent,
          },
          undo: stack(manager.undoStack),
          redo: stack(manager.redoStack),
          blocks,
          events,
        };
      });
      trace.push({ step, ...state });
      return state;
    };
    await editor.evaluate((dom) => {
      const editor = (dom as unknown as { editor: Editor }).editor;
      const plugin = editor.state.plugins.find(
        (entry) => (entry as unknown as { key: string }).key === "y-undo$",
      );
      const manager = plugin?.getState(editor.state)?.undoManager;
      const sync = editor.state.plugins.find(
        (entry) => (entry as unknown as { key: string }).key === "y-sync$",
      );
      const binding = sync?.getState(editor.state)?.binding;
      if (!manager || !binding) throw new Error("The Note has no collaboration history.");
      manager.clear();
      const events: unknown[] = [];
      (dom as unknown as { historyEvents: unknown[] }).historyEvents = events;
      manager.on(
        "stack-item-added",
        (event: { type: string; stackItem: { meta: Map<unknown, unknown> } }) => {
          events.push({
            kind: "added",
            type: event.type,
            selection: editor.state.selection.from,
            saved: event.stackItem.meta.get(binding.type),
          });
        },
      );
      editor.on("transaction", ({ transaction }) => {
        events.push({
          kind: "transaction",
          changed: transaction.docChanged,
          selection: transaction.selection.from,
          meta: Object.keys((transaction as unknown as { meta: Record<string, unknown> }).meta),
        });
      });
    });
    await editor.locator('p[data-id="removed"]').click();
    await window.keyboard.press("End");
    await snapshot("before Enter");
    await window.keyboard.press("Enter");
    await window.waitForTimeout(300);
    await snapshot("after Enter");
    await window.keyboard.press("ControlOrMeta+z");
    await window.waitForTimeout(300);
    await snapshot("after Undo");
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await window.waitForTimeout(300);
    const redone = await snapshot("after Redo");
    expect(redone.selection).toMatchObject({ parent: "paragraph", text: "" });
    await window.keyboard.type("x");
    await expect
      .poll(async () => {
        const doc = (await readContent(window, id)) as {
          content?: { type: string; attrs?: { id?: string }; content?: { text?: string }[] }[];
        };
        const blocks = doc.content ?? [];
        const removed = blocks.findIndex((block) => block.attrs?.id === "removed");
        return blocks[removed + 1]?.content?.map((node) => node.text ?? "").join("");
      })
      .toBe("x");
  } finally {
    await info.attach("history-selection-trace", {
      body: JSON.stringify(trace),
      contentType: "application/json",
    });
    await app.close();
    for (const folder of [data, home, sources]) await removeDataFolder(folder);
  }
});

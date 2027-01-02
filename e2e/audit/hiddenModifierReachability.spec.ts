import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { openFromAllByKey } from "../all";
import { createDataFolder, dismissChatSetup, frontMind, launchApp, removeDataFolder } from "../app";
import { readContent, reset, seedKeyNote, stateOf } from "./editorKeyHelpers";

test("modified Backspace beside a hidden original", async ({ browserName: _browserName }, info) => {
  test.setTimeout(180_000);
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
    const original = await stateOf(window, id);
    const expected = await editor.evaluate((dom) =>
      (dom as unknown as { editor: Editor }).editor.getJSON(),
    );
    for (const place of [
      { id: "rewrite", original: "Original paragraph stays.", pictures: false },
      { id: "folded-heading", original: "Earlier heading", pictures: true },
    ]) {
      await reset(window, id, original, expected);
      const line = editor.locator(`[data-id="${place.id}"]`);
      const visible = line.locator("ins.proposal-insert").first();
      await expect(visible).toBeVisible();
      await expect(line.locator("del.proposal-delete").first()).toBeHidden();
      await visible.scrollIntoViewIfNeeded();
      const box = await visible.boundingBox();
      if (!box) throw new Error(`The replacement in ${place.id} has no box.`);
      await window.mouse.click(box.x + 1, box.y + box.height / 2);
      await window.waitForTimeout(300);
      const selection = await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        const page = dom.ownerDocument.getSelection();
        return {
          editor: note.state.selection.toJSON(),
          parent: note.state.selection.$head.parent.attrs.id,
          focus: note.view.hasFocus(),
          page: page?.anchorNode ? note.view.posAtDOM(page.anchorNode, page.anchorOffset) : null,
        };
      });
      expect(selection.focus, place.id).toBe(true);
      expect(selection.parent, place.id).toBe(place.id);
      const before = await readContent(window, id);
      await window.keyboard.press(
        process.platform === "darwin" ? "Alt+Backspace" : "Control+Backspace",
      );
      await window.waitForTimeout(400);
      const after = await readContent(window, id);
      await window.keyboard.press("ControlOrMeta+z");
      await window.waitForTimeout(400);
      const undone = await readContent(window, id);
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await window.waitForTimeout(400);
      const redone = await readContent(window, id);
      rows.push({ place: place.id, selection, before, after, undone, redone });
      expect.soft(JSON.stringify(after), place.id).toContain(place.original);
      if (place.pictures) {
        expect.soft(JSON.stringify(after), place.id).toContain('"id":"picture-old"');
        expect.soft(JSON.stringify(after), place.id).toContain('"id":"picture-new"');
      }
      const normalize = (json: unknown) =>
        editor.evaluate((dom, content) => {
          const note = (dom as unknown as { editor: Editor }).editor;
          return note.schema.nodeFromJSON(content).toJSON();
        }, json);
      expect.soft(await normalize(undone), `Undo ${place.id}`).toEqual(await normalize(before));
      expect.soft(await normalize(redone), `Redo ${place.id}`).toEqual(await normalize(after));
    }
  } finally {
    await info.attach("modifier-clicks", {
      body: JSON.stringify(rows),
      contentType: "application/json",
    });
    await app.close();
    for (const folder of [data, home, sources]) await removeDataFolder(folder);
  }
});

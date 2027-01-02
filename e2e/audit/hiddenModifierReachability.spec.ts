import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { openFromAllByKey } from "../all";
import { createDataFolder, dismissChatSetup, frontMind, launchApp, removeDataFolder } from "../app";
import { savedCompositionNote } from "../compositionTestHelpers";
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
    await editor.evaluate((dom) => {
      const page = dom as unknown as { editor: Editor; deleteEvents: unknown[] };
      page.deleteEvents = [];
      for (const type of ["keydown", "beforeinput", "input"]) {
        dom.addEventListener(
          type,
          (event) => {
            const input = event as InputEvent;
            const key = event as KeyboardEvent;
            const ranges = input.getTargetRanges?.().map((range) => ({
              from: page.editor.view.posAtDOM(range.startContainer, range.startOffset),
              to: page.editor.view.posAtDOM(range.endContainer, range.endOffset),
            }));
            const row = {
              type,
              key: key.key,
              inputType: input.inputType,
              selection: page.editor.state.selection.toJSON(),
              ranges,
              prevented: false,
            };
            page.deleteEvents.push(row);
            queueMicrotask(() => {
              row.prevented = event.defaultPrevented;
            });
          },
          true,
        );
      }
      page.editor.on("transaction", ({ transaction }) => {
        if (transaction.docChanged)
          page.deleteEvents.push({
            type: "transaction",
            meta: Object.keys((transaction as unknown as { meta: Record<string, unknown> }).meta),
            steps: transaction.steps.map((step) => step.toJSON()),
          });
      });
    });
    for (const place of [
      {
        id: "rewrite",
        original: "Original paragraph stays.",
        replacement: "Replacement paragraph shows.",
        pictures: false,
      },
      {
        id: "folded-heading",
        original: "Earlier heading",
        replacement: "Current heading",
        pictures: true,
      },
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
          offset: note.state.selection.$head.parentOffset,
          focus: note.view.hasFocus(),
          page: page?.anchorNode ? note.view.posAtDOM(page.anchorNode, page.anchorOffset) : null,
        };
      });
      rows.push({ place: place.id, phase: "clicked", selection });
      expect.soft(selection.focus, place.id).toBe(true);
      expect.soft(selection.parent, place.id).toBe(place.id);
      expect.soft(selection.offset, place.id).toBe(place.original.length);
      if (
        !selection.focus ||
        selection.parent !== place.id ||
        selection.offset !== place.original.length
      )
        continue;
      const before = await readContent(window, id);
      await editor.evaluate((dom) => {
        (dom as unknown as { deleteEvents: unknown[] }).deleteEvents = [];
      });
      await window.keyboard.press(
        process.platform === "darwin" ? "Alt+Backspace" : "Control+Backspace",
      );
      await window.waitForTimeout(400);
      await savedCompositionNote(window, id);
      const after = await readContent(window, id);
      const events = await editor.evaluate(
        (dom) => (dom as unknown as { deleteEvents: unknown[] }).deleteEvents,
      );
      await window.keyboard.press("ControlOrMeta+z");
      await window.waitForTimeout(400);
      await savedCompositionNote(window, id);
      const undone = await readContent(window, id);
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await window.waitForTimeout(400);
      await savedCompositionNote(window, id);
      const redone = await readContent(window, id);
      rows.push({ place: place.id, selection, before, after, undone, redone, events });
      expect.soft(JSON.stringify(after), place.id).toContain(place.original);
      expect.soft(JSON.stringify(after), place.id).toContain(place.replacement);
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
    for (const action of ["Backspace", "letter"] as const) {
      await reset(window, id, original, expected);
      await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        const undo = note.state.plugins.find(
          (plugin) => (plugin as unknown as { key: string }).key === "y-undo$",
        );
        undo?.getState(note.state)?.undoManager.clear();
      });
      const beforeLine = editor.locator('p[data-id="rewrite-before"]');
      const replacement = editor.locator('p[data-id="rewrite"] ins.proposal-insert').first();
      await replacement.scrollIntoViewIfNeeded();
      const point = async (target: typeof beforeLine, offset: number) =>
        target.evaluate((element, at) => {
          const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          const text = walker.nextNode();
          if (!text || text.textContent === null || text.textContent.length <= at)
            throw new Error("The selectable text is missing.");
          const range = element.ownerDocument.createRange();
          range.setStart(text, at);
          range.setEnd(text, at + 1);
          const box = range.getBoundingClientRect();
          return { x: box.left + 0.5, y: box.top + box.height / 2 };
        }, offset);
      const start = await point(beforeLine, 1);
      const end = await point(replacement, 4);
      await window.mouse.move(start.x, start.y);
      await window.mouse.down();
      await window.mouse.move(end.x, end.y, { steps: 10 });
      await window.mouse.up();
      await window.waitForTimeout(300);
      const selection = await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        return {
          ...note.state.selection.toJSON(),
          fromBlock: note.state.selection.$from.parent.attrs.id,
          toBlock: note.state.selection.$to.parent.attrs.id,
        };
      });
      rows.push({ phase: "dragged", action, selection });
      expect.soft(selection.fromBlock, action).toBe("rewrite-before");
      expect.soft(selection.toBlock, action).toBe("rewrite");
      if (selection.fromBlock !== "rewrite-before" || selection.toBlock !== "rewrite") continue;
      const before = await readContent(window, id);
      if (action === "letter") await window.keyboard.type("x");
      else await window.keyboard.press(action);
      await window.waitForTimeout(400);
      await savedCompositionNote(window, id);
      const after = await readContent(window, id);
      await window.keyboard.press("ControlOrMeta+z");
      await window.waitForTimeout(400);
      await savedCompositionNote(window, id);
      const undone = await readContent(window, id);
      rows.push({ place: "partial-selection", action, selection, before, after, undone });
      const blocks =
        (after as { content?: { attrs?: { id?: string }; content?: { text?: string }[] }[] })
          .content ?? [];
      const first = blocks.find((block) => block.attrs?.id === "rewrite-before");
      const second = blocks.find((block) => block.attrs?.id === "rewrite");
      expect.soft(first, action).toBeDefined();
      expect.soft(second, action).toBeDefined();
      expect.soft(JSON.stringify(after), action).toContain("Original paragraph stays.");
      expect.soft(JSON.stringify(after), action).not.toContain("Before rewrite.");
      expect.soft(JSON.stringify(after), action).not.toContain("Replacement paragraph shows.");
      expect
        .soft(first?.content?.map((run) => run.text ?? "").join(""), action)
        .toBe(action === "letter" ? "Bx" : "B");
      const normalize = (json: unknown) =>
        editor.evaluate(
          (dom, content) =>
            (dom as unknown as { editor: Editor }).editor.schema.nodeFromJSON(content).toJSON(),
          json,
        );
      expect.soft(await normalize(undone), `Undo ${action}`).toEqual(await normalize(before));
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

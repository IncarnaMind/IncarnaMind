import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { type CoreBridge, MIND_CONTENT_FIELD } from "../src/core/api";
import { openFromAllByKey } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
} from "./app";
import { makeNote } from "./stress/walkEngine";

async function saved(window: Page, id: string) {
  const bytes = await window.evaluate(async (mindId) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const opened = await core.openMind(mindId);
    await core.closeMind(mindId);
    return Array.from(opened.state);
  }, id);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(bytes));
    const json = yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(MIND_CONTENT_FIELD));
    return frontMind(window)
      .getByTestId("mind-editor")
      .evaluate((dom, value) => {
        const editor = (dom as unknown as { editor: Editor }).editor;
        return editor.schema.nodeFromJSON(value).toJSON();
      }, json);
  } finally {
    doc.destroy();
  }
}

for (const kind of ["chip-text", "all"] as const)
  test(`record composition over ${kind}`, async ({ browserName: _browserName }, info) => {
    test.setTimeout(150_000);
    const data = await createDataFolder();
    const home = await realpath(await createDataFolder());
    const sources = await realpath(await createDataFolder());
    const { app, window } = await launchApp(data, { home });
    try {
      await dismissChatSetup(window);
      await writeFile(join(sources, "Tides.md"), "# Tides\n\nMade-up tides.\n");
      await addDocuments(window, [join(sources, "Tides.md")]);
      await expectReadyDocuments(window, 1);
      const documentId = await window.evaluate(async () => {
        const docs = await (
          globalThis as unknown as { incarnamind: CoreBridge }
        ).incarnamind.listDocuments();
        if (!docs[0]) throw new Error("The Document is missing.");
        return docs[0].id;
      });
      const paragraph = (id: string, text: string) => mindNode("paragraph", { id }, [text]);
      const id = await makeNote(window, `Input ${kind}`, [
        paragraph("before-one", "First guard."),
        paragraph("before-two", "Second guard."),
        mindNode("paragraph", { id: "line" }, [
          "Document ",
          mindNode("documentChip", { documentId, name: "Tides" }),
          " end.",
        ]),
        paragraph("after-one", "Third guard."),
        paragraph("after-two", "Fourth guard."),
      ]);
      await openFromAllByKey(window, `mind:${id}`);
      const editor = frontMind(window).getByTestId("mind-editor");
      await expect(editor).toContainText("Fourth guard.");
      await editor.locator('p[data-id="line"]').click({ position: { x: 15, y: 8 } });
      if (kind === "all") await window.keyboard.press("ControlOrMeta+a");
      else {
        await window.keyboard.press("Home");
        for (let step = 0; step < 7; step++) await window.keyboard.press("ArrowRight");
        for (let step = 0; step < 5; step++) await window.keyboard.press("Shift+ArrowRight");
      }
      const selection = await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        let chip = -1;
        note.state.doc.descendants((node, pos) => {
          if (node.type.name === "documentChip") chip = pos;
        });
        const current = note.state.selection;
        return { ...current.toJSON(), from: current.from, to: current.to, chip };
      });
      if (kind === "chip-text") {
        expect(selection.type).toBe("text");
        expect(selection.from).toBeLessThan(selection.chip);
        expect(selection.to).toBeGreaterThan(selection.chip + 1);
      }
      const before = await saved(window, id);
      const cdp = await window.context().newCDPSession(window);
      for (const text of ["c", "ch", "chao", "chaoxi"]) {
        await cdp.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
        await window.waitForTimeout(300);
      }
      await window.waitForTimeout(1000);
      await cdp.send("Input.insertText", { text: "潮汐" });
      await cdp.detach();
      await expect
        .poll(async () =>
          editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.view.composing),
        )
        .toBe(false);
      const after = await saved(window, id);
      await window.keyboard.press("ControlOrMeta+z");
      await window.waitForTimeout(500);
      const once = await saved(window, id);
      await window.keyboard.press("ControlOrMeta+z");
      await window.waitForTimeout(500);
      const twice = await saved(window, id);
      await info.attach("composition-text-result", {
        body: JSON.stringify({ kind, selection, before, after, once, twice }),
        contentType: "application/json",
      });
    } finally {
      await app.close();
      for (const folder of [data, home, sources]) await removeDataFolder(folder);
    }
  });

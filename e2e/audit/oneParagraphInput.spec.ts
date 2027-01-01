import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { type CoreBridge, MIND_CONTENT_FIELD, PROPOSAL_DELETE_MARK } from "../../src/core/api";
import { markKeyOf } from "../../src/shared/markKeys";
import { recordedTarget } from "../../src/shared/proposals";
import { openFromAllByKey } from "../all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  focusSettled,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
} from "../app";
import { makeNote, PICTURE } from "../stress/walkEngine";

async function reading(window: Page, id: string) {
  const state = await window.evaluate(async (mindId) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const opened = await core.openMind(mindId);
    await core.closeMind(mindId);
    return Array.from(opened.state);
  }, id);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(state));
    const saved = yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(MIND_CONTENT_FIELD));
    return frontMind(window)
      .getByTestId("mind-editor")
      .evaluate((dom, content) => {
        const editor = (dom as unknown as { editor: Editor }).editor;
        return {
          saved: editor.schema.nodeFromJSON(content).toJSON(),
          editor: editor.getJSON(),
          screen: dom instanceof HTMLElement ? dom.innerText : (dom.textContent ?? ""),
          composing: editor.view.composing,
          selection: editor.state.selection.toJSON(),
        };
      }, saved);
  } finally {
    doc.destroy();
  }
}

test("direct input beside waiting words in one paragraph", async ({
  browserName: _browserName,
}, info) => {
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    const file = join(sources, "Tides.md");
    await writeFile(file, "# Tides\n\nA made-up tide.\n");
    await addDocuments(window, [file]);
    await expectReadyDocuments(window, 1);
    const documentId = await window.evaluate(async () => {
      const docs = await (
        globalThis as unknown as { incarnamind: CoreBridge }
      ).incarnamind.listDocuments();
      if (!docs[0]) throw new Error("The Document is missing.");
      return docs[0].id;
    });
    const waiting = new Y.XmlText();
    waiting.insert(0, "Old left.", {
      [markKeyOf(PROPOSAL_DELETE_MARK, "left")]: {
        id: "left",
        request: "request",
        target: recordedTarget("Old left."),
      },
    });
    const id = await makeNote(window, "Waiting alone", [
      mindNode("paragraph", { id: "line" }, [
        waiting,
        mindNode("documentChip", { documentId, name: "Tides" }),
        "After.",
      ]),
    ]);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await editor.getByTestId("document-chip").click();
    await focusSettled(window, editor);
    const before = await reading(window, id);
    expect(before.selection.type).toBe("node");
    expect(JSON.stringify(before.saved)).toContain("Old left.");
    const cdp = await window.context().newCDPSession(window);
    await cdp.send("Input.imeSetComposition", { text: "chao", selectionStart: 4, selectionEnd: 4 });
    await cdp.send("Input.insertText", { text: "潮汐" });
    await cdp.detach();
    await window.waitForTimeout(1000);
    const after = await reading(window, id);
    await window.keyboard.press("ControlOrMeta+z");
    await window.waitForTimeout(1000);
    const undo = await reading(window, id);
    const result = { before, after, undo };
    console.log("ONE_PARAGRAPH_MAIN", JSON.stringify(result));
    await info.attach("one-paragraph-main", {
      body: JSON.stringify(result),
      contentType: "application/json",
    });
  } finally {
    await app.close();
    for (const folder of [data, home, sources]) await removeDataFolder(folder);
  }
});

test("direct input on the only picture", async ({ browserName: _browserName }, info) => {
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    const id = await makeNote(window, "Only picture", [
      mindNode("picture", { id: "target", src: PICTURE, alt: "Picture" }),
    ]);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await editor.getByTestId("mind-picture").click();
    await focusSettled(window, editor);
    const before = await reading(window, id);
    expect(before.selection.type).toBe("node");
    const cdp = await window.context().newCDPSession(window);
    await cdp.send("Input.imeSetComposition", { text: "chao", selectionStart: 4, selectionEnd: 4 });
    await cdp.send("Input.insertText", { text: "潮汐" });
    await window.waitForTimeout(1000);
    const after = await reading(window, id);
    await window.keyboard.press("ControlOrMeta+z");
    await window.waitForTimeout(1000);
    const undo = await reading(window, id);
    await editor.getByTestId("mind-picture").click();
    await window.keyboard.press("ArrowRight");
    await cdp.send("Input.imeSetComposition", { text: "hai", selectionStart: 3, selectionEnd: 3 });
    await cdp.send("Input.insertText", { text: "海" });
    await cdp.detach();
    await window.waitForTimeout(1000);
    const next = await reading(window, id);
    const result = { before, after, undo, next };
    console.log("ONLY_PICTURE_MAIN", JSON.stringify(result));
    await info.attach("only-picture-main", {
      body: JSON.stringify(result),
      contentType: "application/json",
    });
  } finally {
    await app.close();
    for (const folder of [data, home]) await removeDataFolder(folder);
  }
});

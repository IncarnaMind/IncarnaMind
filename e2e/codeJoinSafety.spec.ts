import { realpath } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { type CoreBridge, MIND_CONTENT_FIELD } from "../src/core/api";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
} from "./app";
import { makeNote } from "./stress/walkEngine";

async function savedAsShown(window: Page, mindId: string) {
  const editor = frontMind(window).getByTestId("mind-editor");
  const read = async () => {
    const state = await window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const opened = await core.openMind(id);
      await core.closeMind(id);
      return Array.from(opened.state);
    }, mindId);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, new Uint8Array(state));
      return yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(MIND_CONTENT_FIELD));
    } finally {
      doc.destroy();
    }
  };
  await expect
    .poll(async () => {
      const content = await read();
      return editor.evaluate((dom, json) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        return note.schema.nodeFromJSON(json).eq(note.state.doc);
      }, content);
    })
    .toBe(true);
  return editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON());
}

for (const language of ["en", "zh-CN"] as const)
  for (const key of ["Backspace", "Delete"] as const)
    test(`${key} beside code keeps the inline formula (${language})`, async () => {
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    await setLanguage(window, language);
    const id = await makeNote(window, "Formula", [
      mindNode("codeBlock", { id: "code", language: "text" }, ["const tide = 3;"]),
      mindNode("paragraph", { id: "line" }, [
        "Formula ",
        mindNode("inlineMath", { latex: "a+b" }),
        " end.",
      ]),
    ]);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    const target = key === "Backspace" ? 'p[data-id="line"]' : '[data-id="code"]';
    const point = await editor.locator(target).first().evaluate((element, wanted) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const texts: Node[] = [];
      while (walker.nextNode()) texts.push(walker.currentNode);
      const text = wanted === "Backspace" ? texts[0] : texts.at(-1);
      if (!text) throw new Error("The formula line is missing.");
      const range = document.createRange();
      const offset = wanted === "Backspace" ? 0 : (text.textContent?.length ?? 1) - 1;
      range.setStart(text, offset);
      range.setEnd(text, offset + 1);
      const box = range.getBoundingClientRect();
      return { x: box.left + 1, y: box.top + box.height / 2 };
    }, key);
    await window.mouse.click(point.x, point.y);
    await window.keyboard.press(
      process.platform === "darwin"
        ? key === "Backspace" ? "Meta+ArrowLeft" : "Meta+ArrowRight"
        : key === "Backspace" ? "Home" : "End",
    );
    await expect
      .poll(() =>
        editor.evaluate((dom) => {
          const note = (dom as unknown as { editor: Editor }).editor;
          return {
            id: note.state.selection.$from.parent.attrs.id,
            offset: note.state.selection.$from.parentOffset,
          };
        }),
      )
      .toEqual(key === "Backspace" ? { id: "line", offset: 0 } : { id: "code", offset: 15 });
    const before = await savedAsShown(window, id);
    await window.keyboard.press(key);
    const after = await savedAsShown(window, id);
    expect.soft(after).toEqual(before);
    await expect.soft(editor.locator('[data-type="inline-math"]')).toHaveCount(1);
    await expect
      .poll(() =>
        editor.evaluate((dom) => {
          const note = (dom as unknown as { editor: Editor }).editor;
          return {
            id: note.state.selection.$from.parent.attrs.id,
            offset: note.state.selection.$from.parentOffset,
          };
        }),
      )
      .toEqual(key === "Backspace" ? { id: "code", offset: 15 } : { id: "line", offset: 0 });
    await window.keyboard.press("ControlOrMeta+z");
    expect(await savedAsShown(window, id)).toEqual(before);
  } finally {
    await app.close();
    await removeDataFolder(data);
    await removeDataFolder(home);
  }
});

test("answering a pending Block change keeps neighbouring words", async () => {
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    const id = await makeNote(window, "Change", [
      mindNode("paragraph", {
        id: "removed",
        proposal: { id: "change", request: "request", kind: "delete" },
      }, ["Old words."]),
      mindNode("paragraph", { id: "ordinary" }, ["User words."]),
    ]);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor.locator('p[data-id="removed"]')).toBeVisible();
    const ordinary = editor.locator('p[data-id="ordinary"]');
    await ordinary.click();
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
    await expect.poll(() => editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      return { id: note.state.selection.$from.parent.attrs.id, offset: note.state.selection.$from.parentOffset };
    })).toEqual({ id: "ordinary", offset: 0 });
    const before = await savedAsShown(window, id);
    await window.keyboard.press("Backspace");
    expect.soft(await savedAsShown(window, id)).toEqual(before);
    await runCommandNamed(window, "proposal.acceptAll", "command.proposal.acceptAll");
    await expect(editor).toContainText("User words.");
    expect(JSON.stringify(await savedAsShown(window, id))).toContain("User words.");
  } finally {
    await app.close();
    await removeDataFolder(data);
    await removeDataFolder(home);
  }
});

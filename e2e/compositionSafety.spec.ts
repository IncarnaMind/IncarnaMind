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
  focusSettled,
  frontMind,
  launchApp,
  mindNode,
  removeDataFolder,
  setLanguage,
} from "./app";
import { makeNote, PICTURE } from "./stress/walkEngine";

type Kind = "equation" | "table";

async function saved(window: Page, mindId: string) {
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
}

async function savedAsShown(window: Page, mindId: string) {
  const editor = frontMind(window).getByTestId("mind-editor");
  await expect
    .poll(async () => {
      const content = await saved(window, mindId);
      return editor.evaluate((dom, json) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        return note.schema.nodeFromJSON(json).eq(note.state.doc);
      }, content);
    })
    .toBe(true);
  return savedNormalized(window, mindId);
}

async function savedNormalized(window: Page, mindId: string) {
  const content = await saved(window, mindId);
  return frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom, json) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      return note.schema.nodeFromJSON(json).toJSON();
    }, content);
}

async function select(window: Page, kind: Kind): Promise<void> {
  const editor = frontMind(window).getByTestId("mind-editor");
  await editor.evaluate((dom, wanted) => {
    const note = (dom as unknown as { editor: Editor }).editor;
    let equation = -1;
    const cells: number[] = [];
    note.state.doc.descendants((node, at) => {
      if (node.type.name === "blockMath") equation = at;
      if (node.type.name === "tableCell") cells.push(at);
    });
    if (wanted === "equation") {
      if (equation < 0) throw new Error("The equation is missing.");
      note.commands.setNodeSelection(equation);
    } else {
      const first = cells[0];
      const last = cells.at(-1);
      if (first === undefined || last === undefined)
        throw new Error("The table cells are missing.");
      note.commands.setCellSelection({ anchorCell: first, headCell: last });
    }
    note.commands.focus();
  }, kind);
  await focusSettled(window, editor);
  expect(
    await editor.evaluate(
      (dom) => (dom as unknown as { editor: Editor }).editor.state.selection.empty,
    ),
  ).toBe(false);
}

async function composing(window: Page): Promise<boolean> {
  return frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((dom) => (dom as unknown as { editor: Editor }).editor.view.composing);
}

async function composition(window: Page, ending: "commit" | "cancel"): Promise<void> {
  const cdp = await window.context().newCDPSession(window);
  try {
    await cdp.send("Input.imeSetComposition", { text: "chao", selectionStart: 4, selectionEnd: 4 });
    if (ending === "commit") await cdp.send("Input.insertText", { text: "潮汐" });
    else {
      await window.keyboard.press("Escape");
      await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    }
  } finally {
    await cdp.detach();
  }
  await expect.poll(() => composing(window), { timeout: 3000 }).toBe(false);
}

for (const language of ["en", "zh-CN"] as const)
  for (const kind of ["equation", "table"] as const)
    for (const ending of ["commit", "cancel"] as const)
      test(`${ending} input over ${kind} leaves the Note usable (${language})`, async () => {
        test.setTimeout(150_000);
        const data = await createDataFolder();
        const home = await realpath(await createDataFolder());
        let running = await launchApp(data, { home });
        try {
          let { window } = running;
          await dismissChatSetup(window);
          await setLanguage(window, language);
          const paragraph = (id: string, text: string) => mindNode("paragraph", { id }, [text]);
          const target =
            kind === "equation"
              ? mindNode("blockMath", { id: "target", latex: "a+b" })
              : mindNode("table", { id: "target" }, [
                  mindNode("tableRow", {}, [
                    mindNode("tableCell", {}, [paragraph("first", "Cell one.")]),
                    mindNode("tableCell", {}, [paragraph("second", "Cell two.")]),
                  ]),
                ]);
          const id = await makeNote(window, `Input ${kind}`, [
            paragraph("before", "Before words."),
            target,
            paragraph("after", "After words."),
          ]);
          await openFromAllByKey(window, `mind:${id}`);
          await select(window, kind);
          const before = await savedAsShown(window, id);
          await composition(window, ending);
          await savedAsShown(window, id);
          await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => savedNormalized(window, id)).toEqual(before);
          const cdp = await window.context().newCDPSession(window);
          try {
            await cdp.send("Input.imeSetComposition", {
              text: "hai",
              selectionStart: 3,
              selectionEnd: 3,
            });
            await cdp.send("Input.insertText", { text: "海" });
          } finally {
            await cdp.detach();
          }
          await expect.poll(() => composing(window), { timeout: 3000 }).toBe(false);
          await expect(frontMind(window).getByTestId("mind-editor")).toContainText("海");
          await savedAsShown(window, id);
          await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => savedNormalized(window, id)).toEqual(before);
          await frontMind(window).getByTestId("mind-editor").getByText("After words.").click();
          await window.keyboard.press("End");
          await window.keyboard.type("x");
          await expect(frontMind(window).getByTestId("mind-editor")).toContainText("x");
          await savedAsShown(window, id);
          await window.keyboard.press("Backspace");
          await expect.poll(() => savedNormalized(window, id)).toEqual(before);
          await window.keyboard.type("x");
          await window.keyboard.press("ControlOrMeta+z");
          await expect.poll(() => savedNormalized(window, id)).toEqual(before);
          await running.app.close();
          running = await launchApp(data, { home });
          window = running.window;
          await dismissChatSetup(window);
          await openFromAllByKey(window, `mind:${id}`);
          await expect.poll(() => savedAsShown(window, id)).toEqual(before);
        } finally {
          await running.app.close();
          await removeDataFolder(data);
          await removeDataFolder(home);
        }
      });

test("composition after selecting a picture by Backspace keeps the Note", async ({}, info) => {
  test.setTimeout(120_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  try {
    await dismissChatSetup(window);
    const id = await makeNote(window, "Input after selection", [
      mindNode("paragraph", { id: "before" }, ["Before words."]),
      mindNode("picture", { id: "picture", src: PICTURE, alt: "Picture", width: 240, height: 120 }),
      mindNode("paragraph", { id: "after" }, ["After words."]),
    ]);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await editor.getByText("After words.", { exact: true }).click();
    await window.keyboard.press("Home");
    const before = await savedAsShown(window, id);
    await window.keyboard.press("Backspace");
    await expect.poll(() => editor.evaluate((dom) => {
      const selection = (dom as unknown as { editor: Editor }).editor.state.selection as { node?: { type: { name: string } } };
      return selection.node?.type.name ?? null;
    })).toBe("picture");
    const cdp = await window.context().newCDPSession(window);
    await cdp.send("Input.imeSetComposition", { text: "chao", selectionStart: 4, selectionEnd: 4 });
    await cdp.send("Input.insertText", { text: "潮汐" });
    await cdp.detach();
    const after = await savedAsShown(window, id);
    const isComposing = await composing(window);
    await window.keyboard.press("ControlOrMeta+z");
    const undone = await savedAsShown(window, id);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    const redone = await savedAsShown(window, id);
    const encoded = JSON.stringify(after);
    await info.attach("picture-input", { body: JSON.stringify({ before, after, undone, redone, isComposing }), contentType: "application/json" });
    expect(encoded.split("潮汐")).toHaveLength(2);
    expect(encoded).not.toContain("chao");
    expect(encoded.replace("潮汐", "")).toBe(JSON.stringify(before));
    expect(undone).toEqual(before);
    expect(redone).toEqual(after);
  } finally {
    await app.close();
    await removeDataFolder(data);
    await removeDataFolder(home);
  }
});

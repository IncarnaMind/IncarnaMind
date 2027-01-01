import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  frontMind,
  launchApp,
  removeDataFolder,
  setLanguage,
} from "./app";
import { reset, seedKeyNote, stateOf } from "./audit/editorKeyHelpers";
import { savedCompositionNote as saved } from "./compositionTestHelpers";

const inlinePlaces = [
  { name: "one chip", paragraph: "chip", prefix: "Document ", count: 1, type: "documentChip" },
  { name: "two chips", paragraph: "double-chips", prefix: "Pair ", count: 2, type: "documentChip" },
  {
    name: "footnote",
    paragraph: "footnote",
    prefix: "Footnote before",
    count: 1,
    type: "footnote",
  },
  { name: "figure", paragraph: "figure", prefix: "Figure ", count: 1, type: "calculatedFigure" },
] as const;

function composedInsteadOfLetter(note: JSONContent, paragraph: string): JSONContent {
  const copy = JSON.parse(JSON.stringify(note)) as JSONContent;
  const line = copy.content?.find((block) => block.attrs?.id === paragraph);
  if (!line) throw new Error("The selected line is missing.");
  const text = line.content?.find((child) => child.type === "text" && child.text?.includes("Q"));
  if (!text?.text) throw new Error("The typed letter is missing.");
  text.text = text.text.replace("Q", "潮汐");
  return copy;
}

test("composition over selected inline pieces", async ({ browserName: _browserName }, info) => {
  test.setTimeout(1_800_000);
  const data = await createDataFolder();
  const home = await realpath(await createDataFolder());
  const sources = await realpath(await createDataFolder());
  const { app, window } = await launchApp(data, { home });
  const problems: string[] = [];
  const records: unknown[] = [];
  try {
    await dismissChatSetup(window);
    const id = await seedKeyNote(window, sources, true);
    await openFromAllByKey(window, `mind:${id}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toContainText("Tail two.");
    const original = await stateOf(window, id);
    const editorBefore = await editor.evaluate((dom) =>
      (dom as unknown as { editor: Editor }).editor.getJSON(),
    );
    const cdp = await window.context().newCDPSession(window);
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const place of inlinePlaces)
        for (const input of ["keyboard", "direct"] as const)
          for (let attempt = 1; attempt <= 5; attempt++) {
            const label = `${language} ${place.name} ${input} ${attempt}`;
            try {
              await cdp.send("Input.imeSetComposition", {
                text: "",
                selectionStart: 0,
                selectionEnd: 0,
              });
              await window.keyboard.press("Escape");
              await reset(window, id, original, editorBefore);
              const choose = async () => {
                const line = editor.locator(`p[data-id="${place.paragraph}"]`);
                await line.scrollIntoViewIfNeeded();
                await line.click({ position: { x: 15, y: 8 } });
                await window.keyboard.press(
                  process.platform === "darwin" ? "Meta+ArrowLeft" : "Home",
                );
                for (let step = 0; step < place.prefix.length; step++)
                  await window.keyboard.press("ArrowRight");
                for (let step = 0; step < place.count; step++)
                  await window.keyboard.press("Shift+ArrowRight");
                await focusSettled(window, editor);
                return editor.evaluate((dom) => {
                  const note = (dom as unknown as { editor: Editor }).editor;
                  const selection = note.state.selection;
                  const pieces: string[] = [];
                  let text = false;
                  note.state.doc.nodesBetween(selection.from, selection.to, (node) => {
                    if (node.isText) text = true;
                    else if (node.isInline && node.isAtom) {
                      pieces.push(node.type.name);
                      return false;
                    }
                    return true;
                  });
                  return {
                    type: selection.toJSON().type,
                    from: selection.from,
                    to: selection.to,
                    pieces,
                    text,
                  };
                });
              };
              const selection = await choose();
              expect(selection.type).toBe("text");
              expect(selection.text).toBe(false);
              expect(selection.pieces).toEqual(
                Array.from({ length: place.count }, () => place.type),
              );
              const before = await saved(window, id);
              await editor.evaluate((dom) => {
                const note = (dom as unknown as { editor: Editor }).editor;
                const plugin = note.state.plugins.find(
                  (item) => (item as unknown as { key: string }).key === "y-undo$",
                );
                const state = plugin?.getState(note.state) as
                  | { undoManager?: { clear(): void; stopCapturing(): void } }
                  | undefined;
                state?.undoManager?.clear();
                state?.undoManager?.stopCapturing();
              });
              await window.keyboard.type("Q");
              const typed = await saved(window, id);
              await window.keyboard.press("ControlOrMeta+z");
              await expect.poll(() => saved(window, id)).toEqual(before);
              await choose();
              if (input === "keyboard")
                await cdp.send("Input.dispatchKeyEvent", {
                  type: "rawKeyDown",
                  key: "Process",
                  code: "KeyC",
                  windowsVirtualKeyCode: 229,
                  nativeVirtualKeyCode: 229,
                });
              for (const text of ["c", "ch", "chao", "chaoxi"]) {
                await cdp.send("Input.imeSetComposition", {
                  text,
                  selectionStart: text.length,
                  selectionEnd: text.length,
                });
                if (text !== "chaoxi") await window.waitForTimeout(300);
              }
              await window.waitForTimeout(1000);
              await cdp.send("Input.insertText", { text: "潮汐" });
              if (input === "keyboard")
                await cdp.send("Input.dispatchKeyEvent", {
                  type: "keyUp",
                  key: "Process",
                  code: "KeyC",
                  windowsVirtualKeyCode: 229,
                  nativeVirtualKeyCode: 229,
                });
              const composing = await editor.evaluate(
                (dom) => (dom as unknown as { editor: Editor }).editor.view.composing,
              );
              const after = await saved(window, id);
              const expected = composedInsteadOfLetter(typed, place.paragraph);
              await window.keyboard.press("ControlOrMeta+z");
              await window.waitForTimeout(250);
              const once = await saved(window, id);
              const words = JSON.stringify(after) === JSON.stringify(expected) && !composing;
              const undo = JSON.stringify(once) === JSON.stringify(before);
              records.push({
                label,
                selection,
                words,
                undo,
                ...(words && undo ? {} : { before, typed, expected, after, once }),
              });
              if (!words || !undo) problems.push(`${label}: input or Undo did not match typing`);
            } catch (error) {
              problems.push(`${label}: ${String(error)}`);
              records.push({ label, error: String(error) });
            }
          }
    }
    await cdp.detach();
    original.destroy();
    await info.attach("inline-composition", {
      body: JSON.stringify(records),
      contentType: "application/json",
    });
    expect(problems).toEqual([]);
  } finally {
    await app.close();
    for (const folder of [data, home, sources]) await removeDataFolder(folder);
  }
});

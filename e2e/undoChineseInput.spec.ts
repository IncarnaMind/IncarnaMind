import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  clickEditItem,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  editItem,
  focusSettled,
  launchApp,
  leaveText,
  mindWrittenBefore,
  newMind,
  openDocumentMenu,
  pointAndClick,
  removeDataFolder,
  saveProvider,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Undo after Chinese text entered in a Note (#4166):
 * 1. Text committed the way an input method commits it (both direct `insertText` and a multi-step
 *    IME composition across candidate-selection pauses longer than Yjs's 500 ms capture window)
 *    lands as one step in the Note's own history, so Undo removes it cleanly.
 * 2. Undo stays in the place that has focus: with the caret in a Note (or in a text field such as
 *    the composer, search or rename), Undo never falls through to a Library change such as
 *    removing an added Document. Library Undo stays available once focus leaves text.
 * 3. Esc from a single-citation card opened by pressing cited words returns focus to the Note so
 *    Undo right after acts on the Note rather than falling through to the Library.
 */

const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const WORDS = {
  en: {
    title: "Harbour log",
    seed: "Harbours publish the times of high water.",
    typed: " daily",
  },
  "zh-CN": {
    title: "港口日志",
    seed: "港口公布高潮时间。",
    typed: " daily",
  },
} as const;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const undoKey = (window: Page) => window.keyboard.press("ControlOrMeta+z");
const redoKey = (window: Page) => window.keyboard.press("ControlOrMeta+Shift+z");

const documentNames = async (window: Page): Promise<string[]> =>
  (await coreOf(window)).evaluate(async (core) =>
    (await core.listDocuments()).map((each) => each.name),
  );

/** Simulates a candidate-selection pause exceeding Yjs's 500 ms captureTimeout without sleeping. */
const ageLastUndoCapture = (window: Page) =>
  window.getByTestId("mind-editor").evaluate((dom) => {
    const editor = (dom as unknown as { editor: Editor }).editor;
    const plugin = editor.state.plugins.find(
      (each) => (each as unknown as { key: string }).key === "y-undo$",
    );
    const manager = (
      plugin?.getState(editor.state) as { undoManager?: { lastChange: number } } | undefined
    )?.undoManager;
    if (manager) manager.lastChange -= 650;
  });

for (const language of ["en", "zh-CN"] as const) {
  test(`IME commit and insertText in a Note undo cleanly, and Undo with nothing left in the Note leaves the Library untouched (${language})`, async () => {
    test.setTimeout(120_000);
    const words = WORDS[language];
    await writeFile(join(sources, "Tides.txt"), "Harbours publish the times of high water.\n");
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
      await setLanguage(window, language);
      await setWindowSize(app, window, 1200, 860);

      // Seed an existing Note so its Undo stack starts empty when opened.
      await mindWrittenBefore(window, words.title, [{ note: words.seed }]);

      // Add a Document through the UI so "Added 1 Document" sits on the app's Undo stack.
      await addDocuments(window, [join(sources, "Tides.txt")]);
      expect(await documentNames(window)).toEqual(["Tides"]);

      // Open the existing Note and place the caret inside its text.
      await pointAndClick(
        window,
        window.getByTestId("mind-list-item").filter({ hasText: words.title }),
      );
      const editor = window.getByTestId("mind-editor");
      await expect(editor).toContainText(words.seed);
      await pointAndClick(window, editor.locator("p").first());
      await focusSettled(window, editor);
      await window.keyboard.press("End");

      // Case 1a: text inserted without key presses (`insertText`), as Playwright / dictation / some IMEs commit.
      await window.keyboard.insertText("每天");
      await expect(editor).toContainText(`${words.seed}每天`);
      await undoKey(window);
      await expect(editor).toContainText(words.seed);
      await expect(editor).not.toContainText("每天");
      expect(await documentNames(window)).toEqual(["Tides"]);

      // Case 1b: full IME composition with candidate-picking pauses exceeding Yjs's 500 ms captureTimeout.
      const cdp = await window.context().newCDPSession(window);
      try {
        await cdp.send("Input.imeSetComposition", {
          text: "mei",
          selectionStart: 3,
          selectionEnd: 3,
        });
        await ageLastUndoCapture(window);
        await cdp.send("Input.imeSetComposition", {
          text: "meitian",
          selectionStart: 7,
          selectionEnd: 7,
        });
        await ageLastUndoCapture(window);
        await cdp.send("Input.insertText", { text: "每天" });
      } finally {
        await cdp.detach();
      }
      await expect(editor).toContainText(`${words.seed}每天`);
      await undoKey(window);
      await expect(editor).toContainText(words.seed);
      await expect(editor).not.toContainText("每天");
      await expect(editor).not.toContainText("meitian");
      await expect(editor).not.toContainText("mei");
      expect(await documentNames(window)).toEqual(["Tides"]);

      // Redo restores the committed text cleanly, and Undo removes it again.
      await redoKey(window);
      await expect(editor).toContainText(`${words.seed}每天`);
      await undoKey(window);
      await expect(editor).not.toContainText("每天");
      expect(await documentNames(window)).toEqual(["Tides"]);

      // Case 2: Undo with nothing left in the Note's history does nothing — the Document stays.
      await undoKey(window);
      await clickEditItem(app, "edit.undo");
      await expect(editor).toContainText(words.seed);
      expect(await documentNames(window)).toEqual(["Tides"]);

      // Typed text still undoes in the Note as before, and an extra Undo still leaves the Document.
      await window.keyboard.type(words.typed);
      await expect(editor).toContainText(`${words.seed}${words.typed}`);
      await undoKey(window);
      await expect(editor).not.toContainText(words.typed);
      await undoKey(window);
      expect(await documentNames(window)).toEqual(["Tides"]);

      // Other text places (assistant composer, rename field, Library search) keep Undo local too.
      const composer = window.getByTestId("composer-input");
      await pointAndClick(window, composer);
      await undoKey(window);
      await clickEditItem(app, "edit.undo");
      expect(await documentNames(window)).toEqual(["Tides"]);

      await window.getByTestId("mind-list-item").filter({ hasText: words.title }).dblclick();
      const rename = window.getByTestId("mind-rename");
      await expect(rename).toBeFocused();
      await undoKey(window);
      await expect(rename).toBeFocused();
      await clickEditItem(app, "edit.undo");
      if (await rename.isVisible()) await rename.press("Escape");
      expect(await documentNames(window)).toEqual(["Tides"]);

      await pointAndClick(window, window.getByTestId("open-library"));
      await expect(window.getByTestId("library")).toBeVisible();
      const search = window.getByTestId("library-search");
      await pointAndClick(window, search);
      await undoKey(window);
      await clickEditItem(app, "edit.undo");
      expect(await documentNames(window)).toEqual(["Tides"]);

      // Once focus leaves text in the Library, Library Undo works as before (both add and delete).
      await leaveText(window);
      await expect.poll(async () => (await editItem(app, "edit.undo"))?.enabled).toBe(true);
      await undoKey(window);
      await expect.poll(() => documentNames(window)).toEqual([]);
      await redoKey(window);
      await expect.poll(() => documentNames(window)).toEqual(["Tides"]);

      const tidesRow = window.locator(
        `[data-testid="document-list-item"][data-document-id="${await documentIdOf(window, "Tides")}"]`,
      );
      await openDocumentMenu(tidesRow);
      await pointAndClick(
        window,
        tidesRow.getByTestId("document-file-actions").getByTestId("document.delete"),
      );
      await expect.poll(() => documentNames(window)).toEqual([]);
      await leaveText(window);
      await undoKey(window);
      await expect.poll(() => documentNames(window)).toEqual(["Tides"]);
    } finally {
      await app.close();
    }
  });
}

test("Esc from a single-citation card opened by pressing cited words returns focus to the Note before Undo", async () => {
  test.setTimeout(120_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir, { citationNumbers: false });
  try {
    await dismissChatSetup(window);
    await setLanguage(window, "zh-CN");
    await setWindowSize(app, window, 1100, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    const [tides] = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );

    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.evaluate((dom, docInfo) => {
      const ed = (dom as unknown as { editor: Editor }).editor;
      ed.commands.insertContentAt(0, [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "港口公布高潮时间。" },
            {
              type: "citation",
              attrs: {
                documentId: docInfo?.id,
                documentName: "Tides",
                contentHash: docInfo?.contentHash,
                pageFrom: 1,
                pageTo: 1,
                location: null,
                quote: "Harbours publish the times of high water every 12 months.",
                check: "found",
                checkReason: null,
              },
            },
            { type: "text", text: "船只黎明出航。" },
          ],
        },
      ]);
    }, tides);
    await expect(editor).toContainText("港口公布高潮时间。");
    await ageLastUndoCapture(window);

    // Press the cited words to open the single-citation card, insert 每天, click the card's quote
    // (which blurs the editor), press Esc, and press Undo: focus returns to the Note and 每天 goes.
    const point = await editor.evaluate((dom) => {
      const walker = dom.ownerDocument.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest('[contenteditable="false"]')) continue;
        const at = node.textContent?.indexOf("公布高潮时间") ?? -1;
        if (at < 0) continue;
        const range = dom.ownerDocument.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 6);
        const box = range.getClientRects()[0];
        if (box) return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
      throw new Error("Cited text not found.");
    });
    await window.mouse.click(point.x, point.y);
    const card = window.getByTestId("citation-card");
    await expect(card).toBeVisible();
    await expect(editor).toBeFocused();

    await window.keyboard.insertText("每天");
    await expect(editor).toContainText("每天");

    // Click a non-focusable area inside the card, then press Escape.
    await pointAndClick(window, card.locator(".citation-card-wash").first());
    await window.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(editor).toBeFocused();

    await undoKey(window);
    await expect(editor).not.toContainText("每天");
    await expect(editor).toContainText("港口公布高潮时间。");
    expect(await documentNames(window)).toEqual(["Tides"]);
  } finally {
    await app.close();
  }
});

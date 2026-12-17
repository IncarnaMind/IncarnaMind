import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { openFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  mindWrittenBefore,
  newMind,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setWindowSize,
  slideSelect,
} from "./app";

/*
 * A composition the User cancels, such as pinyin ended with Esc, through Chromium's own
 * composition calls (#4105): the Note keeps what another window wrote meanwhile, Undo gains no
 * step, Redo still brings back what was undone, words typed over come back, and the app's Undo
 * offer for the Note's last edit stays. A kept composition withdraws that offer.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const editorOf = (window: Page) => window.getByTestId("mind-editor");
const undoKey = (window: Page) => window.keyboard.press("ControlOrMeta+z");
const redoKey = (window: Page) => window.keyboard.press("ControlOrMeta+Shift+z");

/** As a candidate-picking pause past Yjs's 500 ms capture window would, without the wait. */
const ageLastUndoCapture = (window: Page) =>
  editorOf(window).evaluate((dom) => {
    const editor = (dom as unknown as { editor: Editor }).editor;
    const plugin = editor.state.plugins.find(
      (each) => (each as unknown as { key: string }).key === "y-undo$",
    );
    const manager = (
      plugin?.getState(editor.state) as { undoManager?: { lastChange: number } } | undefined
    )?.undoManager;
    if (manager) manager.lastChange -= 650;
  });

/** The input method's shown texts, one after another, then Esc's end: nothing composed. */
async function composeThenCancel(
  window: Page,
  shown: readonly string[],
  meanwhile?: () => Promise<void>,
): Promise<void> {
  const cdp = await window.context().newCDPSession(window);
  try {
    for (const [index, text] of shown.entries()) {
      await cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await ageLastUndoCapture(window);
      if (index === 0) await meanwhile?.();
    }
    await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
  } finally {
    await cdp.detach();
  }
}

async function composeThenKeep(window: Page, shown: string, kept: string): Promise<void> {
  const cdp = await window.context().newCDPSession(window);
  try {
    await cdp.send("Input.imeSetComposition", {
      text: shown,
      selectionStart: shown.length,
      selectionEnd: shown.length,
    });
    await ageLastUndoCapture(window);
    await cdp.send("Input.insertText", { text: kept });
  } finally {
    await cdp.detach();
  }
}

/** Selects from the start of `from` to the end of `to`, in other paragraphs; gives where. */
const selectAcross = (window: Page, from: string, to: string) =>
  editorOf(window).evaluate(
    (dom, words) => {
      const editor = (dom as unknown as { editor: Editor }).editor;
      const place = (find: string, end: boolean) => {
        let found = -1;
        editor.state.doc.descendants((node, pos) => {
          const index = node.isTextblock ? node.textContent.indexOf(find) : -1;
          if (found < 0 && index >= 0) found = pos + 1 + index + (end ? find.length : 0);
          return found < 0;
        });
        return found;
      };
      const where = [place(words.from, false), place(words.to, true)];
      editor.commands.setTextSelection({ from: where[0] ?? 0, to: where[1] ?? 0 });
      return where;
    },
    { from, to },
  );

const selectionOf = (window: Page) =>
  editorOf(window).evaluate((dom) => {
    const { selection } = (dom as unknown as { editor: Editor }).editor.state;
    return [selection.from, selection.to];
  });

const selectedText = (window: Page) => window.evaluate(() => globalThis.getSelection()?.toString());

/** Puts the caret at the end of `line`. */
async function caretAtEnd(window: Page, line: Locator): Promise<void> {
  await pointAndClick(window, line);
  await window.keyboard.press("End");
}

test("a cancelled composition leaves the Note, its Undo and Redo, and words typed over as they were", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await mindWrittenBefore(window, "Tides", [{ note: "Tide turns." }, { note: "Other." }]);
    await openFromAll(window, "Tides", false);
    const created = app.waitForEvent("window");
    await runCommand(window, "window.new", "New Window");
    const other = await created;
    await other.waitForLoadState("domcontentloaded");
    await expect(other.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
    await openFromAll(other, "Tides", false);
    await expect(editorOf(other)).toContainText("Other.");
    await window.bringToFront();
    const lines = (page: Page) => editorOf(page).locator("p");
    const first = lines(window).first();

    await caretAtEnd(window, first);
    await window.keyboard.insertText(" Draft");
    await ageLastUndoCapture(window);
    await undoKey(window);
    await expect(first).toHaveText("Tide turns.");

    await composeThenCancel(window, ["c", "chao", "chaoxi"], async () => {
      await editorOf(other).evaluate((dom) => {
        const editor = (dom as unknown as { editor: Editor }).editor;
        let end = -1;
        editor.state.doc.descendants((node, pos) => {
          if (node.textContent === "Other.") end = pos + node.nodeSize - 1;
          return end < 0;
        });
        editor.commands.insertContentAt(end, " Theirs.");
      });
    });
    for (const page of [window, other]) {
      await expect.soft(lines(page)).toHaveText(["Tide turns.", "Other. Theirs."]);
    }
    await redoKey(window);
    await expect.soft(first).toHaveText("Tide turns. Draft");
    await undoKey(window);
    await expect.soft(lines(window)).toHaveText(["Tide turns.", "Other. Theirs."]);

    await slideSelect(window, first, "Tide");
    await composeThenCancel(window, ["c", "chao"]);
    await expect.soft(first).toHaveText("Tide turns.");
    expect.soft(await selectedText(window)).toBe("Tide");
    await redoKey(window);
    await expect.soft(first).toHaveText("Tide turns. Draft");

    // Backspace until no letter is left ends the composition the same way.
    await caretAtEnd(window, lines(window).nth(1));
    await composeThenCancel(window, ["c", "ch", "cha", "ch", "c"]);
    await expect.soft(lines(window)).toHaveText(["Tide turns. Draft", "Other. Theirs."]);
    await undoKey(window);
    await expect.soft(lines(window)).toHaveText(["Tide turns.", "Other. Theirs."]);

    // Backspace pressed at once after Esc is a step of its own.
    await caretAtEnd(window, first);
    await composeThenCancel(window, ["c", "chao"]);
    await window.keyboard.press("Backspace");
    await expect.soft(first).toHaveText("Tide turns");
    await undoKey(window);
    await expect.soft(first).toHaveText("Tide turns.");
    await redoKey(window);
    await expect.soft(first).toHaveText("Tide turns");
    await undoKey(window);
    await expect.soft(first).toHaveText("Tide turns.");

    // Over words selected across two paragraphs, the words and the break come back selected.
    const across = await selectAcross(window, "turns.", "Other");
    await composeThenCancel(window, ["c", "chao"]);
    for (const page of [window, other]) {
      await expect.soft(lines(page)).toHaveText(["Tide turns.", "Other. Theirs."]);
    }
    expect.soft(await selectionOf(window)).toEqual(across);
  } finally {
    await app.close();
  }
});

test("a composition open as the User opens another Note leaves that Note's Undo and Redo its own", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await mindWrittenBefore(window, "Tides", [{ note: "Tide turns." }]);
    await mindWrittenBefore(window, "Bays", [{ note: "Bay." }]);
    await openFromAll(window, "Tides", false);
    const line = editorOf(window).locator("p").first();
    await caretAtEnd(window, line);
    await window.keyboard.insertText(" Draft");
    await ageLastUndoCapture(window);
    await undoKey(window);
    await expect(line).toHaveText("Tide turns.");
    const cdp = await window.context().newCDPSession(window);
    try {
      await cdp.send("Input.imeSetComposition", {
        text: "chao",
        selectionStart: 4,
        selectionEnd: 4,
      });
    } finally {
      await cdp.detach();
    }

    await openFromAll(window, "Bays", false);
    await expect(line).toHaveText("Bay.");
    await caretAtEnd(window, line);
    await window.keyboard.insertText(" Sand");
    await ageLastUndoCapture(window);
    await undoKey(window);
    await expect(line).toHaveText("Bay.");
    await redoKey(window);
    await expect(line).toHaveText("Bay. Sand");
    await undoKey(window);
    await undoKey(window);
    await expect(line).toHaveText("Bay.");
  } finally {
    await app.close();
  }
});

test("the app's Undo offer for the Note's last edit stays through a cancelled composition and goes with a kept one", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await newMind(window);
    await window.keyboard.type("导出为Word文件");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Other.");
    const lines = editorOf(window).locator("p");
    const offer = window.getByTestId("undo-line");

    await runCommand(window, "mind.tidy", "Tidy Chinese text");
    await expect(lines.first()).toHaveText("导出为 Word 文件");
    await expect(offer).toContainText("Tidied 1 place · Undo");
    await caretAtEnd(window, lines.nth(1));
    await composeThenCancel(window, ["c", "chao"]);
    await expect.soft(lines).toHaveText(["导出为 Word 文件", "Other."]);
    await expect.soft(offer).toContainText("Tidied 1 place · Undo");
    if (await offer.isVisible()) await pointAndClick(window, window.getByTestId("undo-action"));
    else await undoKey(window);
    await expect.soft(lines.first()).toHaveText("导出为Word文件");

    await runCommand(window, "mind.tidy", "Tidy Chinese text");
    await expect(offer).toContainText("Tidied 1 place · Undo");
    await caretAtEnd(window, lines.nth(1));
    await composeThenKeep(window, "chao", "潮");
    await expect(lines.nth(1)).toHaveText("Other.潮");
    await expect(offer).toBeHidden();
  } finally {
    await app.close();
  }
});

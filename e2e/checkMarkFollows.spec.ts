import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkChanged,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  launchApp,
  markShownFor,
  motionSettled,
  newMind,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  showEveryCheckResult,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

/*
 * A check's mark and card stay with their sentence when typing somewhere else moves it (#3943).
 * Enter inside a checked sentence leaves its check on both halves: each half keeps a card of its
 * own, which acts on that half after a key typed in another Block. A table's columns take the width
 * their words need, so typing in one cell can rewrap the cell beside it while the table keeps its
 * height: the marks of that cell follow their sentences. The own-AI stand-in
 * (e2e/stress/noteOwnAiDriver.mjs) backs a sentence with the line of a Document that shares the
 * most words with it.
 */

const SPRING = "Spring tides happen at new moon and at full moon.";
const NEAP = "Neap tides happen at the first and last quarter moons.";
const HARBOUR = "Harbours publish the times of high water every year.";
const TIDES = ["# Tides", "", SPRING, "", NEAP, "", HARBOUR, ""].join("\n");
const FIRST_HALF = "Neap tides happen at the first";
const LOG =
  "The harbour office keeps a log of every tide, written by the staff on duty at the quay each morning and evening, with the weather and the boats that came in.";

let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(ownBin);
  await removeDataFolder(scenarioDir);
});

const marks = (window: Page) => window.getByTestId("claim-mark");
const editorOf = (window: Page) => window.getByTestId("mind-editor");

/** The window with Tides added and the own-AI stand-in connected, and a new Note open. */
async function aNewNote() {
  await writeFile(join(sources, "Tides.md"), TIDES);
  const claude = await installOwnAiDriverShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await setWindowSize(app, window, 1440, 900);
  await addDocuments(window, [join(sources, "Tides.md")]);
  await newMind(window);
  return { app, window };
}

/** A sentence ending in a Citation of the Spring line, before its stop. */
async function citingSpring(window: Page, sentence: string): Promise<JSONContent[]> {
  const documents = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  const tides = documents.find((each) => each.name === "Tides");
  return [
    { type: "text", text: sentence.slice(0, -1) },
    {
      type: "citation",
      attrs: {
        documentId: tides?.id,
        documentName: "Tides",
        contentHash: tides?.contentHash,
        quote: SPRING,
        check: "found",
        checkReason: null,
      },
    },
    { type: "text", text: "." },
  ];
}

const paragraph = (content: JSONContent[]): JSONContent => ({ type: "paragraph", content });

/** Writes `blocks` into the Note and checks it, as the User does with the Note's Check. */
async function checked(window: Page, blocks: JSONContent[]) {
  await editorOf(window).evaluate((dom, content) => {
    (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
  }, blocks);
  await checkNote(window);
  await expect(noteCheck(window)).not.toHaveAttribute("data-state", "check");
  await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
  await window.keyboard.press("Escape");
  await motionSettled(window);
}

/**
 * Each top-level Block's text, a Citation as its quote in brackets, and the checks its text holds;
 * an empty Block, as the new Note's last line is, left out.
 */
const blocks = (window: Page) =>
  editorOf(window).evaluate((dom) => {
    const found: { text: string; checks: string[] }[] = [];
    (dom as unknown as { editor: Editor }).editor.state.doc.forEach((block) => {
      let text = "";
      const checks = new Set<string>();
      block.descendants((node) => {
        if (node.type.name === "citation") text += `[${String(node.attrs.quote)}]`;
        if (!node.isText) return true;
        text += node.text ?? "";
        for (const mark of node.marks)
          if (mark.type.name === "claimCheck") checks.add(String(mark.attrs.id));
        return true;
      });
      if (text !== "") found.push({ text, checks: [...checks] });
    });
    return found;
  });

/**
 * Puts the caret right after the first `words` in the Note, or before them, or selects them, and
 * gives the editor the focus: a place a click can't land on to the letter.
 */
async function caretAt(
  window: Page,
  words: string,
  where: "after" | "before" | "select" = "after",
) {
  const editor = editorOf(window);
  await editor.evaluate(
    (dom, [text, place]) => {
      const { editor: tiptap } = dom as unknown as { editor: Editor };
      let at = -1;
      tiptap.state.doc.descendants((node, pos) => {
        const index = at < 0 && node.isText ? (node.text ?? "").indexOf(text) : -1;
        if (index >= 0) at = pos + index;
        return at < 0;
      });
      if (at < 0) throw new Error(`No “${text}” in the Note.`);
      const to = at + text.length;
      tiptap
        .chain()
        .focus()
        .setTextSelection(place === "select" ? { from: at, to } : place === "before" ? at : to)
        .run();
    },
    [words, where] as const,
  );
  await focusSettled(window, editor);
}

async function openCard(window: Page, mark: Locator) {
  await markShownFor(window, mark);
  await motionSettled(window);
  await pointAndClick(window, mark);
  const card = window.getByTestId("claim-card");
  await expect(card).toHaveCount(1);
  await expect(card).toBeVisible();
  return card;
}

/** ⌘Z in the Note, its caret put back in the text first, as the User does after a card closes. */
async function undoInNote(window: Page) {
  await pointAndClick(window, editorOf(window).locator(":scope > p").first());
  await focusSettled(window, editorOf(window));
  await window.keyboard.press("ControlOrMeta+z");
}

/** Types `words` after the first `after` in the Note, and waits for the Note to read `then`. */
async function typeAfter(window: Page, after: string, words: string, then: readonly string[]) {
  await caretAt(window, after);
  await window.keyboard.type(words);
  await expect.poll(async () => (await blocks(window)).map((each) => each.text)).toEqual(then);
}

test("each half of a checked sentence split with Enter keeps a card of its own, which acts on that half after typing in another Block", async () => {
  test.setTimeout(240_000);
  const { window } = await aNewNote();
  await checked(window, [
    paragraph([{ type: "text", text: "Tide notes" }]),
    paragraph(await citingSpring(window, NEAP)),
  ]);
  const [heading, sentence] = await blocks(window);
  const id = sentence?.checks[0];
  expect(id, "the sentence is checked").toBeDefined();
  const halfMarks = marks(window).and(window.locator(`[data-claim="${id}"]`));

  await caretAt(window, FIRST_HALF);
  await window.keyboard.press("Enter");
  await expect
    .poll(async () => (await blocks(window)).map((each) => each.checks))
    .toEqual([heading?.checks, [id], [id]]);
  await expect(halfMarks).toHaveCount(2);

  // The first half's words typed again at the start of the second: that half reads as it was
  // checked, and its card offers the Passage the check found as a Citation.
  const second = `${FIRST_HALF} and last quarter moons[${SPRING}].`;
  await caretAt(window, " and last quarter moons", "before");
  await window.keyboard.type(FIRST_HALF);
  await expect
    .poll(async () => (await blocks(window)).map((each) => each.text))
    .toEqual(["Tide notes", FIRST_HALF, second]);

  // A key typed in the Block above moves both halves along the Note, and no mark on the page.
  // The second half's card is the only one open, and Add as Citation adds to that half.
  const lines = ["Tide notes for the harbour team", FIRST_HALF, second];
  await typeAfter(window, "Tide notes", " for the harbour team", lines);
  let card = await openCard(window, halfMarks.nth(1));
  await pointAndClick(window, card.getByTestId("claim-add-citation"));
  await expect
    .poll(async () => (await blocks(window)).map((each) => each.text))
    .toEqual([lines[0], lines[1], second.replace("].", `][${NEAP}].`)]);
  await undoInNote(window);
  await expect.poll(async () => (await blocks(window)).map((each) => each.text)).toEqual(lines);

  // Check again on the first half's card, after another key above, checks that half alone.
  lines[0] = "Tide notes for the harbour team today";
  await typeAfter(window, "harbour team", " today", lines);
  card = await openCard(window, halfMarks.nth(0));
  await pointAndClick(window, card.getByTestId("claim-check-again"));
  await expect
    .poll(
      async () => {
        const [above, first, last] = await blocks(window);
        return [above?.checks, first?.checks.length, first?.checks[0] === id, last?.checks];
      },
      { timeout: 30_000 },
    )
    .toEqual([heading?.checks, 1, false, [id]]);
  await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
  expect((await blocks(window)).map((each) => each.text)).toEqual(lines);

  // The first half's words typed away: its new check's mark goes with them.
  const checkedAgain = (await blocks(window))[1]?.checks[0];
  await caretAt(window, FIRST_HALF, "select");
  await window.keyboard.press("Backspace");
  await expect(marks(window).and(window.locator(`[data-claim="${checkedAgain}"]`))).toHaveCount(0);
  await expect(halfMarks).toHaveCount(1);
});

/** Each mark's middle less its sentence's first line's, by the check's id. */
const markOffsets = (window: Page) =>
  window.evaluate(() => {
    const offsets: Record<string, number> = {};
    for (const mark of document.querySelectorAll<HTMLElement>('[data-testid="claim-mark"]')) {
      const id = mark.dataset.claim ?? "";
      const line = document.querySelector(`[data-claim-check="${id}"]`)?.getClientRects()[0];
      if (!line) continue;
      const box = mark.getBoundingClientRect();
      offsets[id] = Math.round(box.top + box.height / 2 - (line.top + line.height / 2));
    }
    return offsets;
  });

/** The frame after the next drawn: the margin places its marks in a frame. */
const framesDrawn = (window: Page) =>
  window.evaluate(
    () =>
      new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => drawn(null)))),
  );

/** `markOffsets` once the frame after the next is drawn. */
const drawnOffsets = async (window: Page) => {
  await framesDrawn(window);
  return markOffsets(window);
};

/** Where the line each check's sentence starts on is, from the top of the window, by the check's id. */
const lineTops = (window: Page) =>
  window.evaluate(() => {
    const tops: Record<string, number> = {};
    for (const line of document.querySelectorAll<HTMLElement>("[data-claim-check]"))
      tops[line.dataset.claimCheck ?? ""] ??= Math.round(line.getClientRects()[0]?.top ?? 0);
    return tops;
  });

test("the marks of a table's cell follow their sentences when typing in the next cell rewraps it", async () => {
  test.setTimeout(240_000);
  const { app, window } = await aNewNote();
  const cell = (...paragraphs: JSONContent[][]): JSONContent => ({
    type: "tableCell",
    content: paragraphs.map(paragraph),
  });
  const piers = Array.from({ length: 9 }, (_, index) => [
    { type: "text", text: `Pier ${index + 1}` },
  ]);
  await checked(window, [
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            cell([{ type: "text", text: `${LOG} ` }, ...(await citingSpring(window, NEAP))]),
            cell([{ type: "text", text: "Ferry" }], ...piers),
          ],
        },
      ],
    },
    paragraph(await citingSpring(window, HARBOUR)),
  ]);
  const sentences = 3 + piers.length;
  await expect(marks(window)).toHaveCount(sentences);
  await showEveryCheckResult(window);
  await motionSettled(window);
  const before = await markOffsets(window);
  expect(Object.keys(before), "every sentence has its mark").toHaveLength(sentences);
  const [neap, harbour] = await Promise.all(
    [FIRST_HALF, "Harbours publish"].map(async (words) =>
      editorOf(window).evaluate((dom, text) => {
        let id = "";
        (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
          if (!id && node.isText && node.text?.includes(text))
            id = String(node.marks.find((mark) => mark.type.name === "claimCheck")?.attrs.id ?? "");
          return !id;
        });
        return id;
      }, words),
    ),
  );
  const tops = await lineTops(window);

  // A word typed on in its cell widens its column until the cell beside it rewraps, at a key that
  // depends on the system's fonts. The typed cell is the row's tallest, so the table keeps its
  // height and nothing under it moves. The marks are read as the key that rewraps it is drawn.
  await caretAt(window, "Ferry");
  let typed: Record<string, number> = {};
  let lines: Record<string, number> = {};
  for (const key of "boatsleavethequaybeforedawnandcomebackwhenthetideturnsatdusk") {
    await window.keyboard.type(key);
    typed = await drawnOffsets(window);
    lines = await lineTops(window);
    if ((lines[neap ?? ""] ?? 0) > (tops[neap ?? ""] ?? 0) + 8) break;
  }
  expect(
    lines[neap ?? ""],
    "the cell beside it rewraps: its sentence starts lower",
  ).toBeGreaterThan((tops[neap ?? ""] ?? 0) + 8);
  expect(lines[harbour ?? ""], "the text under the table stays").toBe(tops[harbour ?? ""]);
  expect(Object.keys(typed).sort(), "every sentence keeps its mark").toEqual(
    Object.keys(before).sort(),
  );

  // Marks of sentences on one line stand side by side, so where each belongs is where the margin
  // puts them when it places every mark afresh, as it does when the Note's pane widens. The page
  // keeps its width, so no sentence moves.
  const pane = window.locator(".mind-column").first();
  const paneWidth = await pane.evaluate((column) => column.getBoundingClientRect().width);
  await setWindowSize(app, window, 1480, 900);
  await expect
    .poll(() => pane.evaluate((column) => column.getBoundingClientRect().width))
    .toBeGreaterThan(paneWidth + 20);
  expect(await lineTops(window)).toEqual(lines);
  expect(typed, "every mark is level with its sentence as the key is drawn").toEqual(
    await drawnOffsets(window),
  );
});

/** The id of the check on the first `words` in the Note. */
const checkOn = (window: Page, words: string) =>
  editorOf(window).evaluate((dom, text) => {
    let id = "";
    (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
      if (!id && node.isText && node.text?.includes(text))
        id = String(node.marks.find((mark) => mark.type.name === "claimCheck")?.attrs.id ?? "");
      return !id;
    });
    return id;
  }, words);

/**
 * How many marks are drawn, and the checks whose mark is more than a pixel off its sentence's line,
 * with how far: its first line in the margin, its last when the margin has folded and the mark
 * stands after the sentence's last word.
 */
const level = async (window: Page) => {
  await framesDrawn(window);
  const offsets = await window.evaluate(() => {
    const offsets: Record<string, number> = {};
    for (const mark of document.querySelectorAll<HTMLElement>('[data-testid="claim-mark"]')) {
      const id = mark.dataset.claim ?? "";
      const lines = [...document.querySelectorAll(`[data-claim-check="${id}"]`)].flatMap(
        (words) => [...words.getClientRects()],
      );
      const line = mark.classList.contains("claim-mark--inline") ? lines.at(-1) : lines[0];
      if (!line) continue;
      const box = mark.getBoundingClientRect();
      offsets[id] = Math.round(box.top + box.height / 2 - (line.top + line.height / 2));
    }
    return offsets;
  });
  return {
    marks: Object.keys(offsets).length,
    offLevel: Object.entries(offsets).flatMap(([id, offset]) =>
      Math.abs(offset) > 1 ? [`${id} ${offset}px`] : [],
    ),
  };
};

test("every mark stays level with its sentence after a paste above, an undo, a table row added above and a zoom, and as a card opens, the selection moves and a check lands", async () => {
  test.setTimeout(240_000);
  const { app, window } = await aNewNote();
  const cell = (content: JSONContent[]): JSONContent => ({
    type: "tableCell",
    content: [paragraph(content)],
  });
  await checked(window, [
    paragraph([{ type: "text", text: "Tide notes" }]),
    paragraph([{ type: "text", text: LOG }]),
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            cell(await citingSpring(window, NEAP)),
            cell([{ type: "text", text: "The ferry leaves the quay at 6 every morning." }]),
          ],
        },
      ],
    },
    paragraph(await citingSpring(window, HARBOUR)),
    paragraph([{ type: "text", text: SPRING }]),
  ]);
  await showEveryCheckResult(window);
  await motionSettled(window);
  const count = await marks(window).count();
  expect(count, "every sentence has its mark").toBeGreaterThanOrEqual(4);
  const drawn = { marks: count, offLevel: [] };
  expect(await level(window), "every mark is level with its sentence").toEqual(drawn);
  const [neap, harbour] = await Promise.all([
    checkOn(window, "Neap tides"),
    checkOn(window, "Harbours publish"),
  ]);
  const tops = await lineTops(window);
  const editor = editorOf(window);

  // Two paragraphs pasted above every check move every sentence down, and every mark with it.
  await caretAt(window, "Tide notes", "before");
  await editor.evaluate((dom) =>
    (dom as unknown as { editor: Editor }).editor.view.pasteHTML(
      "<p>Read the tables before going out.</p><p>Ask the harbour office when in doubt.</p>",
    ),
  );
  await expect
    .poll(async () => (await lineTops(window))[harbour] ?? 0)
    .toBeGreaterThan((tops[harbour] ?? 0) + 20);
  await expect.poll(() => level(window), { message: "after a paste above" }).toEqual(drawn);
  await undoInNote(window);
  await expect.poll(() => lineTops(window)).toEqual(tops);
  await expect.poll(() => level(window), { message: "after the paste is undone" }).toEqual(drawn);

  // Words pasted into the line above wrap it onto a second line.
  await caretAt(window, "Tide notes");
  await editor.evaluate((dom) =>
    (dom as unknown as { editor: Editor }).editor.view.pasteText(
      " for the harbour team, the lifeboat crew and every skipper who keeps a boat at the quay over the winter",
    ),
  );
  await expect
    .poll(async () => (await lineTops(window))[harbour] ?? 0)
    .toBeGreaterThan((tops[harbour] ?? 0) + 10);
  await expect.poll(() => level(window), { message: "after words pasted above" }).toEqual(drawn);
  await undoInNote(window);
  await expect.poll(() => lineTops(window)).toEqual(tops);

  // A row added above the table's checked sentence moves it and everything under the table.
  await caretAt(window, "Neap tides");
  await window.keyboard.press("ControlOrMeta+Alt+ArrowUp");
  await expect(editor.locator("tr")).toHaveCount(2);
  await expect
    .poll(async () => (await lineTops(window))[neap] ?? 0)
    .toBeGreaterThan((tops[neap] ?? 0) + 10);
  await expect.poll(() => level(window), { message: "after a row added above" }).toEqual(drawn);
  await undoInNote(window);
  await expect(editor.locator("tr")).toHaveCount(1);
  await expect.poll(() => level(window), { message: "after the row is undone" }).toEqual(drawn);

  // A zoom changes no text, only how large the window draws it: the margin hears it from its
  // observers. At 1.5 the pane narrows past where the margin folds into the text.
  const browserWindow = await app.browserWindow(window);
  const width = await window.evaluate(() => innerWidth);
  try {
    await browserWindow.evaluate((win) => win.webContents.setZoomFactor(1.5));
    await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThan(width);
    await expect(marks(window).first()).toHaveClass(/claim-mark--inline/);
    await expect.poll(() => level(window), { message: "zoomed in" }).toEqual(drawn);
  } finally {
    await browserWindow.evaluate((win) => win.webContents.setZoomFactor(1));
  }
  await expect.poll(() => window.evaluate(() => innerWidth)).toBe(width);
  await expect(marks(window).first()).not.toHaveClass(/claim-mark--inline/);
  await expect.poll(() => level(window), { message: "zoomed back" }).toEqual(drawn);

  // A card opening and the selection taking in a checked sentence change how marks show, and no
  // mark's place.
  await openCard(window, marks(window).and(window.locator(`[data-claim="${harbour}"]`)));
  expect(await level(window), "with a card open").toEqual(drawn);
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("claim-card")).toHaveCount(0);
  await editor.evaluate((dom, words) => {
    const { editor: tiptap } = dom as unknown as { editor: Editor };
    let from = -1;
    tiptap.state.doc.descendants((node, pos) => {
      const index = from < 0 && node.isText ? (node.text ?? "").indexOf(words) : -1;
      if (index >= 0) from = pos + index;
      return from < 0;
    });
    tiptap
      .chain()
      .focus()
      .setTextSelection({ from, to: tiptap.state.doc.resolve(from).end() })
      .run();
  }, "Harbours publish");
  await expect(marks(window).and(window.locator(`[data-claim="${harbour}"]`))).toHaveAttribute(
    "data-selected",
    "true",
  );
  expect(await level(window), "with a checked sentence selected").toEqual(drawn);

  // A sentence written and checked: its mark lands level with it, and every other stays.
  await caretAt(window, "at full moon.");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Neap tides come a week after spring tides.");
  await checkChanged(window);
  await expect(marks(window)).toHaveCount(count + 1, { timeout: 30_000 });
  await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
  await expect
    .poll(() => level(window), { message: "after a check lands" })
    .toEqual({ marks: count + 1, offLevel: [] });
});

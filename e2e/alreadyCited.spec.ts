import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type {
  CitationCheck,
  CitationCheckReason,
  CitationLocation,
  CoreBridge,
} from "../src/core/api";
import { contrast } from "../tests/helpers/contrast";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  checkCard,
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  launchApp,
  markShownFor,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
  useLocalChatModel,
} from "./app";

/*
 * A sentence that already cites the Passage its check found is never offered
 * it again (#1620): whatever span the check quoted, the margin mark is the
 * plain tick, the card shows the quote the check found with the Citation's own
 * number beside it (#3587), and a check never leaves a second Citation on the
 * same words. A
 * different clause of the Document, or another Document, still offers Add as
 * Citation. The scripted model (src/main/fakeChat/checks.ts) finds a sentence
 * supported by the line of a Document that shares the most words with it.
 * Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const EXACT_LINE = "The Moon raises two bulges of water on the Earth.";
const LONGER_LINE = "Spring tides happen at new moon and at full moon.";
const NEARBY_LINE = "Neap tides happen at the first and last quarter moons.";
const HEADING = "Harbour times";
const SHORTER_LINE = "Harbours publish the times of high water every 12 months.";
const LIGHTHOUSES_LINE = "Lighthouses guide ships past the rocks at night.";

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", EXACT_LINE] },
  { lines: ["Spring and neap tides", LONGER_LINE, NEARBY_LINE] },
  { lines: [HEADING, SHORTER_LINE, LIGHTHOUSES_LINE] },
]);
const ALMANAC = buildPdf([
  { lines: ["Almanac", "Lighthouses guide ships past rocks near the coast."] },
]);

const CASES = [
  {
    name: "the same words",
    sentence: "The Moon raises bulges of water on the Earth.",
    document: "Tides",
    page: 1,
    quote: EXACT_LINE,
    cited: true,
  },
  {
    name: "a check that quoted more",
    sentence: "Spring tides happen at new moon.",
    document: "Tides",
    page: 2,
    quote: "Spring tides happen at new moon",
    cited: true,
  },
  {
    name: "a check that quoted less",
    sentence: "Harbours publish the times of high water.",
    document: "Tides",
    page: 3,
    quote: `${HEADING} ${SHORTER_LINE}`,
    cited: true,
  },
  {
    name: "a different clause of the Document",
    sentence: "Neap tides happen at the first and last quarter moons.",
    document: "Tides",
    page: 2,
    quote: LONGER_LINE,
    cited: false,
  },
  {
    name: "another Document",
    sentence: "Lighthouses guide ships past rocks at night.",
    document: "Almanac",
    page: 1,
    quote: "Lighthouses guide ships past rocks",
    cited: false,
  },
] as const;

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

/** The button's text against its fill as the browser draws it now, as WCAG's ratio. */
/** `on`: what the button's words sit on, where the button has no fill of its own (a link, #2869). */
async function textContrast(button: Locator, on?: Locator): Promise<number> {
  const ink = await button.evaluate((element) => getComputedStyle(element).color);
  const fill = await (on ?? button).evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  const hex = (colour: string) =>
    `#${(colour.match(/\d+/g) ?? [])
      .slice(0, 3)
      .map((each) => Number(each).toString(16).padStart(2, "0"))
      .join("")}`;
  return contrast(hex(ink ?? ""), hex(fill ?? ""));
}

/** A primary action on a Citation's card stays readable under the pointer and under focus (#2288). */
async function expectReadable(
  window: Page,
  button: Locator,
  shot: string,
  on?: Locator,
): Promise<void> {
  await button.focus();
  expect(await textContrast(button, on)).toBeGreaterThanOrEqual(4.5);
  await button.hover();
  await screenshot(window, shot);
  expect(await textContrast(button, on)).toBeGreaterThanOrEqual(4.5);
}

const inside = async (inner: Locator, outer: Locator) => {
  const [a, b] = [await inner.boundingBox(), await outer.boundingBox()];
  if (!a || !b) return false;
  return (
    a.x >= b.x - 1 &&
    a.x + a.width <= b.x + b.width + 1 &&
    a.y >= b.y - 1 &&
    a.y + a.height <= b.y + b.height + 1
  );
};

async function writeNote(
  window: Page,
  notes: readonly {
    sentence: string;
    document: string;
    page: number | null;
    quote: string;
    location?: CitationLocation | null;
    check?: CitationCheck;
    checkReason?: CitationCheckReason | null;
  }[],
) {
  const documents = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  const content = notes.map((note) => {
    const document = documents.find((each) => each.name === note.document);
    return {
      type: "paragraph",
      content: [
        { type: "text", text: note.sentence },
        {
          type: "citation",
          attrs: {
            passageId: "passage-1",
            documentId: document?.id,
            documentName: note.document,
            contentHash: document?.contentHash,
            pageFrom: note.page,
            pageTo: note.page,
            location: note.location ?? null,
            quote: note.quote,
            check: note.check ?? "found",
            checkReason: note.checkReason ?? null,
          },
        },
      ],
    };
  });
  const editor = window.getByTestId("mind-editor");
  await editor.evaluate((dom, blocks) => {
    (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, blocks);
  }, content);
  return editor.locator(":scope > p");
}

const marks = (window: Page) => window.getByTestId("claim-mark");

/** Each Citation in the Mind's text: the quote it holds and its own check. */
const citationAttrs = (window: Page) =>
  window.getByTestId("mind-editor").evaluate((dom) => {
    const found: { quote: string | null; check: string }[] = [];
    (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
      if (node.type.name === "citation") {
        found.push({
          quote: node.attrs.quote as string | null,
          check: node.attrs.check as string,
        });
      }
    });
    return found;
  });

/** The check's card stays open after a check, over the marks beside it: Esc closes it, as the User does. */
async function closeCheckCard(window: Page) {
  const card = window.getByTestId("check-card");
  if (!(await card.isVisible())) return;
  await window.keyboard.press("Escape");
  await expect(card).toBeHidden();
}

async function openCard(window: Page, mark: Locator) {
  await markShownFor(window, mark);
  await closeCheckCard(window);
  await motionSettled(window);
  await pointAndClick(window, mark);
  const card = window.getByTestId("claim-card");
  await expect(card).toBeVisible();
  return card;
}

async function checkThisMind(window: Page, label = "Check") {
  await window.getByTestId("mind-tab").first().click({ button: "right" });
  await pointAndClick(window, window.getByRole("menuitem", { name: label, exact: true }));
  await checkCard(window);
}

/** ⌘Z right after a card's action, as the User presses it: the note has the focus back. */
async function undoInNote(window: Page) {
  await focusSettled(window, window.getByTestId("mind-editor"));
  await window.keyboard.press("ControlOrMeta+z");
}

test("Check on a note whose sentences cite their Passages: the ones that already cite what was found get no +, however much was quoted, and none gets a second Citation; a different clause and another Document are still offered (#1620)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  await writeFile(join(sources, "Almanac.pdf"), ALMANAC);
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await setWindowSize(app, window, 900, 900);
  await addDocuments(window, [join(sources, "Tides.pdf"), join(sources, "Almanac.pdf")]);
  await newMind(window);
  const lines = await writeNote(window, CASES);
  await expect(lines.nth(CASES.length - 1)).toContainText("Lighthouses guide ships");

  await checkThisMind(window);
  await expect(marks(window)).toHaveCount(CASES.length);
  // A ✓ shows only beside a Citation that holds the Passage the check found; the others wait,
  // with their "+", for the User to add it (#3019).
  for (const [index, each] of CASES.entries()) {
    await expect(marks(window).nth(index)).toHaveAttribute(
      "data-check",
      each.cited ? "supported" : "not-checked",
    );
    if (each.cited) await expect(marks(window).nth(index)).not.toHaveAttribute("data-addable");
    else await expect(marks(window).nth(index)).toHaveAttribute("data-addable", "true");
  }
  for (const index of CASES.keys()) {
    await expect(lines.nth(index).getByTestId("citation")).toHaveCount(1);
  }

  const card = window.getByTestId("claim-card");
  await openCard(window, marks(window).nth(1));
  await expect(card.getByTestId("claim-badge")).toHaveText("Supported");
  // "Already cited" is the Citation's number on the quote's Location line, not a line (#2869).
  await expect(card.getByText("Already cited")).toHaveCount(0);
  await expect(card.getByTestId("claim-where").getByTestId("claim-already-chip")).toHaveText("2");
  await expect(card.getByRole("button", { name: "Already cited: open citation 2" })).toBeVisible();
  // The quote is the one the check found and opens; the Citation is its number beside it (#3587).
  await expect(card.getByTestId("claim-quote")).toHaveText(LONGER_LINE);
  await expect(card.getByTestId("claim-add-citation")).toHaveCount(0);
  // A ✓ card has no buttons: the quote opens the page.
  await expect(card.locator(".citation-card-actions")).toHaveCount(0);
  await expectReadable(
    window,
    card.getByTestId("claim-open-quote"),
    "quote-hover-en",
    card.getByTestId("claim-quote"),
  );
  expect(await inside(card.getByTestId("claim-open-quote"), card)).toBe(true);
  await screenshot(window, "already-cited-en");
  await window.keyboard.press("Escape");
  await expect(card).toBeHidden();

  await openCard(window, marks(window).nth(2));
  await expect(card.getByTestId("claim-already-chip")).toHaveText("3");
  await expect(card.getByTestId("claim-quote")).toHaveText(SHORTER_LINE);
  await expect(card.getByTestId("claim-add-citation")).toHaveCount(0);
  await window.keyboard.press("Escape");

  await openCard(window, marks(window).nth(0));
  await expect(card.getByTestId("claim-already-chip")).toHaveText("1");
  await expect(card.getByTestId("claim-add-citation")).toHaveCount(0);
  await window.keyboard.press("Escape");

  for (const index of [3, 4]) {
    await openCard(window, marks(window).and(window.locator("[data-addable]")).first());
    await expect(card.getByTestId("claim-already-chip")).toHaveCount(0);
    // Add as Citation is a link on the quote's Location line (#2869).
    await expect(card.getByTestId("claim-where").getByTestId("claim-add-citation")).toBeVisible();
    await expect(card.getByTestId("claim-add-citation")).toHaveClass(/claim-quote-link/);
    await expectReadable(
      window,
      card.getByTestId("claim-add-citation"),
      "add-as-citation-hover-en",
      card.locator(".claim-card"),
    );
    if (index === 3) await screenshot(window, "add-as-citation-en");
    await pointAndClick(window, card.getByTestId("claim-add-citation"));
    await expect(lines.nth(index).getByTestId("citation")).toHaveCount(2);
    // The ✓ shows at once, read from the Citations as they stand, with no new check (#3019).
    await expect(marks(window).nth(index)).toHaveAttribute("data-check", "supported");
  }
  for (const index of [0, 1, 2]) {
    await expect(lines.nth(index).getByTestId("citation")).toHaveCount(1);
  }
});

test("In Chinese and a narrow window: a Citation whose quote differs in punctuation and width still counts as already cited, and a different clause is offered (#1620)", async () => {
  test.setTimeout(180_000);
  await writeFile(
    join(sources, "潮汐.md"),
    [
      "# 潮汐",
      "",
      "春季大潮出现在新月和满月，Spring tides happen at new moon and at full moon。",
      "",
      "小潮出现在上弦月和下弦月，Neap tides happen at the first and last quarter moons。",
      "",
    ].join("\n"),
  );
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await setLanguage(window, "zh-CN");
  await setWindowSize(app, window, 900, 720);
  await addDocuments(window, [join(sources, "潮汐.md")]);
  await newMind(window);
  const lines = await writeNote(window, [
    {
      sentence: "Spring tides happen at new moon.",
      document: "潮汐",
      page: null,
      quote: "春季大潮出现在新月和满月,Spring tides happen at new moon",
    },
    {
      sentence: "Neap tides happen at the first and last quarter moons.",
      document: "潮汐",
      page: null,
      quote: "春季大潮出现在新月和满月，Spring tides happen at new moon and at full moon。",
    },
  ]);
  await expect(lines.nth(1)).toContainText("Neap tides");

  await slideSelect(window, lines.nth(0), "Spring tides", { line: lines.nth(1), words: "moons." });
  await pointAndClick(
    window,
    window.getByTestId("selection-menu").getByTestId("selection-action-check-against-documents"),
  );
  await expect(marks(window)).toHaveCount(2);
  await expect(marks(window).nth(0)).toHaveAttribute("data-check", "supported");
  await expect(marks(window).nth(1)).toHaveAttribute("data-check", "not-checked");
  await expect(marks(window).nth(0)).not.toHaveAttribute("data-addable");
  await expect(marks(window).nth(1)).toHaveAttribute("data-addable", "true");

  const card = await openCard(window, marks(window).nth(0));
  await expect(card.getByText("已引用", { exact: true })).toHaveCount(0);
  await expect(card.getByTestId("claim-where").getByTestId("claim-already-chip")).toHaveText("1");
  await expect(card.getByRole("button", { name: "已引用：打开引用 1" })).toBeVisible();
  await expect(card.getByTestId("claim-add-citation")).toHaveCount(0);
  expect(await inside(card.getByTestId("claim-open-quote"), card)).toBe(true);
  expect(await inside(card.getByTestId("claim-where"), card)).toBe(true);
  await screenshot(window, "already-cited-zh-narrow");
  await window.keyboard.press("Escape");

  await openCard(window, marks(window).nth(1));
  await expect(card.getByTestId("claim-add-citation")).toHaveText("添加为引用");
  await expectReadable(
    window,
    card.getByTestId("claim-add-citation"),
    "add-as-citation-hover-zh",
    card.locator(".claim-card"),
  );
  await screenshot(window, "add-as-citation-zh-narrow");
  await pointAndClick(window, card.getByTestId("claim-add-citation"));
  await expect(lines.nth(1).getByTestId("citation")).toHaveCount(2);
  await expect(lines.nth(0).getByTestId("citation")).toHaveCount(1);
  await expect(marks(window).nth(1)).toHaveAttribute("data-check", "supported");
});

const HOME_LINE =
  "The Employee may work from home two days a week, agreed in advance with the manager.";
const WORK = buildPdf([{ lines: ["Working from home", HOME_LINE] }]);

test("a Citation that quotes part of a clause is widened to the whole clause it stands in, in place and with Undo (#1620)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(sources, "Working.pdf"), WORK);
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await setWindowSize(app, window, 1440, 900);
  await addDocuments(window, [join(sources, "Working.pdf")]);
  await newMind(window);
  const lines = await writeNote(window, [
    { sentence: HOME_LINE, document: "Working", page: 1, quote: "two days a week" },
  ]);
  await expect(lines.nth(0)).toContainText("agreed in advance");

  await checkThisMind(window);
  await expect(marks(window)).toHaveCount(1);
  // A Citation of part of the clause doesn't hold what backs the sentence: no ✓ until widened (#3019).
  await expect(marks(window).first()).toHaveAttribute("data-check", "not-checked");
  await expect(marks(window).first()).not.toHaveAttribute("data-addable");

  const card = await openCard(window, marks(window).first());
  await expect(card.getByTestId("claim-widen-note")).toContainText(
    "Your Citation covers part of it; the clause continues",
  );
  await expect(card.getByTestId("claim-widen-chip")).toHaveText("1");
  await expect(card.getByTestId("claim-quote")).toHaveText(HOME_LINE);
  await expect(card.getByTestId("claim-add-citation")).toHaveCount(0);
  await expect(card.getByTestId("claim-widen-citation")).toHaveText("Widen the Citation");
  await screenshot(window, "widen-citation-en");
  await pointAndClick(window, card.getByTestId("claim-widen-citation"));

  await expect.poll(() => citationAttrs(window)).toEqual([{ quote: HOME_LINE, check: "found" }]);
  await expect(lines.nth(0).getByTestId("citation")).toHaveCount(1);
  await expect(marks(window).first()).toHaveAttribute("data-check", "supported");

  await undoInNote(window);
  await expect
    .poll(() => citationAttrs(window))
    .toEqual([{ quote: "two days a week", check: "found" }]);
  await expect(lines.nth(0).getByTestId("citation")).toHaveCount(1);
  await expect(marks(window).first()).toHaveAttribute("data-check", "not-checked");
});

const SPRING_ZH = "春季大潮出现在新月和满月，Spring tides happen at new moon and at full moon。";
const NEAP_ZH = "小潮出现在上弦月和下弦月，Neap tides happen at the first and last quarter moons。";

test("a Citation that isn't found is replaced in place by the Passage the check found in that Document, with Undo, in Chinese (#1620)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(sources, "潮汐.md"), ["# 潮汐", "", SPRING_ZH, "", NEAP_ZH, ""].join("\n"));
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await setLanguage(window, "zh-CN");
  await setWindowSize(app, window, 1440, 900);
  await addDocuments(window, [join(sources, "潮汐.md")]);
  await newMind(window);
  const lines = await writeNote(window, [
    {
      sentence: "Neap tides happen at the first and last quarter moons.",
      document: "潮汐",
      page: null,
      quote: SPRING_ZH,
      check: "not-found",
      checkReason: "quote-not-on-pages",
    },
  ]);
  await expect(lines.nth(0)).toContainText("Neap tides");

  await checkThisMind(window, "核对");
  await expect(marks(window)).toHaveCount(1);
  // A Citation whose quote isn't found holds nothing: no ✓ until it is replaced (#3019).
  await expect(marks(window).first()).toHaveAttribute("data-check", "not-checked");
  await expect(marks(window).first()).not.toHaveAttribute("data-addable");

  const card = await openCard(window, marks(window).first());
  await expect(card.getByTestId("claim-replace-note")).toContainText("未找到原引用的引文");
  await expect(card.getByTestId("claim-replace-chip")).toHaveText("1");
  await expect(card.getByTestId("claim-quote")).toContainText("Neap tides happen");
  await expect(card.getByTestId("claim-add-citation")).toHaveCount(0);
  await expect(card.getByTestId("claim-replace-citation")).toHaveText("替换引用");
  await screenshot(window, "replace-citation-zh");
  await pointAndClick(window, card.getByTestId("claim-replace-citation"));

  await expect.poll(() => citationAttrs(window)).toEqual([{ quote: NEAP_ZH, check: "found" }]);
  await expect(lines.nth(0).getByTestId("citation")).toHaveCount(1);
  await expect(marks(window).first()).toHaveAttribute("data-check", "supported");

  await undoInNote(window);
  await expect
    .poll(() => citationAttrs(window))
    .toEqual([{ quote: SPRING_ZH, check: "not-found" }]);
  await expect(lines.nth(0).getByTestId("citation")).toHaveCount(1);
});

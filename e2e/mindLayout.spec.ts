import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { openFromAll } from "./all";
import {
  addDocuments,
  clickEndOf,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  launchApp,
  mindWrittenBefore,
  motionSettled,
  nameMind,
  newMind,
  paintOf,
  pointAndClick,
  removeDataFolder,
  setGroupBeside,
  setWindowSize,
  showEveryCheckResult,
  slideSelect,
  slideToHandle,
  tokenColor,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  launchWithOwnAi,
} from "./ownAiStandIn";

/** Three short pages: the line about spring tides is on page 2. */
const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Tide tables", "Harbours publish the times of high water every year."] },
]);

/** DESIGN.md, Layout: the Mind's left margin for controls, its measure, its right margin for checks. */
const LEFT_MARGIN = 56;
const MEASURE = 680;
const RIGHT_MARGIN = 48;

let dataDir: string;
let sources: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(scenarioDir);
});

async function useMockupSize(app: ElectronApplication, window: Page) {
  await setWindowSize(app, window, 1600, 900);
  await window.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** Sizes the Mind's column to `width`, splitting a group beside it for narrow widths. */
async function sizeColumn(app: ElectronApplication, window: Page, width: number): Promise<void> {
  const beside = width <= 760;
  await setGroupBeside(window, beside);
  const column = window.locator(".mind-column");
  let windowWidth = beside ? Math.max(width * 2 + 265, 1000) : Math.max(width + 265, 1000);
  for (let tries = 0; tries < 6; tries++) {
    await setWindowSize(app, window, windowWidth, 900);
    const have = (await column.boundingBox())?.width ?? 0;
    if (Math.abs(have - width) <= 1) return;
    windowWidth = Math.max(1000, windowWidth + Math.round((width - have) * (beside ? 2 : 1)));
  }
  await expect
    .poll(async () => Math.abs(((await column.boundingBox())?.width ?? 0) - width))
    .toBeLessThanOrEqual(1);
}

/** Saves a screenshot with the test's results (test-results/…), and attaches it to the report. */
async function screenshot(target: Page | Locator, name: string) {
  const path = test.info().outputPath(name);
  await target.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("The element isn't visible.");
  return found;
}

/** The editor's text column: its box reaches over the left margin, its padding keeps the text edge. */
function textColumn(editor: Locator) {
  return editor.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const left = Number.parseFloat(style.paddingLeft);
    const right = Number.parseFloat(style.paddingRight);
    return { x: rect.left + left, width: rect.width - left - right };
  });
}

const middle = (rect: { y: number; height: number }) => rect.y + rect.height / 2;

/** `actual` is within `tolerance` px of `expected` (a soft check: the test goes on). */
function expectNear(actual: number, expected: number, tolerance: number, what: string) {
  expect
    .soft(
      Math.abs(actual - expected),
      `${what}: ${actual} should be within ${tolerance}px of ${expected}`,
    )
    .toBeLessThanOrEqual(tolerance);
}

/**
 * Adds a sentence with two more Citations after the first cited paragraph, as copies of its
 * Citation: one found, and one whose quote wasn't found, on a later line.
 */
async function citeMore(editor: Locator) {
  await editor.evaluate((dom) => {
    const { view, commands } = (dom as unknown as { editor: Editor }).editor;
    const paragraphs = [...dom.querySelectorAll(":scope > p")];
    const last = paragraphs.find((p) => p.querySelector('[data-testid="citation"]') !== null);
    let cited: Record<string, unknown> | null = null;
    view.state.doc.descendants((child) => {
      if (!cited && child.type.name === "citation") cited = { ...child.attrs };
      return cited === null;
    });
    if (!last || !cited) throw new Error("No Note paragraph with a Citation.");
    const $last = view.state.doc.resolve(view.posAtDOM(last, 0));
    const at = $last.after(1);
    const citation = (check: string, checkReason: string | null) => ({
      type: "citation",
      attrs: { ...(cited as Record<string, unknown>), check, checkReason },
    });
    commands.insertContentAt(at, {
      type: "paragraph",
      content: [
        { type: "text", text: "They come when the Sun and the Moon pull in line." },
        citation("found", null),
        {
          type: "text",
          text: " The pull is strongest at new moon and at full moon, when the two line up with the Earth, and weakest in between, at the quarter moons, when the smaller neap tides come instead.",
        },
        citation("not-found", "quote-not-on-pages"),
      ],
    });
  });
}

test("every text in a Mind starts at one edge, its controls sit in the left margin, and a Citation's check shows on its marker, not in the right margin", async () => {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await assertNoBuiltInChatModel(window);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  const [tides] = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  if (!tides) throw new Error("Tides.pdf was not added.");
  await writeFile(
    join(scenarioDir, "scenario.json"),
    JSON.stringify({
      mode: "cite-script",
      target: "reply",
      entries: [
        {
          docId: tides.id,
          quoteMatch: "Spring tides happen at new moon and at full moon.",
          text: "Spring tides happen at new moon and at full moon. {{H}}",
        },
      ],
    }),
  );
  await useMockupSize(app, window);

  // A title as its first line, a Note, a heading, a list, then a reply added to the note.
  await newMind(window);
  await enterContent(window);
  const editor = window.getByTestId("mind-editor");
  await window.keyboard.type("# Reading notes: tides");
  await window.keyboard.press("Enter");
  const title = editor.locator(":scope > h1");
  await window.keyboard.type(
    "Goal for this week: find out what drives spring tides, and when they come. Start with the tide tables, then the notes on the Moon.",
  );
  await window.keyboard.press("Enter");
  await window.keyboard.type("## Spring tides");
  await window.keyboard.press("Enter");
  await window.keyboard.type("- Twice a month, at new moon and full moon");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Neap tides fall in between");
  await window.keyboard.press("Enter");
  await window.keyboard.press("Enter");
  await askNoteOwnAi(window, "When do spring tides happen, and what makes them stronger?", {
    openReply: true,
  });
  const putInNote = window.getByTestId("note-column-put-in-note").first();
  await expect(putInNote).toBeVisible({ timeout: 15_000 });
  await putInNote.click();
  // Fold the conversation column again so the Mind sits at its full mockup width.
  const closeDrawer = window.getByTestId("note-column-close");
  if ((await closeDrawer.count()) > 0 && (await closeDrawer.isVisible())) {
    await closeDrawer.click();
  }
  const addedParagraph = editor
    .locator(":scope > p")
    .filter({ has: window.getByTestId("citation") })
    .first();
  await expect(addedParagraph).toBeVisible();
  // Check the added sentence so the right margin carries its supported mark.
  await slideSelect(window, addedParagraph, "Spring tides happen", {
    line: addedParagraph,
    words: "full moon",
  });
  await pointAndClick(window, window.getByTestId("sidebar-search"));
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("Check against Documents");
  await pointAndClick(
    window,
    window.getByTestId("palette").locator('[data-key="command:check.againstDocuments"]'),
  );
  await showEveryCheckResult(window);
  const margin = window.locator(".mind-editor-frame").getByTestId("margin-checks");
  await expect(margin.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported", {
    timeout: 60_000,
  });
  await citeMore(editor);
  await clickEndOf(window, editor.locator(":scope > p").last());
  await window.keyboard.press("Enter");
  await window.keyboard.type(
    "So spring tides follow the Moon. Check whether the tables put numbers on how much higher they are.",
  );

  // One text edge: the title, a Note, a heading, and a Note added from a reply.
  const edge = (await textColumn(editor)).x;
  const texts = {
    title: title,
    note: editor.locator(":scope > p").first(),
    heading: editor.locator(":scope > h2"),
    added: addedParagraph,
  };
  for (const [name, locator] of Object.entries(texts)) {
    expectNear((await box(locator)).x, edge, 1, `the ${name} starts at the text edge`);
  }
  // A list is indented as Word indents it: its text starts 48px in (DESIGN.md, #1341).
  expectNear(
    (await box(editor.locator(":scope > ul > li").first())).x,
    edge + 48,
    1,
    "the list item starts one indent in",
  );
  // The measure is 680px, with its margins inside the pane.
  expectNear((await textColumn(editor)).width, MEASURE, 1, "the measure");

  // The block handle sits in the left margin; an added Note has no mark beside it.
  const inLeftMargin = async (locator: Locator, name: string) => {
    const rect = await box(locator);
    expect
      .soft(rect.x, `${name} is right of the margin's start`)
      .toBeGreaterThanOrEqual(edge - LEFT_MARGIN - 1);
    expect.soft(rect.x + rect.width, `${name} is left of the text`).toBeLessThanOrEqual(edge + 1);
  };
  await expect(window.getByTestId("conversation-link")).toHaveCount(0);
  // No old assistant composer beside the Mind; the Note's own-AI input sits at its foot.
  await expect(window.getByTestId("composer")).toHaveCount(0);
  await expect(window.getByTestId("note-ask-input")).toBeVisible();
  await texts.note.hover();
  const handle = window.getByTestId("block-menu");
  await expect(handle).toBeVisible();
  await inLeftMargin(handle, "the block handle");

  // The Citations are numbered through the Mind, a page cited again keeping its footnote's
  // number; the not-found one is a footnote of its own, amber in the text.
  const markers = editor.getByTestId("citation-chip");
  await expect(markers).toHaveText(["1", "1", "2"]);
  await expect(markers.nth(0)).toHaveAttribute("aria-label", /Tides, p\. 2\. Quote found on p\. 2/);
  await expect(markers.nth(2)).toHaveAttribute("data-check", "not-found");

  // The right margin holds a sentence's own check, never a Citation's: the markers carry theirs.
  await expect(margin.getByRole("button")).toHaveCount(1);
  const sentenceMark = margin.getByTestId("claim-mark");
  await expect(sentenceMark).toHaveAttribute("data-check", "supported");
  const added = await box(texts.added);
  const besideIt = middle(await box(sentenceMark));
  expect(besideIt, "the mark is beside the added sentence").toBeGreaterThanOrEqual(added.y);
  expect(besideIt, "the mark is beside the added sentence").toBeLessThanOrEqual(
    added.y + added.height,
  );
  const [neutral, warning] = [
    await tokenColor(window, "--color-chip"),
    await tokenColor(window, "--color-warning-wash"),
  ];
  expect((await paintOf(markers.nth(0))).background).toBe(neutral);
  expect((await paintOf(markers.nth(1))).background).toBe(neutral);
  expect((await paintOf(markers.nth(2))).background).toBe(warning);
  await expect(markers.nth(2)).toHaveAccessibleName(/Quote not found on p\. 2/);
  await screenshot(window, "mind.png");

  // Clicking somewhere empty, right of the margin column, closes a card.
  const away = { x: edge + MEASURE + RIGHT_MARGIN + 24, y: (await box(title)).y };
  const card = window.getByTestId("citation-card");

  // A marker opens its card (and its page: closed again here, to see the card at full width).
  await markers.nth(0).click();
  await expect(card.getByTestId("citation-badge")).toHaveText("Quote found on p. 2");
  await expect(markers.nth(0)).toHaveAttribute("aria-expanded", "true");
  await setGroupBeside(window, false);
  await expect(window.getByTestId("viewer")).toHaveCount(0);
  // Measured once it has grown from its marker.
  await motionSettled(window);
  expectNear((await box(card.locator(".citation-card"))).width, 360, 1, "the card's width");
  await screenshot(window, "mind-card-found.png");
  await window.mouse.click(away.x, away.y);
  await expect(card).toHaveCount(0);

  // So does the marker whose quote wasn't found, which doesn't open the page.
  await markers.nth(2).click();
  await expect(card.getByTestId("citation-badge")).toHaveText("Quote not found on p. 2");
  await expect(card.getByTestId("citation-reason")).toContainText("isn’t in the text");
  await expect(window.getByTestId("viewer")).toHaveCount(0);
  await screenshot(window, "mind-card-not-found.png");
  await window.mouse.click(away.x, away.y);
  await expect(card).toHaveCount(0);

  // Under 760px (here, a group open beside it) the markers keep their states, and the
  // sentence's one mark moves into the text.
  await setGroupBeside(window, true);
  expect((await paintOf(markers.nth(0))).background).toBe(neutral);
  expect((await paintOf(markers.nth(2))).background).toBe(warning);
  await expect(margin.getByRole("button")).toHaveCount(1);
  await expect(sentenceMark).toHaveClass(/claim-mark--inline/);
  expectNear((await box(texts.note)).x, (await textColumn(editor)).x, 1, "narrow: the Note's edge");
  expectNear(
    (await box(texts.added)).x,
    (await textColumn(editor)).x,
    1,
    "narrow: the added Note's edge",
  );
  await screenshot(window, "mind-narrow.png");
  await setGroupBeside(window, false);

  // Adjacent Citations to different pages each have a visible marker.
  await editor.evaluate(async (dom) => {
    const { view, commands } = (dom as unknown as { editor: Editor }).editor;
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const citations = [];
    for (const [page, text] of [
      [2, "Spring tides happen at new moon and at full moon."],
      [3, "Harbours publish the times of high water every year."],
    ] as const) {
      const passages = await core.findPassages({ text, mindId: null, scope: null });
      const passage = passages.find((item) => item.text.includes(text));
      if (!passage) throw new Error(`Missing text from page ${page}.`);
      const citation = await core.citePassage({ passageId: passage.passageId, text });
      if (citation?.pageFrom !== page || citation.pageTo !== page) {
        throw new Error(
          `Expected a Citation to page ${page}, got ${citation?.pageFrom}–${citation?.pageTo}.`,
        );
      }
      citations.push({ type: "citation", attrs: { ...citation } });
    }
    commands.insertContentAt(view.state.doc.content.size, {
      type: "paragraph",
      content: [{ type: "text", text: "Tide tables:" }, ...citations],
    });
  });
  const adjacent = editor
    .locator(":scope > p")
    .filter({ hasText: "Tide tables:" })
    .getByTestId("citation-chip")
    .filter({ visible: true });
  await expect(adjacent).toHaveCount(2);
  const [first, second] = [await box(adjacent.nth(0)), await box(adjacent.nth(1))];
  expectNear(middle(first), middle(second), 1, "the two markers' middles");
  expect
    .soft(second.x, "the second marker is right of the first")
    .toBeGreaterThanOrEqual(first.x + first.width);
  await app.close();
});

test("a quote, a highlight, a code block and a formula keep the text edge too; their boxes reach into the margin", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await useMockupSize(app, window);
  await newMind(window);
  await nameMind(window, "Tide tables");
  await enterContent(window);
  const editor = window.getByTestId("mind-editor");

  await window.keyboard.type("> High water comes about 50 minutes later each day.");
  await window.keyboard.press("Enter");
  await window.keyboard.press("Enter");
  await window.keyboard.type("==Spring tides== are the strongest of the month.");
  await window.keyboard.press("Enter");
  await window.keyboard.type("``` ");
  await window.keyboard.type("high_water = previous + minutes(50)");
  for (const _ of [1, 2, 3]) await window.keyboard.press("Enter");
  // The slash menu: 28px rows in the interface type.
  await window.keyboard.type("/");
  const menu = window.getByTestId("slash-menu");
  await expect(menu).toBeVisible();
  const row = await box(menu.getByTestId("slash-item-text"));
  expectNear(row.height, 28, 0.5, "a slash menu row");
  await screenshot(window, "slash-menu.png");
  await window.keyboard.type("math");
  await window.keyboard.press("Enter");
  await window.getByTestId("math-editor").fill("h = h_0 + a \\cos(\\omega t)");
  await window.getByTestId("math-editor").press("Enter");
  await expect(editor.locator('[data-type="block-math"] .katex')).toBeVisible();

  const edge = (await textColumn(editor)).x;
  const quote = editor.locator(":scope > blockquote");
  expectNear((await box(quote.locator("p"))).x, edge, 1, "the quote's text");
  expect((await box(quote)).x, "the quote's rule hangs in the margin").toBeLessThan(edge - 8);
  const highlighted = editor.locator(":scope > p").filter({ has: window.locator("mark") });
  expectNear((await box(highlighted)).x, edge, 1, "the highlighted paragraph");
  expectNear((await box(highlighted.locator("mark"))).x, edge, 1, "the highlight");
  const code = editor.locator(":scope pre");
  expectNear((await box(code.locator("code"))).x, edge, 1, "the code's text");
  expectNear((await box(code)).x, edge - 16, 1, "the code block's band");
  expectNear((await box(editor.locator('[data-type="block-math"]'))).x, edge, 1, "the formula");
  await screenshot(window, "blocks.png");
  await app.close();
});

for (const language of ["en", "zh-CN"] as const) {
  for (const mindWidth of [650, 800, 1440]) {
    test(`a Question's fold chevron and the Block handle share the 40px left margin without covering each other, in a ${mindWidth}px Mind (${language})`, async () => {
      const { app, window } = await launchApp(dataDir);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await window.evaluate(async (chosen) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateSettings({ user: { language: chosen } });
      }, language);
      // A Question is asked in the assistant now (#201): a Mind written before holds one, with
      // its Answer under it.
      await mindWrittenBefore(window, "Tides", [
        { note: "Spring tides follow the Moon." },
        { question: "When do spring tides happen?", answer: "At new moon and at full moon." },
      ]);
      await openFromAll(window, "Tides", false);
      const editor = window.getByTestId("mind-editor");
      const answer = editor.getByTestId("answer");
      await expect(answer).toHaveAttribute("data-status", "done");
      await sizeColumn(app, window, mindWidth);

      const question = editor.getByTestId("question");
      const fold = question.getByTestId("question-fold");
      const handle = window.getByTestId("block-menu");
      const edge = (await textColumn(editor)).x;

      // Hover the Question: the handle shows, in the outer half of the margin, and the
      // chevron stays in the inner half. Neither covers the other, and both are in the margin.
      await slideToHandle(window, question);
      const [foldBox, handleBox] = [await box(fold), await box(handle)];
      expect(
        handleBox.x + handleBox.width,
        "the handle is left of the chevron",
      ).toBeLessThanOrEqual(foldBox.x + 0.5);
      expect(handleBox.x, "the handle is inside the margin").toBeGreaterThanOrEqual(edge - 40 - 1);
      expect(foldBox.x + foldBox.width, "the chevron is left of the text").toBeLessThanOrEqual(
        edge + 1,
      );
      // The spark gives its place to the handle, so nothing sits under it.
      await expect(question.locator(".question-spark")).toHaveCSS("opacity", "0");
      await screenshot(window, `question-margin-${language}-${mindWidth}.png`);

      // The mouse: the chevron folds the Answer and unfolds it again.
      await pointAndClick(window, fold);
      await expect(fold).toHaveAttribute("aria-expanded", "false");
      await expect(answer).toBeHidden();
      await pointAndClick(window, fold);
      await expect(answer).toBeVisible();
      await expect(fold).toHaveAttribute("aria-expanded", "true");

      // The mouse: the handle opens its menu.
      await (await slideToHandle(window, question)).click();
      await expect(window.getByTestId("block-actions")).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("block-actions")).toBeHidden();
      await expect(editor).toBeFocused();

      // The keyboard: the chevron takes Enter, and Shift+F10 opens the Block's menu.
      await fold.focus();
      await window.keyboard.press("Enter");
      await expect(fold).toHaveAttribute("aria-expanded", "false");
      await expect(fold).toBeFocused();
      await window.keyboard.press("Enter");
      await expect(fold).toHaveAttribute("aria-expanded", "true");
      await question.locator(".question-text").click();
      await window.keyboard.press("Shift+F10");
      await expect(window.getByTestId("block-actions")).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("block-actions")).toBeHidden();
      await app.close();
    });
  }
}

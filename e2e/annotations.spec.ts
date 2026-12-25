import { readFile, realpath, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  controlReads,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  interceptOpenPath,
  interceptShowItemInFolder,
  launchApp,
  newMind,
  openDocumentAt,
  pathsOpened,
  pathsShown,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  slideSelect,
  splitFromTabMenu,
  useLocalChatModel,
  useOutputLocation,
  wordsBox,
} from "./app";
import { connectOwnAiStandIn } from "./ownAiStandIn";

/**
 * Highlights and comments on a Document (#327): made from the viewer's selection
 * menu by the mouse and the keyboard, drawn in the page, listed in its tab and
 * counted in the Library, recoloured, noted, edited, deleted with Undo, found
 * by ⌘K in English and Chinese, added to a Mind with a Citation that is found,
 * and a PDF's own highlights read from the file.
 */

const MARKDOWN = `# Costs

## Contingency

A contingency of 4% is held for weather delays.

## Programme

The programme allows 18 months from notice to handover.
`;

const CHINESE = `# 预算

## 应急费

应急费按 4% 预留，用于天气延误。

## 工期

工期从通知起算 18 个月。
`;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  // The core records a file's real path: macOS's temporary folder is a symbolic link.
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const frontMind = (window: Page) => window.locator('[data-testid="mind-pane"]:visible').first();

/** The version of the Document at `path` that is indexed, through the core's bridge. */
const contentHashOf = (window: Page, path: string) =>
  window.evaluate(async (wanted) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listDocuments()).find((each) => each.path === wanted)?.contentHash;
  }, path);

/** Writes a version of the file, dated as changed after `before`, and waits until it is indexed. */
async function writeVersion(window: Page, path: string, bytes: Uint8Array): Promise<void> {
  const before = await contentHashOf(window, path);
  await writeFile(path, bytes);
  const moment = new Date(Date.now() + 1000);
  await utimes(path, moment, moment);
  await expect.poll(() => contentHashOf(window, path), { timeout: 20_000 }).not.toBe(before);
}

const documentIdOf = async (window: Page): Promise<string> => {
  const ids = await (await coreOf(window)).evaluate(async (core) =>
    (await core.listDocuments()).map((document) => document.id),
  );
  const [id] = ids;
  if (!id) throw new Error("The Document wasn't added.");
  return id;
};

/** The app on a Markdown Document, open in the viewer, with the panel's row count read. */
async function openMarkdown(
  language: "en" | "zh-CN" = "en",
  text = MARKDOWN,
  name = "Costs.md",
  { mind = false }: { mind?: boolean } = {},
) {
  const path = join(sources, name);
  await writeFile(path, text);
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  if (language !== "en") await setLanguage(window, language);
  await addDocuments(window, [path]);
  await expectReadyDocuments(window, 1);
  // With a Mind first, the Document opens beside it, which Add to note writes into.
  if (mind) await newMind(window);
  await openDocumentAt(window, { documentId: await documentIdOf(window) });
  const viewer = window.getByTestId("viewer");
  await expect(viewer.getByTestId("viewer-text")).toBeVisible();
  return { app, window, viewer };
}

const paragraph = (viewer: Locator, words: string) =>
  viewer.locator("p").filter({ hasText: words }).first();

const noteMark = (viewer: Locator) => viewer.locator("[data-annotation-note]").first();

// A press inside the words still selected would drag them away rather than select anew.
const clearSelection = (window: Page) =>
  window.evaluate(() => globalThis.getSelection()?.removeAllRanges());

async function openPanel(window: Page, viewer: Locator): Promise<Locator> {
  const panel = window.getByTestId("annotations-panel");
  // It stays open across a viewer's reload, as a new version makes.
  if (await panel.isVisible()) return panel;
  const more = viewer.getByTestId("document-file-menu").first();
  await more.focus();
  await window.keyboard.press("Enter");
  const item = window.getByTestId("document.showAnnotations").first();
  await expect(item).toBeVisible({ timeout: 5_000 });
  await item.click();
  await expect(panel).toBeVisible();
  return panel;
}

/** Selects words in a paragraph and chooses Highlight, in `colour`. */
async function highlight(
  window: Page,
  viewer: Locator,
  words: string,
  colour = "yellow",
): Promise<void> {
  await slideSelect(window, paragraph(viewer, words), words);
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
  // The colour's own swatch, so the click lands on the colour asked for, never the row's middle.
  await expect(window.getByTestId("viewer-selection-highlight")).toBeVisible();
  await pointAndClick(window, window.getByTestId(`viewer-selection-highlight-${colour}`));
  await expect(viewer.locator(`[data-annotation-id]`).first()).toContainText(words);
}

test("by the mouse: a highlight is drawn in the page, noted, recoloured, listed in its tab, counted in the Library and deleted with Undo", async () => {
  const { app, window, viewer } = await openMarkdown();

  await highlight(window, viewer, "4% is held");
  await expect(viewer.locator("[data-annotation-id]").first()).toHaveClass(/yellow/);
  await expect(window.getByTestId("undo-line")).toBeVisible();

  // Its note: the mark opens it, a click on the note edits it in place.
  await pointAndClick(window, noteMark(viewer));
  const popover = window.getByTestId("annotation-note");
  await expect(popover).toBeVisible();
  await pointAndClick(window, popover.getByTestId("annotation-note-start"));
  const field = popover.getByTestId("annotation-note-field");
  await expect(field).toBeFocused();
  await window.keyboard.type("Ask whether the 4% covers the roof.");
  await pointAndClick(window, popover.getByTestId("annotation-note-save"));
  await expect(popover.getByTestId("annotation-note-text")).toContainText(
    "Ask whether the 4% covers the roof.",
  );

  // Its colour, from the highlight's own menu.
  await pointAndClick(window, popover.getByTestId("annotation-colour-pink"));
  await expect(viewer.locator("[data-annotation-id]").first()).toHaveClass(/pink/);
  // Esc and an outside press both close the note.
  await window.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await pointAndClick(window, noteMark(viewer));
  await expect(popover).toBeVisible();
  await pointAndClick(window, window.getByTestId("viewer-title"));
  await expect(popover).toHaveCount(0);

  // Its Document's tab lists it, with its quote, note and Location.
  const panel = await openPanel(window, viewer);
  const row = panel.getByTestId("annotation-row").first();
  await expect(row).toContainText("4% is held");
  await expect(row).toContainText("Ask whether the 4% covers the roof.");
  await expect(row).toContainText("§ Contingency");
  await expect(row.locator(".annotation-colour--pink")).toBeVisible();
  await expect(panel).toContainText("1 highlight");

  // Exported from there, the file is saved where new files go; Open and Show name that one file.
  await useOutputLocation(window, sources);
  await interceptOpenPath(app);
  await interceptShowItemInFolder(app);
  await pointAndClick(window, panel.getByTestId("annotations-export"));
  const saved = window.getByTestId("annotation-export-line");
  await expect(saved).toBeVisible();
  await pointAndClick(window, saved.getByTestId("annotation-export-show"));
  await expect.poll(() => pathsShown(app)).toHaveLength(1);
  await pointAndClick(window, saved.getByTestId("annotation-export-open"));
  await expect.poll(() => pathsOpened(app)).toEqual(await pathsShown(app));
  const [file = ""] = await pathsOpened(app);
  expect(await readFile(file, "utf8")).toContain("Ask whether the 4% covers the roof.");

  // Its menu, in the shared order, in the words the interface uses: a note, not a Mind.
  await row.click({ button: "right" });
  await expect(window.getByTestId("annotation.collect")).toContainText("Collect into a note");
  await window.keyboard.press("Escape");

  // Delete, with Undo that puts it back: back in the Document's tab.
  await openDocumentAt(window, { documentId: await documentIdOf(window) });
  await openPanel(window, window.getByTestId("viewer"));
  await pointAndClick(window, row.getByTestId("annotation-row-delete"));
  await expect(panel.getByTestId("annotation-row")).toHaveCount(0);
  await expect(window.getByTestId("undo-line")).toContainText("Deleted a highlight");
  await window.keyboard.press("ControlOrMeta+z");
  await expect(panel.getByTestId("annotation-row")).toHaveCount(1);

  // The keyboard's own way: its row focused, the command from ⌘K, and ⌘Z puts it back.
  await row.getByTestId("annotation-quote").focus();
  await runCommand(window, "annotation.delete", "Delete highlight");
  await expect(panel.getByTestId("annotation-row")).toHaveCount(0);
  await window.keyboard.press("ControlOrMeta+z");
  await expect(panel.getByTestId("annotation-row")).toHaveCount(1);
});

test("by the keyboard: ⌘K highlights the selection and finds a highlight's words and a note's words", async () => {
  const { app, window, viewer } = await openMarkdown();
  const words = "18 months from notice";

  // The selection, then ⌘K's own command: no mouse touches the menu.
  await slideSelect(window, paragraph(viewer, words), words);
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("viewer-selection-menu")).toHaveCount(0);
  // The first drag's words are still selected: a press inside them would drag them, so clear.
  await clearSelection(window);
  await slideSelect(window, paragraph(viewer, words), words);
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
  await runCommand(window, "viewer.selection.highlight", "Highlight the selected text");
  await expect(viewer.locator("[data-annotation-id]").first()).toContainText(words);

  // A note, with the keyboard: its mark is focused and Enter opens it, and Enter again edits it.
  await noteMark(viewer).focus();
  await window.keyboard.press("Enter");
  const popover = window.getByTestId("annotation-note");
  await expect(popover).toBeVisible();
  await popover.getByTestId("annotation-note-start").focus();
  await window.keyboard.press("Enter");
  await window.keyboard.type("Check the notice period with the client.");
  // Esc while ⌘Enter's save is still on its way closes the note too, and the note is kept (#1741).
  await controlReads(app, "core:updateAnnotation", { hold: 1 });
  await window.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(() => controlReads(app, "core:updateAnnotation", {})).toBe(1);
  await window.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await controlReads(app, "core:updateAnnotation", { settle: "resolve" });

  // ⌘K finds the note's words, and the highlight's.
  await window.keyboard.press("ControlOrMeta+k");
  await window.getByTestId("palette-search").fill("notice period");
  const found = window.locator('[data-testid="palette-item"][data-kind="annotation"]');
  await expect(found.first()).toBeVisible();
  await expect(found.first()).toContainText("Costs");
  await window.keyboard.press("Escape");

  await window.keyboard.press("ControlOrMeta+k");
  await window.getByTestId("palette-search").fill("18 months");
  await expect(
    window.locator('[data-testid="palette-item"][data-kind="annotation"]').first(),
  ).toBeVisible();
  await window.keyboard.press("Escape");
});

test("the comment's own keys work on words selected in the viewer", async () => {
  const { window, viewer } = await openMarkdown();
  const words = "4% is held";
  await slideSelect(window, paragraph(viewer, words), words);
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();

  await window.keyboard.press(process.platform === "darwin" ? "Alt+Meta+m" : "Control+Alt+m");

  const popover = window.getByTestId("annotation-note");
  await expect(popover).toBeVisible();
  await expect(popover.getByTestId("annotation-note-field")).toBeFocused();
  await expect(viewer.locator("[data-annotation-id]").first()).toContainText(words);
  await window.keyboard.press("Escape");
});

test("in Chinese: the menu, the panel and search are in Chinese", async () => {
  const { window, viewer } = await openMarkdown("zh-CN", CHINESE, "预算.md");
  await slideSelect(window, paragraph(viewer, "应急费按 4% 预留"), "应急费按 4% 预留");
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
  await expect(window.getByTestId("viewer-selection-highlight")).toContainText("高亮");
  await pointAndClick(window, window.getByTestId("viewer-selection-highlight"));
  await expect(viewer.locator("[data-annotation-id]").first()).toContainText("应急费");

  const panel = await openPanel(window, viewer);
  await expect(panel).toContainText("高亮和批注");
  const row = panel.getByTestId("annotation-row").first();
  await expect(row).toContainText("应急费");
  await row.click({ button: "right" });
  await expect(window.getByTestId("annotation.collect")).toContainText("收进新笔记");
  await window.keyboard.press("Escape");

  await pointAndClick(window, noteMark(viewer));
  const popover = window.getByTestId("annotation-note");
  await pointAndClick(window, popover.getByTestId("annotation-note-start"));
  await window.keyboard.type("问一下屋顶是否包含在内。");
  await pointAndClick(window, popover.getByTestId("annotation-note-save"));
  await window.keyboard.press("Escape");

  await window.keyboard.press("ControlOrMeta+k");
  await window.getByTestId("palette-search").fill("屋顶");
  await expect(
    window.locator('[data-testid="palette-item"][data-kind="annotation"]').first(),
  ).toBeVisible();
});

test("Add to note and Collect into a Mind give quotes whose Citations are found", async () => {
  const { window, viewer } = await openMarkdown("en", MARKDOWN, "Costs.md", { mind: true });
  await highlight(window, viewer, "4% is held");

  // Add to note, from the note's popover, at the Mind's cursor.
  await pointAndClick(window, noteMark(viewer));
  const popover = window.getByTestId("annotation-note");
  await pointAndClick(window, popover.getByTestId("annotation-add-to-note"));
  const quote = frontMind(window).locator("blockquote").first();
  await expect(quote).toContainText("4% is held");
  await expect(quote.getByTestId("citation-chip")).toHaveAttribute("data-check", "found");

  // Collect into a Mind, from the highlight's own menu: a new Mind, a section for the Document,
  // and its quote there with a Citation that is found.
  const before = await (await coreOf(window)).evaluate(async (core) =>
    (await core.listMinds()).map((mind) => mind.id),
  );
  const panel = await openPanel(window, viewer);
  const row = panel.getByTestId("annotation-row").first();
  await row.click({ button: "right" });
  await pointAndClick(window, row.locator('[data-testid="annotation.collect"]').first());
  let collectedMindId = "";
  await expect
    .poll(async () => {
      const ids = await (await coreOf(window)).evaluate(async (core) =>
        (await core.listMinds()).map((mind) => mind.id),
      );
      collectedMindId = ids.find((id) => !before.includes(id)) ?? "";
      return collectedMindId;
    })
    .not.toBe("");
  const collectedMind = window.locator(
    `[data-testid="mind-pane"][data-mind-id="${collectedMindId}"]`,
  );
  await expect(collectedMind.locator("h2").filter({ hasText: "Costs" })).toBeVisible();
  const collected = collectedMind.locator("blockquote").first();
  await expect(collected).toContainText("4% is held");
  await expect(collected.getByTestId("citation-chip")).toHaveAttribute("data-check", "found");
});

test("Add to note with no Note open makes one, holding the quote with a found Citation", async () => {
  const { window, viewer } = await openMarkdown();
  await highlight(window, viewer, "4% is held");

  const panel = await openPanel(window, viewer);
  const row = panel.getByTestId("annotation-row").first();
  await row.click({ button: "right" });
  await pointAndClick(window, row.locator('[data-testid="annotation.addToNote"]').first());

  const quote = frontMind(window).locator("blockquote").first();
  await expect(quote).toContainText("4% is held");
  await expect(quote.getByTestId("citation-chip")).toHaveAttribute("data-check", "found");
});

test("a PDF highlight selected across a page break is drawn on both pages", async () => {
  const path = join(sources, "Break.pdf");
  await writeFile(
    path,
    buildPdf([
      // A sentence that runs on over the break: the end of one page, the start of the next.
      { placed: [{ text: "The recovery peaks in the second quarter", x: 72, y: 60, size: 11 }] },
      { lines: ["of the year, as Table 3 shows."] },
    ]),
  );
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await addDocuments(window, [path]);
  await expectReadyDocuments(window, 1);
  await openDocumentAt(window, { documentId: await documentIdOf(window) });
  const viewer = window.getByTestId("viewer");
  const page1 = viewer.locator('[data-page-number="1"] .textLayer');
  const page2 = viewer.locator('[data-page-number="2"] .textLayer');
  await viewer.getByTestId("pdf-scroller").evaluate((scroller) => {
    const first = scroller.querySelector('[data-page-number="1"]');
    if (!first) return;
    const bottom =
      first.getBoundingClientRect().bottom -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop;
    scroller.scrollTop = bottom - scroller.clientHeight / 2;
  });
  await expect(page1).toContainText("The recovery peaks");
  await expect(page2).toContainText("of the year");

  // Both ends are in view, as a person needs them to drag from one to the other: a press above
  // the page lands outside the viewer and never opens its menu.
  const view = await viewer.getByTestId("pdf-scroller").boundingBox();
  if (!view) throw new Error("The viewer's scroller isn't shown.");
  for (const [line, words] of [
    [page1, "in the second quarter"],
    [page2, "of the year"],
  ] as const) {
    const { start, end } = await wordsBox(line, words);
    expect(start.y).toBeGreaterThan(view.y);
    expect(end.y).toBeLessThan(view.y + view.height);
  }

  await slideSelect(window, page1, "in the second quarter", {
    line: page2,
    words: "of the year",
  });
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
  await pointAndClick(window, window.getByTestId("viewer-selection-highlight-yellow"));

  // The one highlight's words are on both pages, so both carry its mark.
  const marks = viewer.locator("[data-annotation-id]");
  await expect(marks).toHaveCount(2);
  await expect(marks.nth(0)).toContainText("in the second quarter");
  await expect(marks.nth(1)).toContainText("of the year");

  // Its row goes to it, rather than saying its words are not in this version.
  const panel = await openPanel(window, viewer);
  await pointAndClick(window, panel.getByTestId("annotation-quote").first());
  await expect(panel).not.toContainText("Text not found in this version");
});

test("a PDF's area is highlighted from ⌘K, drawn as a region, listed with its words, and Undo takes it back", async () => {
  const path = join(sources, "Region.pdf");
  await writeFile(
    path,
    buildPdf([
      {
        lines: ["The recovery peaks in the second quarter", "of the year, as Table 3 shows."],
      },
    ]),
  );
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  // An AI of the User's, so the toolbar keeps the area pick: with none it offers no Ask (#3764).
  await connectOwnAiStandIn(window);
  await addDocuments(window, [path]);
  await expectReadyDocuments(window, 1);
  await openDocumentAt(window, { documentId: await documentIdOf(window) });
  const viewer = window.getByTestId("viewer");
  const page = viewer.locator('[data-page-number="1"]');
  await expect(page).toHaveAttribute("data-drawn", "true");

  // ⌘K starts the pick whose release makes a highlight, not a Question.
  await runCommand(window, "viewer.area.highlight", "Highlight an area");
  await expect(viewer.getByTestId("viewer-area-select")).toHaveAttribute("aria-pressed", "true");
  const line = page.locator(".textLayer span").filter({ hasText: "The recovery peaks" }).first();
  const box = await line.boundingBox();
  if (!box) throw new Error("The page's line isn't in view.");
  await window.mouse.move(box.x + 1, box.y + 1, { steps: 4 });
  await window.mouse.down();
  await window.mouse.move(box.x + box.width - 1, box.y + box.height - 1, { steps: 10 });
  await window.mouse.up();

  // The region is washed in the colour, the pick is done, and its row quotes the words in it.
  const wash = viewer.getByTestId("annotation-area");
  await expect(wash).toHaveCount(1);
  await expect(viewer.getByTestId("viewer-area-select")).toHaveAttribute("aria-pressed", "false");
  const panel = await openPanel(window, viewer);
  const row = panel.getByTestId("annotation-row").first();
  await expect(row).toContainText("The recovery peaks");
  await expect(row).toContainText("p. 1");

  // Undo takes the highlight back.
  await window.keyboard.press("ControlOrMeta+z");
  await expect(wash).toHaveCount(0);
  await expect(panel.getByTestId("annotation-row")).toHaveCount(0);
  await app.close();
});

/** How many of the page's drawn pixels under `target` are ink. */
async function inkUnder(page: Locator, target: Locator): Promise<number> {
  const box = await target.boundingBox();
  if (!box) throw new Error("The mark isn't in view.");
  return page.evaluate((element, at) => {
    const canvas = element.querySelector("canvas");
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return -1;
    const sheet = canvas.getBoundingClientRect();
    const ratio = canvas.width / sheet.width;
    const x = Math.max(0, Math.floor((at.x - sheet.left) * ratio));
    const y = Math.max(0, Math.floor((at.y - sheet.top) * ratio));
    const width = Math.min(canvas.width - x, Math.ceil(at.width * ratio));
    const height = Math.min(canvas.height - y, Math.ceil(at.height * ratio));
    if (width <= 0 || height <= 0) return 0;
    const pixels = context.getImageData(x, y, width, height).data;
    let ink = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      // Small words are drawn grey at their edges: anything darker than the paper is ink.
      if ((pixels[index] as number) < 200) ink++;
    }
    return ink;
  }, box);
}

/** `target`'s box as fractions of `page`'s. */
async function placeOn(page: Locator, target: Locator) {
  const sheet = await page.boundingBox();
  const box = await target.boundingBox();
  if (!sheet || !box) throw new Error("The page or the mark isn't in view.");
  return {
    x: (box.x - sheet.x) / sheet.width,
    y: (box.y - sheet.y) / sheet.height,
    width: box.width / sheet.width,
    height: box.height / sheet.height,
  };
}

test("on a turned page and a page Fit width drew smaller, a highlight lands on its words and an area highlight stays where it was drawn (#1464)", async () => {
  const path = join(sources, "Ledger.pdf");
  await writeFile(
    path,
    buildPdf([
      { lines: ["Harbour ledger"] },
      { lines: ["Rotated ledger column", "Berth 7 rotated total 1,204"], rotation: 90 },
      {
        lines: ["Wide ledger"],
        placed: [{ text: "Right edge total 4,812", x: 1060, y: 400 }],
        size: [1224, 792],
      },
    ]),
  );
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await addDocuments(window, [path]);
  await expectReadyDocuments(window, 1);
  await openDocumentAt(window, { documentId: await documentIdOf(window) });
  const viewer = window.getByTestId("viewer");

  for (const [number, words, area] of [
    [2, "Berth 7 rotated total 1,204", "Rotated ledger column"],
    [3, "Right edge total 4,812", "Wide ledger"],
  ] as const) {
    await window.getByTestId("pdf-page-number").fill(String(number));
    await window.getByTestId("pdf-page-number").press("Enter");
    const page = viewer.locator(`[data-page-number="${number}"]`);
    await expect(page).toHaveAttribute("data-drawn", "true");
    const line = (text: string) =>
      page.locator(".textLayer span").filter({ hasText: text }).first();
    await expect(line(words)).toBeInViewport();

    // Words selected along their line from inside it, as a person drags over them: down a
    // turned page's. A press that lands between glyphs can anchor the selection elsewhere: again.
    await expect(async () => {
      await clearSelection(window);
      const box = await line(words).boundingBox();
      if (!box) throw new Error("The words aren't in view.");
      const across = box.width >= box.height;
      const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await window.mouse.move(across ? box.x + 2 : middle.x, across ? middle.y : box.y + 2, {
        steps: 4,
      });
      await window.mouse.down();
      await window.mouse.move(
        across ? box.x + box.width - 2 : middle.x,
        across ? middle.y : box.y + box.height - 2,
        { steps: 12 },
      );
      await window.mouse.up();
      const selected = (await window.evaluate(() => getSelection()?.toString())) ?? "";
      expect(selected).toContain("total");
      expect(words).toContain(selected.trim());
    }).toPass();
    await pointAndClick(window, window.getByTestId("viewer-selection-highlight-yellow"));
    const mark = page.locator("[data-annotation-id]").first();
    await expect(mark).toContainText("total");
    await expect(page.locator("[data-annotation-id]")).toHaveCount(1);
    // Kept by its words, the highlight lies on their ink.
    expect(await inkUnder(page, mark)).toBeGreaterThan(20);

    // Kept by its place on the page, an area highlight stays where it was drawn, through a zoom.
    await runCommand(window, "viewer.area.highlight", "Highlight an area");
    const region = await line(area).boundingBox();
    if (!region) throw new Error("The area's words aren't in view.");
    await window.mouse.move(region.x - 6, region.y - 6, { steps: 4 });
    await window.mouse.down();
    await window.mouse.move(region.x + region.width + 6, region.y + region.height + 6, {
      steps: 10,
    });
    await window.mouse.up();
    const wash = viewer.getByTestId("annotation-area");
    await expect(wash).toHaveCount(1);
    const drawn = await placeOn(page, wash);
    expect(await inkUnder(page, wash)).toBeGreaterThan(20);
    await window.getByTestId("pdf-zoom-in").click();
    await expect(window.getByTestId("pdf-fit-width")).toHaveAttribute("aria-pressed", "false");
    await expect(async () => {
      const zoomed = await placeOn(page, wash);
      for (const side of ["x", "y", "width", "height"] as const) {
        expect(Math.abs(zoomed[side] - drawn[side])).toBeLessThan(0.005);
      }
    }).toPass();
    await window.getByTestId("pdf-fit-width").click();
    await window.keyboard.press("ControlOrMeta+z");
    await expect(wash).toHaveCount(0);
  }
  await app.close();
});

test("a PDF's own highlights and notes are shown, marked From the file, and a new version re-anchors or says the text is gone", async () => {
  const path = join(sources, "Rate cuts.pdf");
  const pdf = (text: string) =>
    buildPdf([
      {
        lines: [text],
        marks: [
          {
            subtype: "Highlight",
            rect: [72, 758, 300, 770],
            quadPoints: [72, 770, 300, 770, 72, 758, 300, 758],
            contents: "Compare with Table 3.",
            title: "Priya Raman",
            color: [1, 0.9, 0.2],
          },
          {
            subtype: "Text",
            rect: [320, 700, 340, 720],
            contents: "Check this figure.",
            title: "Priya Raman",
            color: [1, 1, 0],
          },
        ],
      },
    ]);
  await writeFile(path, pdf("Grocers studied across the eleven chains."));
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await addDocuments(window, [path]);
  await expectReadyDocuments(window, 1);
  const documentId = await documentIdOf(window);
  await openDocumentAt(window, { documentId });
  const viewer = window.getByTestId("viewer");
  // The header the menu belongs to is replaced once the file is read: open it on the settled one.
  await expect(viewer.locator('[data-page-number="1"]')).toHaveAttribute("data-drawn", "true");
  const panel = await openPanel(window, viewer);

  const row = panel.getByTestId("annotation-row").filter({ hasText: "Grocers" }).first();
  await expect(row).toContainText("Grocers studied across the eleven chains.");
  await expect(row.getByTestId("annotation-from-file")).toContainText("From the file");
  await expect(row).toContainText("Compare with Table 3.");
  await expect(viewer.locator("[data-annotation-id]").first()).toContainText("Grocers");

  // The file's sticky note has no words to draw: its row opens its note, and says nothing of
  // words that a version lost.
  const sticky = panel
    .getByTestId("annotation-row")
    .filter({ hasText: "Check this figure." })
    .first();
  await pointAndClick(window, sticky.getByTestId("annotation-row-edit"));
  await expect(panel.getByTestId("annotation-row-field")).toHaveValue("Check this figure.");
  await expect(panel).not.toContainText("This version doesn’t have the words");

  // A new version that still has the words: kept, re-anchored.
  await writeVersion(
    window,
    path,
    pdf("Grocers studied across the eleven chains. Margins held steady."),
  );
  await expect(
    window
      .getByTestId("annotations-panel")
      .getByTestId("annotation-row")
      .filter({ hasText: "Grocers" })
      .first(),
  ).toContainText("Grocers");

  // A version whose words the User's own highlight had: it stays, saying they are gone.
  const fresh = window.getByTestId("viewer");
  const layer = fresh.locator('[data-page-number="1"] .textLayer');
  await expect(layer).toContainText("Margins held steady");
  await slideSelect(window, layer, "Margins held steady");
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
  await pointAndClick(window, window.getByTestId("viewer-selection-highlight-yellow"));
  await writeVersion(window, path, pdf("Only these words are left on the page."));
  await expect
    .poll(async () =>
      (await coreOf(window)).evaluate(
        async (core, id) =>
          (await core.listAnnotations(id)).some((annotation) => annotation.missing),
        documentId,
      ),
    )
    .toBe(true);
  await openPanel(window, window.getByTestId("viewer"));
  await expect(
    window.getByTestId("annotations-panel").getByTestId("annotation-missing").first(),
  ).toContainText("Text not found in this version");
});

test("a plain-text Document draws its highlight and its comment mark", async () => {
  const path = join(sources, "Notes.txt");
  await writeFile(path, "First line of the note.\nSecond line of it.\n");
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await addDocuments(window, [path]);
  await expectReadyDocuments(window, 1);
  await openDocumentAt(window, { documentId: await documentIdOf(window) });
  const viewer = window.getByTestId("viewer");
  await expect(viewer.getByTestId("viewer-text")).toBeVisible();

  const words = "First line of the note.";
  const line = viewer.locator("[data-unit]").filter({ hasText: words }).first();
  await slideSelect(window, line, words);
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
  await pointAndClick(window, window.getByTestId("viewer-selection-highlight-yellow"));
  await expect(viewer.locator("[data-annotation-id]").first()).toContainText(words);

  await pointAndClick(window, viewer.locator("[data-annotation-note]").first());
  await expect(window.getByTestId("annotation-note")).toBeVisible();
  await window.keyboard.press("Escape");

  // A version without its words says so above the page, with the way to the list that keeps them.
  await writeVersion(window, path, Buffer.from("Nothing of it is left.\n"));
  const lost = viewer.getByTestId("viewer-lost-highlights");
  await expect(lost).toContainText("1 highlight isn’t on the page");
  await pointAndClick(window, viewer.getByTestId("viewer-lost-highlights-show"));
  await expect(
    window.getByTestId("annotations-panel").getByTestId("annotation-missing"),
  ).toHaveCount(1);
  await expect(lost).toHaveCount(0);

  // The next version without them says so again; dismissed, the line goes and the file stays.
  const tab = window.getByTestId("document-tab").locator("..");
  await tab.getByTestId("tab-close").first().click();
  await expect(viewer).toHaveCount(0);
  await openDocumentAt(window, { documentId: await documentIdOf(window) });
  await expect(viewer.getByTestId("viewer-text")).toContainText("Nothing of it is left.");
  await expect(lost).toHaveCount(0);
  await writeVersion(window, path, Buffer.from("Nor is any of it here.\n"));
  await expect(lost).toContainText("1 highlight isn’t on the page");
  await pointAndClick(window, viewer.getByTestId("viewer-lost-highlights-dismiss"));
  await expect(lost).toHaveCount(0);
  await expect(viewer.getByTestId("viewer-text")).toContainText("Nor is any of it here.");
  await app.close();
});

test("a PDF zoom closes a selection's menu with its words", async () => {
  const path = join(sources, "Zoom.pdf");
  await writeFile(path, buildPdf([{ lines: ["The recovery peaks in the second quarter."] }]));
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await addDocuments(window, [path]);
  await expectReadyDocuments(window, 1);
  await openDocumentAt(window, { documentId: await documentIdOf(window) });
  const viewer = window.getByTestId("viewer");
  const page = viewer.locator('[data-page-number="1"]');
  await expect(page).toHaveAttribute("data-drawn", "true");

  const words = "The recovery peaks";
  const line = page.locator(".textLayer span").filter({ hasText: words }).first();
  await slideSelect(window, line, words);
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();

  const box = await line.boundingBox();
  if (!box) throw new Error("The line isn't in view.");
  await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await window.keyboard.down("Control");
  await window.mouse.wheel(0, -100);
  await window.keyboard.up("Control");
  await expect(window.getByTestId("viewer-selection-menu")).toHaveCount(0);
  await app.close();
});

/**
 * The width of the last viewer, or of the one in the first group, through the layout's split: a
 * Mind or another viewer must be beside it for two groups. The window buttons' room keeps the last
 * group from being narrower than 439 on Windows, and the first than 416 on a Mac.
 */
async function viewerWidth(window: Page, wanted: number, first = false): Promise<void> {
  await window.evaluate(
    async ([width, first]) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const layout = await bridge.getLayout("main");
      const groups = document.querySelector('[data-testid="tab-groups"]');
      if (!groups) throw new Error("No groups.");
      const room = groups.getBoundingClientRect().width - 1;
      if (room - width <= 0)
        throw new Error(`The viewer width ${width} leaves no room in ${room}.`);
      const viewerAt = first
        ? 0
        : layout.groups.findLastIndex((group) =>
            group.tabs.some((tab) => tab.item.kind === "document"),
          );
      const widths = viewerAt === 0 ? [width, room - width] : [room - width, width];
      await bridge.changeLayout("main", { type: "resize", widths });
    },
    [wanted, first] as const,
  );
  const viewers = window.getByTestId("viewer");
  const viewer = first ? viewers.first() : viewers.last();
  await expect.poll(async () => (await viewer.boundingBox())?.width ?? 0).toBeCloseTo(wanted, 0);
}

test("the list takes the page's place below 760 and sits beside it from 760, in English and Chinese", async () => {
  const { app, window, viewer } = await openMarkdown("en", MARKDOWN, "Costs.md", { mind: true });
  await setWindowSize(app, window, 2000, 900);
  const header = viewer.getByTestId("viewer-header");
  const ensureViewer = async () => {
    if (await header.isVisible()) return;
    // The Document's own tab in its group: no new layout, so the two groups stay for the widths.
    await pointAndClick(window, window.getByRole("tab", { name: "Costs" }).first());
    await expect(header).toBeVisible();
  };
  const words = "4% is held";
  await highlight(window, viewer, words);
  const panel = window.getByTestId("annotations-panel");
  const panelClose = window.getByTestId("annotations-close");
  const close = async () => {
    if (await panel.isVisible()) await pointAndClick(window, panelClose);
    await expect(panel).toHaveCount(0);
  };
  const listName = (language: "en" | "zh-CN") =>
    language === "en" ? "Close the list" : "关闭列表";

  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    for (const width of [700, 760, 900]) {
      await viewerWidth(window, width);
      await ensureViewer();
      await close();
      await openPanel(window, viewer);
      await expect(panel).toBeVisible();
      expect((await header.boundingBox())?.height, `header at ${width}`).toBe(36);
      await expect(header.getByTestId("document-file-menu").first()).toBeVisible();
      await pointAndClick(window, header.getByTestId("document-file-menu").first());
      await expect(window.getByTestId("document.openExternally").first()).toBeVisible();
      await window.keyboard.press("Escape");
      if (width < 760) {
        await expect(panel).toHaveClass(/annotations-panel--in-place/);
        const panelBox = await panel.boundingBox();
        const headerBox = await header.boundingBox();
        if (!panelBox || !headerBox) throw new Error("The list or the toolbar has no box.");
        expect(panelBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1);
        // The page's own controls are out of reach; the list's own stay live.
        await expect(header.locator("[inert]")).toHaveCount(1);
        await pointAndClick(window, header.getByTestId("document-file-menu").first());
        await expect(window.getByTestId("document.openExternally").first()).toBeEnabled();
        await window.keyboard.press("Escape");
      } else {
        await expect(panel).not.toHaveClass(/annotations-panel--in-place/);
        const pageBox = await viewer.getByTestId("viewer-text").boundingBox();
        const panelBox = await panel.boundingBox();
        if (!pageBox || !panelBox) throw new Error("The page or the list has no box.");
        expect(pageBox.x + pageBox.width).toBeLessThanOrEqual(panelBox.x + 1);
      }
      await expect(panelClose, `${language} at ${width}`).toHaveAttribute(
        "aria-label",
        listName(language),
      );

      // Its ×.
      await expect(panelClose).toBeVisible();
      await pointAndClick(window, panelClose);
      await expect(panel).toHaveCount(0);
      // Esc, from the list.
      await openPanel(window, viewer);
      await window.getByTestId("annotations-list").click();
      await window.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await openPanel(window, viewer);
      await pointAndClick(window, panelClose);
      await expect(panel).toHaveCount(0);
    }
  }

  // Choosing an item shows the page at its highlight.
  await viewerWidth(window, 700);
  await ensureViewer();
  await expect(panel).toHaveCount(0);
  await openPanel(window, viewer);
  await pointAndClick(window, panel.getByTestId("annotation-quote").first());
  await expect(panel).toHaveCount(0);
  await expect(viewer.locator("[data-annotation-id]").first()).toContainText(words);

  // Resizing: a widened in-place list becomes the pane; a narrowed pane closes and keeps the page.
  await openPanel(window, viewer);
  await expect(panel).toHaveClass(/annotations-panel--in-place/);
  await viewerWidth(window, 800);
  await ensureViewer();
  await expect(panel).not.toHaveClass(/annotations-panel--in-place/);
  await close();
  await openPanel(window, viewer);
  await expect(panel).not.toHaveClass(/annotations-panel--in-place/);
  await viewerWidth(window, 700);
  await ensureViewer();
  await expect(panel).toHaveCount(0);
  await expect(viewer.getByTestId("viewer-text")).toBeVisible();
});

const LONG_MARKDOWN = `${MARKDOWN}\n${Array.from(
  { length: 40 },
  (_, index) => `## Filler ${index}\n\nFiller paragraph number ${index} of the page.`,
).join("\n\n")}\n`;

test("with a Note open, a ⌘K highlight and the Document's menu open the list", async () => {
  const { app, window, viewer } = await openMarkdown("en", MARKDOWN, "Costs.md", { mind: true });
  await setWindowSize(app, window, 2000, 900);
  const words = "4% is held";
  await highlight(window, viewer, words);

  // Close the Document's tab and work from the Note: ⌘K's highlight result must open both.
  await pointAndClick(window, viewer.getByTestId("viewer-header"));
  await window.keyboard.press("ControlOrMeta+w");
  await expect(window.getByTestId("viewer")).toHaveCount(0);
  await expect(window.getByTestId("mind-editor")).toBeVisible();
  await pointAndClick(window, window.getByTestId("mind-editor"));

  // ⌘K finds the highlight; choosing it opens the Document beside the Note with its list.
  await window.keyboard.press("ControlOrMeta+k");
  await window.getByTestId("palette-search").fill(words);
  await pointAndClick(
    window,
    window.locator('[data-testid="palette-item"][data-kind="annotation"]').first(),
  );
  await expect(window.getByTestId("annotations-panel")).toBeVisible();
  await pointAndClick(window, window.getByTestId("annotations-close"));

  // The Document's own menu does the same from the Note's side.
  const shown = window.getByTestId("viewer").first();
  await pointAndClick(window, shown.getByTestId("document-file-menu").first());
  await pointAndClick(window, window.getByTestId("document.showAnnotations").first());
  await expect(window.getByTestId("annotations-panel")).toBeVisible();
  await app.close();
});

test("the swatches keep their own keys, and the page takes the focus after", async () => {
  const { window, viewer } = await openMarkdown();
  const words = "4% is held";
  const selectAgain = async () => {
    await clearSelection(window);
    await slideSelect(window, paragraph(viewer, words), words);
    await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
  };
  await selectAgain();
  await window.getByTestId("viewer-selection-highlight-pink").focus();
  await window.keyboard.press("Enter");
  await expect(viewer.locator("[data-annotation-id]").first()).toHaveClass(/pink/);
  expect(
    await window.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? ""),
  ).toBe("viewer");

  await selectAgain();
  await window.getByTestId("viewer-selection-highlight-purple").focus();
  await window.keyboard.press(" ");
  await expect(viewer.locator("[data-annotation-id]").last()).toHaveClass(/purple/);
  await window.keyboard.press("Escape");
});

test("two viewers of one Document keep their own lists, in English and Chinese", async () => {
  const { app, window } = await openMarkdown("en", MARKDOWN, "Costs.md");
  await setWindowSize(app, window, 2000, 900);
  await splitFromTabMenu(window);
  const viewers = window.getByTestId("viewer");
  await expect(viewers).toHaveCount(2);

  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    await viewerWidth(window, 760);
    const left = viewers.nth(0);
    const right = viewers.nth(1);
    // One viewer's list opens in that viewer only; the same Document's other viewer is untouched.
    await openPanel(window, right);
    await expect(window.getByTestId("annotations-panel")).toHaveCount(1);
    await expect(right.getByTestId("annotations-panel")).toBeVisible();
    await expect(left.getByTestId("annotations-panel")).toHaveCount(0);
    // Move to the other viewer before the next frame, while the old list is returning focus.
    const menu = left.getByTestId("document-file-menu").first();
    await right.getByTestId("annotations-close").evaluate(
      (close: HTMLButtonElement, target) => {
        close.click();
        target.focus();
        return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      },
      await menu.elementHandle(),
    );
    await expect(window.getByTestId("annotations-panel")).toHaveCount(0);
    await expect(menu).toBeFocused();
    await openPanel(window, left);
    await expect(window.getByTestId("annotations-panel")).toHaveCount(1);
    await expect(left.getByTestId("annotations-panel")).toBeVisible();
    await expect(right.getByTestId("annotations-panel")).toHaveCount(0);
    await pointAndClick(window, window.getByTestId("annotations-close"));
    await expect(menu).toBeFocused();

    // A narrow copy never disables or closes the wide viewer's list.
    await viewerWidth(window, 418, true);
    await openPanel(window, right);
    await expect(right.getByTestId("annotations-panel")).toBeVisible();
    await expect(left.getByTestId("annotations-panel")).toHaveCount(0);
    await expect(window.getByTestId("annotations-panel")).toHaveCount(1);
    await pointAndClick(window, window.getByTestId("annotations-close"));

    // The focused wide viewer's menu and ⌘K open its own list, not the narrow one's.
    await pointAndClick(window, right);
    await pointAndClick(window, right.getByTestId("document-file-menu").first());
    await pointAndClick(window, window.getByTestId("document.showAnnotations").first());
    await expect(right.getByTestId("annotations-panel")).toBeVisible();
    await expect(window.getByTestId("annotations-panel")).toHaveCount(1);
    await pointAndClick(window, window.getByTestId("annotations-close"));
    await runCommand(
      window,
      "document.showAnnotations",
      language === "en"
        ? "Show this Document’s highlights and comments"
        : "显示这个文档的高亮和批注",
    );
    await expect(right.getByTestId("annotations-panel")).toBeVisible();
    await expect(window.getByTestId("annotations-panel")).toHaveCount(1);
    await pointAndClick(window, window.getByTestId("annotations-close"));

    // The narrow viewer's menu says why its list cannot open.
    await pointAndClick(window, left.getByTestId("viewer-header"));
    await pointAndClick(window, left.getByTestId("document-file-menu").first());
    const item = window.getByTestId("document.showAnnotations").first();
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveAttribute("title", /too narrow|窗口太窄/i);
    await window.keyboard.press("Escape");
  }
  await app.close();
});

test("the in-place list fills the viewer, scrolls, and its × closes it", async () => {
  const { app, window, viewer } = await openMarkdown("en", LONG_MARKDOWN, "Long.md", {
    mind: true,
  });
  await setWindowSize(app, window, 2000, 900);
  const documentId = await documentIdOf(window);
  await (await coreOf(window)).evaluate(async (core, id) => {
    for (let index = 0; index < 15; index++) {
      await core.createAnnotation({
        documentId: id,
        parts: [{ unit: null, text: `Filler paragraph number ${index} of the page.` }],
        colour: "yellow",
      });
    }
  }, documentId);
  const header = viewer.getByTestId("viewer-header");
  const showViewer = async () => {
    if (!(await header.isVisible())) {
      await pointAndClick(window, window.getByRole("tab", { name: "Long" }).first());
    }
  };
  await viewerWidth(window, 700);
  await showViewer();
  await openPanel(window, viewer);
  const panel = window.getByTestId("annotations-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveClass(/annotations-panel--in-place/);

  const viewerBox = await viewer.boundingBox();
  const panelBox = await panel.boundingBox();
  if (!viewerBox || !panelBox) throw new Error("The viewer or the list has no box.");
  expect(panelBox.y + panelBox.height).toBeGreaterThanOrEqual(viewerBox.y + viewerBox.height - 2);

  const list = window.getByTestId("annotations-list");
  expect(
    await list.evaluate((element) => element.scrollHeight > element.clientHeight),
    "the list is longer than its room",
  ).toBe(true);
  await list.evaluate((element) => {
    element.scrollTop = 200;
  });
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await pointAndClick(window, window.getByTestId("annotations-close"));
  await expect(panel).toHaveCount(0);
  await app.close();
});

test("a selection's menu follows its words on a scroll and a resize", async () => {
  const { app, window, viewer } = await openMarkdown("en", LONG_MARKDOWN, "Long.md");
  const words = "The programme allows 18 months";
  const line = paragraph(viewer, "The programme allows 18 months");
  await slideSelect(window, line, words);
  const menu = window.getByTestId("viewer-selection-menu");
  await expect(menu).toBeVisible();
  const before = await menu.boundingBox();
  if (!before) throw new Error("The menu has no box.");

  const scroller = viewer.getByTestId("viewer-text");
  await scroller.evaluate((element) => {
    element.scrollTop += 120;
  });
  await expect
    .poll(async () => before.y - ((await menu.boundingBox())?.y ?? before.y))
    .toBeGreaterThan(80);

  await setWindowSize(app, window, 1200, 900);
  await expect
    .poll(async () => {
      const menuBox = await menu.boundingBox();
      const lineBox = await line.boundingBox();
      if (!menuBox || !lineBox) return 999;
      return menuBox.y - lineBox.y;
    })
    .toBeLessThan(80);
  await expect(menu).toBeVisible();
});

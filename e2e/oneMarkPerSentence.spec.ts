import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkCard,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  paintOf,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showEveryCheckResult,
  slideSelect,
  tokenColor,
} from "./app";
import {
  checkSelectionOnOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "./ownAiStandIn";

/*
 * The margin holds one mark per sentence, its verdict (#1112); a Citation's own state shows on
 * its marker in the text: neutral when its quote is found, warning when it isn't, error when the
 * Document now says otherwise. Colour is never the only signal: every state but found has its
 * icon on the marker ("?" for a quote that isn't there, never the "!" of an unsupported sentence). One page holds a supported sentence, an unsupported one with two found
 * Citations, a contradicted one, a supported one whose Citation isn't found, and two unchecked
 * ones: a quote that isn't found, and a Citation to a Document that is gone (can't check). The
 * own-AI stand-in (e2e/stress/noteOwnAiDriver.mjs) gives the verdicts. A ✓ stands only beside a
 * Citation that holds the Passage the check found, so the supported sentence whose Citation isn't
 * found reads Supported, not yet cited (#3019).
 */

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const SENTENCES = {
  supported: "Spring tides happen at new and full moon.",
  unsupported:
    "Harbours publish the times of high water every 12 months, and a scaling constraint applies.",
  contradicted: "Harbours publish the times of high water every 6 months.",
  supportedMissing: "Spring tides come at new moon and full moon, say the tide tables.",
  notFound: "The Moon raises two bulges of water on the Earth.",
  cantCheck: "A source that was deleted said the Earth has two bulges.",
  checking: "A check of this one is still on its way.",
};

const LANGUAGES = {
  en: {
    found: /Quote found/,
    twoFound: /2 quotes found on p\. 3/,
    notFound: /Quote not found/,
    contradicted: /Contradicted/,
    cantCheck: /Can’t check/,
    marks: [
      "Supported",
      "Needs a look · Unsupported",
      "Needs a look · Contradicted",
      "Supported, not yet cited",
    ].map((state) => `Sentence check: ${state}`),
    health: { look: "4 need a look", supported: "1 supported" },
  },
  "zh-CN": {
    found: /已在.*找到引文/,
    twoFound: /已在第 3 页找到 2 处引文/,
    notFound: /未在.*找到引文/,
    contradicted: /与文档矛盾/,
    cantCheck: /无法核对/,
    marks: ["有依据", "需要留意：无依据", "需要留意：与文档矛盾", "有依据，尚未引用"].map(
      (state) => `句子核对：${state}`,
    ),
    health: { look: "4 句需要留意", supported: "1 句有依据" },
  },
} as const;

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

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("The element isn't visible.");
  return found;
}

for (const language of ["en", "zh-CN"] as const) {
  const words = LANGUAGES[language];
  test(`a sentence has one mark in the margin, its verdict, and a Citation's state shows on its marker, at 1,440 and 900 px (${language})`, async () => {
    test.setTimeout(180_000);
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const claude = await installOwnAiDriverShim(ownBin);
    const { app, window } = await launchApp(dataDir, {
      ownAi: claude,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    const [tides] = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );
    const cite = (
      page: number,
      quote: string,
      check: string,
      checkReason: string | null = null,
    ) => ({
      type: "citation",
      attrs: {
        passageId: `passage-${page}`,
        documentId: tides?.id,
        documentName: "Tides",
        contentHash: tides?.contentHash,
        pageFrom: page,
        pageTo: page,
        location: null,
        quote,
        check,
        checkReason,
      },
    });
    const text = (value: string) => ({ type: "text", text: value });
    const paragraph = (...content: object[]) => ({ type: "paragraph", content });
    const springQuote = "Spring tides happen at new moon and at full moon.";
    const harbourQuote = "Harbours publish the times of high water every 12 months.";

    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
      },
      [
        paragraph(text(SENTENCES.supported), cite(2, springQuote, "found")),
        paragraph(
          text(SENTENCES.unsupported),
          cite(3, harbourQuote, "found"),
          cite(3, harbourQuote, "found"),
        ),
        paragraph(text(SENTENCES.contradicted), cite(3, harbourQuote, "contradicted")),
        paragraph(
          text(SENTENCES.supportedMissing),
          cite(2, "Neap tides pull the sea out.", "not-found", "quote-not-on-pages"),
        ),
        paragraph(
          text(SENTENCES.notFound),
          cite(2, "Neap tides pull the sea out.", "not-found", "quote-not-on-pages"),
        ),
        paragraph(text(SENTENCES.checking), cite(2, springQuote, "checking")),
        paragraph(text(SENTENCES.cantCheck), {
          ...cite(1, "Two bulges.", "found"),
          attrs: {
            ...cite(1, "Two bulges.", "found").attrs,
            documentId: "deleted-document",
            contentHash: "deleted-hash",
          },
        }),
      ],
    );
    const lines = editor.locator(":scope > p");
    const [supported, unsupported, contradicted, supportedMissing, notFound, checking, cantCheck] =
      [0, 1, 2, 3, 4, 5, 6].map((at) => lines.nth(at));
    if (
      !supported ||
      !unsupported ||
      !contradicted ||
      !supportedMissing ||
      !notFound ||
      !checking ||
      !cantCheck
    )
      throw new Error("No page.");

    // The first four sentences are checked; the last two are left alone.
    await slideSelect(window, supported, "Spring tides", {
      line: supportedMissing,
      words: "tide tables.",
    });
    await checkSelectionOnOwnAi(window, language);
    const marks = window.getByTestId("claim-mark");
    await expect(marks).toHaveCount(4, { timeout: 30_000 });
    // Every mark, the ✓ and the one that can be cited included, shows with every result (#3358).
    await showEveryCheckResult(window);
    // The local model checks the four sentences one at a time; wait for the run to finish before reading verdicts.
    await expect(window.locator('[data-testid="claim-mark"][data-check="checking"]')).toHaveCount(
      0,
      { timeout: 30_000 },
    );
    for (const [at, check] of [
      "supported",
      "unsupported",
      "contradicted",
      "not-checked",
    ].entries()) {
      await expect(marks.nth(at)).toHaveAttribute("data-check", check);
      await expect(marks.nth(at)).toHaveAccessibleName(words.marks[at] ?? "");
    }

    const margin = window.getByTestId("margin-checks");
    const [neutral, neutralInk, metaInk, warningWash, warning, errorWash, error] =
      await Promise.all(
        [
          "--color-chip",
          "--color-ink-secondary",
          "--color-ink-meta",
          "--color-warning-wash",
          "--color-warning",
          "--color-danger-wash",
          "--color-danger",
        ].map((token) => tokenColor(window, token)),
      );
    const iconOf = (marker: Locator) => marker.locator(".citation-marker-icon");

    for (const width of [1440, 900]) {
      await setWindowSize(app, window, width, 900);
      await window.mouse.move(2, 2);
      await motionSettled(window);
      // 900 px is under the 760px fold: the Mind's margins fold, and its marks move into the text.
      const folded = (await box(window.locator(".mind-column"))).width < 760;
      expect(folded, `a ${width}px window folds the Mind`).toBe(width === 900);

      // The four sentences' marks, none for a Citation, and none for the sentences that were
      // never checked; each is level with its sentence, and in the margin or in the text.
      await expect(margin.getByRole("button")).toHaveCount(4);
      await expect(marks).toHaveCount(4);
      const column = await editor.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const left = rect.left + Number.parseFloat(style.paddingLeft);
        return { left, right: rect.right - Number.parseFloat(style.paddingRight) };
      });
      const checked = [supported, unsupported, contradicted, supportedMissing];
      for (const [at, line] of checked.entries()) {
        const [mark, sentence] = [await box(marks.nth(at)), await box(line)];
        const middle = mark.y + mark.height / 2;
        expect
          .soft(middle, `mark ${at + 1} is level with its sentence`)
          .toBeGreaterThanOrEqual(sentence.y);
        expect
          .soft(middle, `mark ${at + 1} is level with its sentence`)
          .toBeLessThanOrEqual(sentence.y + sentence.height);
        expect
          .soft(mark.x, `mark ${at + 1} is ${folded ? "in" : "right of"} the text`)
          .toBeGreaterThanOrEqual(folded ? column.left - 1 : column.right - 1);
        if (folded)
          expect
            .soft(mark.x + mark.width, `mark ${at + 1} ends in the text`)
            .toBeLessThanOrEqual(column.right + 1);
      }
      for (const line of [notFound, checking, cantCheck]) {
        const unchecked = await box(line);
        for (const mark of await marks.all()) {
          const rect = await box(mark);
          const middle = rect.y + rect.height / 2;
          expect
            .soft(
              middle < unchecked.y || middle > unchecked.y + unchecked.height,
              "no mark by an unchecked sentence",
            )
            .toBe(true);
        }
      }

      // Found: the neutral chip with no icon, under a supported and an unsupported sentence
      // alike: the sentence's verdict never changes its Citations' markers.
      for (const [line, label] of [
        [supported, words.found],
        [unsupported, words.twoFound],
      ] as const) {
        const marker = line.getByTestId("citation-chip").filter({ visible: true });
        await expect(marker).toHaveCount(1);
        await expect(marker).toHaveAttribute("data-check", "found");
        await expect(marker).toHaveAccessibleName(label);
        expect(await paintOf(marker)).toEqual({ background: neutral, color: neutralInk });
        await expect(iconOf(marker)).toBeHidden();
      }

      // Not found, in a sentence found supported and in one nobody checked: warning on its wash
      // with its "?", and nothing in the margin for it.
      for (const line of [supportedMissing, notFound]) {
        const missing = line.getByTestId("citation-chip");
        await expect(missing).toHaveAttribute("data-check", "not-found");
        await expect(missing).toHaveAccessibleName(words.notFound);
        expect(await paintOf(missing)).toEqual({ background: warningWash, color: warning });
        await expect(iconOf(missing)).toBeVisible();
      }

      // The Document now says otherwise: error on a light red wash, with its "≠".
      const says = contradicted.getByTestId("citation-chip");
      await expect(says).toHaveAttribute("data-check", "contradicted");
      await expect(says).toHaveAccessibleName(words.contradicted);
      expect(await paintOf(says)).toEqual({ background: errorWash, color: error });
      await expect(iconOf(says)).toBeVisible();

      // Can't check: the neutral chip with its dash, so it never reads as found.
      const unreadable = cantCheck.getByTestId("citation-chip");
      await expect(unreadable).toHaveAttribute("data-check", "cant-check");
      await expect(unreadable).toHaveAccessibleName(words.cantCheck);
      expect(await paintOf(unreadable)).toEqual({ background: neutral, color: neutralInk });
      await expect(iconOf(unreadable)).toBeVisible();

      // Checking: the neutral chip with its dot, still, as no check of the User's is running.
      const waiting = checking.getByTestId("citation-chip");
      await expect(waiting).toHaveAttribute("data-check", "checking");
      expect(await paintOf(waiting)).toEqual({ background: neutral, color: metaInk });
      await expect(iconOf(waiting)).toBeVisible();
      expect(await iconOf(waiting).evaluate((icon) => icon.getAnimations().length)).toBe(0);

      // Each state has a shape of its own, so colour is never the only signal.
      const shapes = await Promise.all(
        [notFound, contradicted, cantCheck, checking].map((line) =>
          iconOf(line.getByTestId("citation-chip")).innerHTML(),
        ),
      );
      expect(new Set(shapes).size).toBe(4);
      await screenshot(window, `one-mark-${language}-${width}`);
    }

    // A marker opens its Citation's card; a margin mark opens its sentence's check card.
    await pointAndClick(window, notFound.getByTestId("citation-chip"));
    await expect(window.getByTestId("citation-card")).toHaveAttribute("data-check", "not-found");
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("citation-card")).toHaveCount(0);
    await pointAndClick(window, marks.nth(1));
    await expect(window.getByTestId("claim-card")).toHaveAttribute("data-check", "unsupported");
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("claim-card")).toHaveCount(0);

    // The card counts sentences, each once by its state, and no Citation (#2831): a sentence whose
    // Citation isn't found needs a look, checked or not, with the unsupported and contradicted ones.
    // Each row goes round its sentences, the caret at the sentence's start.
    const caret = () =>
      editor.evaluate((dom) => {
        const { view } = (dom as unknown as { editor: Editor }).editor;
        const { $from, empty } = view.state.selection;
        return { empty, block: $from.index(0), start: $from.parentOffset === 0 };
      });
    const card = await checkCard(window);
    await expect(card.getByTestId("health-look")).toContainText(words.health.look);
    await expect(card.getByTestId("health-supported")).toContainText(words.health.supported);
    await expect(card.getByTestId("health-found")).toHaveCount(0);
    await expect(card.getByTestId("health-notFound")).toHaveCount(0);
    await editor.evaluate((dom) => {
      (dom as unknown as { editor: Editor }).editor.commands.setTextSelection(1);
    });
    const next = async (row: "look" | "supported") =>
      pointAndClick(window, (await checkCard(window)).getByTestId(`health-${row}`));
    for (const block of [1, 2, 3, 4, 1]) {
      await next("look");
      await expect.poll(caret).toEqual({ empty: true, block, start: true });
      await window.keyboard.press("Escape");
    }
    await next("supported");
    await expect.poll(caret).toEqual({ empty: true, block: 0, start: true });
    await app.close();
  });
}

test("a checking mark's dot breathes only while the own-AI check is running", async () => {
  test.setTimeout(120_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const claude = await installOwnAiDriverShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await setWindowSize(app, window, 1440, 900);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(SENTENCES.supported);
  const line = editor.locator(":scope > p").first();

  const holdFile = join(scenarioDir, "hold-breathe");
  const readyFile = join(scenarioDir, "ready-breathe");
  await writeFile(holdFile, "hold");
  await writeOwnAiCheckConfig(scenarioDir, { holdFile, readyFile });

  await slideSelect(window, line, "Spring tides", { line, words: "full moon." });
  await checkSelectionOnOwnAi(window, "en");
  await expect.poll(() => existsSync(readyFile), { timeout: 30_000 }).toBe(true);
  const breathing = () =>
    window.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            (animation) =>
              animation.effect instanceof KeyframeEffect &&
              animation.effect.target?.closest('.margin-check[data-check="checking"]') !== null,
          ).length,
    );
  await expect.poll(breathing, { timeout: 15_000 }).toBeGreaterThan(0);
  await rm(holdFile, { force: true });
  await expect(window.getByTestId("claim-mark").first()).toHaveAttribute(
    "data-check",
    "supported",
    {
      timeout: 30_000,
    },
  );
  await expect.poll(breathing).toBe(0);
  await app.close();
});

/**
 * A check's results in a workbook's cells and on a deck's slides (#4972): what needs a look is
 * marked without a press, and a mark, a cell or a row of the check card opens the sentence's own
 * card there, as in a Word file. Set INCARNAMIND_SCREENSHOTS to a folder to keep pictures.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  FINE,
  GROUPED,
  markedDeck,
  markedWorkbook,
  NOTED,
  TWICE,
} from "../tests/helpers/markedOffice";
import { buildPdf } from "../tests/helpers/pdf";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  type OwnAiCheckConfig,
  writeOwnAiCheckConfig,
} from "./ownAiStandIn";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};
const TRUTH: NonNullable<OwnAiCheckConfig["truth"]> = [
  { match: "wrong", verdict: "not found", explanation: "No Document says so." },
  { match: FINE, verdict: "supported", sourceQuote: "The harbour master signs the plan." },
  ...["Harbour plan", "Tides", "Dredging", "Questions"].map((match) => ({
    match,
    verdict: "nothing to check",
  })),
];
const WORDS = {
  en: { hidden: /B5.*hidden/, notes: "Speaker notes", two: /slide\s2…/, four: /slide\s4…/ },
  "zh-CN": { hidden: /B5.*隐藏/, notes: "演讲者备注", two: /第\s*2\s*张/, four: /第\s*4\s*张/ },
} as const;

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
});
test.afterEach(async () => {
  await Promise.all(folders.map(removeDataFolder));
});

async function checked(
  name: string,
  bytes: Buffer,
  language: "en" | "zh-CN",
  truth = TRUTH,
): Promise<{ app: ElectronApplication; window: Page }> {
  const [dataDir = "", sources = "", ownBin = "", scenarioDir = ""] = folders;
  await writeFile(join(sources, name), bytes);
  await writeFile(join(sources, "Harbour log.pdf"), buildPdf([{ lines: ["Harbour log", FINE] }]));
  await writeOwnAiCheckConfig(scenarioDir, { truth });
  const { app, window } = await launchApp(dataDir, {
    ownAi: await installOwnAiDriverShim(ownBin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await setLanguage(window, language);
  await connectOwnAiStandIn(window);
  await addDocuments(window, [join(sources, name), join(sources, "Harbour log.pdf")]);
  await openDocumentFromAll(window, name.replace(/\.\w+$/, ""));
  const check = window.getByTestId("file-check").getByTestId("note-check");
  await pointAndClick(window, check);
  await expect(check).toHaveAttribute("data-state", "look", { timeout: 30_000 });
  const card = window.getByTestId("file-check-card");
  if (await card.isVisible()) await window.keyboard.press("Escape");
  await expect(card).toBeHidden();
  return { app, window };
}

/** The sentence's card, beside its place and inside the window. */
async function expectCardAt(window: Page, place: string) {
  const card = window.getByTestId("claim-card");
  await expect(card).toBeVisible();
  const at = await window.locator(place).first().boundingBox();
  const box = await card.boundingBox();
  const size = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  if (!at || !box) throw new Error("no card or no place");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  const down = Math.max(box.y - (at.y + at.height), at.y - (box.y + box.height), 0);
  const across = Math.max(box.x - (at.x + at.width), at.x - (box.x + box.width), 0);
  expect(down + across, "the card is beside its place").toBeLessThan(40);
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=a workbook's results are marked in their cells without a press, and the card opens beside a cell by press, Space and Next, goes to a hidden row, a merged cell and a far column, and never offers to change the file (#4972); fails_when=a cell isn't marked, the card opens elsewhere or outside the window, Next stops, or Accept or Keep is offered
  test(`a workbook's cells show their results and open the card (${language})`, async () => {
    const words = WORDS[language];
    const { app, window } = await checked("Berths.xlsx", markedWorkbook(), language);
    try {
      const cells = window.locator('td[data-check="look"]');
      await expect(cells).toHaveCount(3);
      const open = '[data-testid="viewer-cell-open"]';
      await screenshot(window, `sheet-${language}-marks`);
      await pointAndClick(window, cells.first());
      await expectCardAt(window, open);
      const card = window.getByTestId("claim-card");
      await expect(card.getByTestId("claim-place")).toContainText("B3");
      await expect(card.getByTestId("claim-accept-change")).toHaveCount(0);
      await expect(card.getByTestId("claim-keep")).toHaveCount(0);
      await screenshot(window, `sheet-${language}-card`);

      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await window.keyboard.press("Space");
      const next = card.getByTestId("claim-next");
      await expect(next).toBeFocused();

      const places = [words.hidden, /B7/, /B40/, /Z60/, /B3/];
      for (const [at, place] of places.entries()) {
        await window.keyboard.press("Enter");
        await expect(card.getByTestId("claim-place")).toHaveText(place);
        await expectCardAt(window, open);
        if (at === 0 || at === 3) await screenshot(window, `sheet-${language}-place${at}`);
      }

      // Scrolled under the frozen row, the cell takes its card with it.
      await window.getByTestId("viewer-grid").evaluate((grid) => {
        grid.scrollTop = 600;
      });
      await expect(card).toBeHidden();
      await window.getByTestId("viewer-grid").evaluate((grid) => {
        grid.scrollTop = 0;
      });
      await setWindowSize(app, window, 900, 660);
      if (await card.isVisible()) await window.keyboard.press("Escape");
      await pointAndClick(window, cells.first());
      await expectCardAt(window, open);
      await screenshot(window, `sheet-${language}-900`);
    } finally {
      await app.close();
    }
  });

  // protects=a deck's results are marked beside their lines, a line written twice has both, Next goes from slide to slide, into a group and opens the speaker notes, the card is gone while a text of the slide is typed in, and a narrower window keeps the slide (#4972); fails_when=a mark is missing or doubled, Next or the notes don't open, a card stands over what is typed, or the deck jumps to another slide
  test(`a deck's lines show their results and open the card (${language})`, async () => {
    const words = WORDS[language];
    const { app, window } = await checked("Harbour plan.pptx", markedDeck(), language);
    try {
      const slide = (number: number) =>
        window.locator(`[data-testid="viewer-slide"][data-slide="${number}"]`);
      const marks = slide(2).locator('[data-testid="claim-mark"][data-check="unsupported"]');
      await expect(marks).toHaveCount(2);
      await expect(slide(2).locator(".claim-wash--unsupported")).toHaveText([TWICE, TWICE]);
      await expect(slide(3).locator(".claim-wash--unsupported")).toHaveText(GROUPED);
      await screenshot(window, `deck-${language}-marks`);

      const card = window.getByTestId("claim-card");
      await pointAndClick(window, marks.first());
      await expectCardAt(window, '[data-slide="2"] .claim-wash--unsupported');
      await expect(card.getByTestId("claim-accept-change")).toHaveCount(0);
      const asked = window.getByTestId("viewer-deck-ask-input");
      await expect(asked).toHaveAttribute("placeholder", words.two);
      await screenshot(window, `deck-${language}-card`);

      const next = card.getByTestId("claim-next");
      await pointAndClick(window, next);
      await expect(next).toBeFocused();
      await window.keyboard.press("Enter");
      await expectCardAt(window, '[data-slide="3"] .claim-wash--unsupported');
      await expect(slide(4).locator("details")).not.toHaveAttribute("open", "");
      await window.keyboard.press("Enter");
      await expect(card.getByTestId("claim-place")).toHaveText(words.notes);
      await expect(slide(4).locator("details")).toHaveAttribute("open", "");
      await expect(slide(4).locator(".claim-wash--unsupported")).toHaveText(NOTED);
      await expectCardAt(window, '[data-slide="4"] .claim-wash--unsupported');
      await screenshot(window, `deck-${language}-notes`);

      await setWindowSize(app, window, 900, 660);
      await expect(slide(4)).toBeInViewport();
      await expect(asked).toHaveAttribute("placeholder", words.four);

      await setWindowSize(app, window, 1440, 900);
      await window.keyboard.press("Enter");
      await expectCardAt(window, '[data-slide="2"] .claim-wash--unsupported');
      await slide(2).getByText(TWICE).last().dblclick();
      await expect(slide(2).locator('[contenteditable="true"]')).toBeVisible();
      await expect(card).toBeHidden();
      await expect(slide(2).getByTestId("file-check-marks")).toHaveAttribute("inert", "");
      await screenshot(window, `deck-${language}-typing`);
      await window.keyboard.press("Escape");
      await expect(slide(2).getByTestId("file-check-marks")).not.toHaveAttribute("inert", "");
    } finally {
      await app.close();
    }
  });
}

// protects=the change a check gave is shown on a deck's card, and not once its source is in a Folder that keeps its Documents inside, where a Word file's card shows none either (#4972); fails_when=the card shows words from a Document kept inside, or never shows the change; no_claim=the quote, which every file's card shows
test("the card shows no change that comes from a Document kept inside its Folder", async () => {
  const { app, window } = await checked("Harbour plan.pptx", markedDeck(), "en", [
    {
      match: TWICE,
      verdict: "contradicted",
      sourceQuote: FINE,
      explanation: "The log says otherwise.",
      change: { replace: "wrong", with: "signed" },
    },
    { match: "", verdict: "nothing to check" },
  ]);
  try {
    const card = window.getByTestId("claim-card");
    await pointAndClick(window, window.getByTestId("claim-mark").first());
    await expect(card.getByText("Suggested change")).toBeVisible();
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const { id } = await core.createLibraryGroup({
        name: "Private",
        description: "",
        keepInside: true,
      });
      const log = (await core.listDocuments()).find((each) => each.name.startsWith("Harbour log"));
      if (log) await core.assignDocumentGroup(log.id, id);
    });
    await expect(card.getByText("Kept inside Private")).toBeVisible();
    await expect(card.getByText("Suggested change")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

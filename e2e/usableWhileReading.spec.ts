import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf, type PdfPage } from "../tests/helpers/pdf";
import { documentsInAll, openAll, showAllAs } from "./all";
import {
  checkNote,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * A PDF with a text layer is usable while its scanned pages are still read (#3289): its row and
 * its Info panel say so, and a sentence those pages might back is Not checked yet, not one that
 * needs a look.
 */

const picture = readFileSync(join(__dirname, "../tests/fixtures/scans/zh-hant.jpg"));
/** Read 400 ms a page by the stand-in model: long enough to look at the row and run a Check. */
const SCANNED_PAGES = 120;
const SENTENCE = { en: "Quokkas live on the island.", "zh-CN": "短尾矮袋鼠生活在岛上。" } as const;

const WORDS = {
  en: {
    row: new RegExp(`^Ready · reading \\d+/${SCANNED_PAGES}$`),
    info: new RegExp(
      `^Ready to search and ask\\. Reading ${SCANNED_PAGES} scanned pages… \\d+ read so far\\.$`,
    ),
    held: "Not checked yet: pages of “Harbour plan” are still being read.",
  },
  "zh-CN": {
    row: new RegExp(`^可用 · 识别中 \\d+/${SCANNED_PAGES}$`),
    info: new RegExp(`^已可搜索和提问。正在识别 ${SCANNED_PAGES} 页扫描件…`),
    held: "尚未核对：“Harbour plan”还有页面在识别。",
  },
} as const;

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
let claudeBin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
  claudeBin = await installOwnAiDriverShim(binDir);
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

async function still(window: Page, name: string): Promise<void> {
  await motionSettled(window);
  await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=a PDF's text pages are usable while its scanned pages are read: its row says Ready and how many pages are read, the Info panel says it in full, and a Check holds a sentence no Passage backs as Not checked yet naming the Document, in English and Chinese (#3289); fails_when=the row looks blocked while the text is usable, or the sentence is marked as one that needs a look; no_claim=which sentences are held, which the unit tests cover.
  test(`a PDF is usable while its scanned pages are read, and the Check holds what they might back (${language})`, async () => {
    test.setTimeout(150_000);
    const words = WORDS[language];
    const sentence = SENTENCE[language];
    const pages: PdfPage[] = [
      { lines: ["Harbour plan", "The harbour plan names the wombat berths and their moorings."] },
      ...Array.from({ length: SCANNED_PAGES }, () => ({ scan: picture })),
    ];
    const file = join(sources, "Harbour plan.pdf");
    await writeFile(file, buildPdf(pages));
    const script = join(sources, "scans.json");
    const scanned = { lines: ["The scanned page lists the berths by number."] };
    await writeFile(
      script,
      JSON.stringify({
        pages: Object.fromEntries(pages.map((_, index) => [index + 1, scanned]).slice(1)),
      }),
    );
    await writeOwnAiCheckConfig(scenarioDir, {
      truth: [{ match: sentence, verdict: "not found" }],
    });
    const { app, window } = await launchApp(dataDir, {
      scans: script,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await window.evaluate(async (chosenLanguage) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateSettings({ user: { language: chosenLanguage } });
      }, language);
      await connectOwnAiStandIn(window);
      await setWindowSize(app, window, 1440, 900);
      await window.getByTestId("add-documents-input").setInputFiles([file]);

      await openAll(window);
      const row = documentsInAll(window).filter({ hasText: "Harbour plan" });
      await expect(row).toHaveAttribute("data-status", "ready", { timeout: 30_000 });
      // The short words the row shows; its full words are for a screen reader.
      await expect(row.getByTestId("document-status").locator('[aria-hidden="true"]')).toHaveText(
        words.row,
      );
      // The status has the card's line to itself while the pages are read.
      await expect(row.getByTestId("all-meta")).toHaveCount(0);
      await still(window, `row-${language}`);
      // The list has room for the status, whole, at 900 px.
      await setWindowSize(app, window, 900, 760);
      await showAllAs(window, "list");
      const listed = documentsInAll(window).filter({ hasText: "Harbour plan" });
      await expect(
        listed.getByTestId("document-status").locator('[aria-hidden="true"]'),
      ).toHaveText(words.row);
      // Nothing cut, and nothing running past its column into the next.
      const cut = await listed.evaluate((item) =>
        [...item.querySelectorAll<HTMLElement>("*")]
          .filter(
            (each) =>
              each.getAttribute("role") === "gridcell" ||
              (each.childElementCount === 0 && each.textContent?.trim()),
          )
          .filter((each) => !each.classList.contains("sr-only"))
          .filter((each) => each.scrollWidth > each.clientWidth + 1)
          .map((each) => each.textContent),
      );
      expect(cut).toEqual([]);
      await still(window, `list-900-${language}`);
      await showAllAs(window, "grid");
      await setWindowSize(app, window, 1440, 900);

      await row.locator("[data-row-main]").focus();
      await window.keyboard.press("ControlOrMeta+i");
      const info = window.getByTestId("info-panel");
      await expect(info.getByTestId("info-status")).toContainText(words.info);
      await still(window, `info-${language}`);
      await window.keyboard.press("Escape");

      await newMind(window);
      await window.getByTestId("mind-editor").click();
      await window.keyboard.insertText(sentence);
      await checkNote(window);
      const mark = window.getByTestId("claim-mark");
      await expect(mark).toHaveAttribute("data-check", "not-checked", { timeout: 60_000 });
      await pointAndClick(window, mark);
      const card = window.getByTestId("claim-card");
      await expect(card.getByTestId("claim-reason")).toHaveText(words.held);
      await still(window, `held-${language}`);
    } finally {
      await app.close();
    }
  });
}

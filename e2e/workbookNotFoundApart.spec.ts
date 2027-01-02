/**
 * A mostly-uncovered workbook's Not-found cells are counted apart from what needs a look:
 * - Button shows only the contradicted/real look count, or "<N> not found" (neutral) when none
 * - Card keeps "Your Documents don't cover most of this" above and folds Not-found cells below
 *   behind a chevron, paginated 50 at a time with "Show more"
 * - Sheet hides marks on Not-found cells until "Show every check result" is on; clicking one in
 *   the opened list still shows its card and outline
 * - Previous / Next ("1 of 3") and Copy corrections go through the first kind only, with the
 *   copied text ending in one line naming how many cells weren't found
 * - State persists across restart in All, Home, and the file's tab
 *
 * Set INCARNAMIND_SCREENSHOTS to capture the 8 pictures (EN & ZH, card folded/opened, sheet with
 * and without every result, and one in dark mode).
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { WorkbookBuilder } from "../tests/helpers/financeWorkbooks";
import { allItem, openAll, openDocumentFromAll } from "./all";
import {
  addDocuments,
  catchCopies,
  copied,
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
const KEEP_ARTIFACTS = process.env.INCARNAMIND_KEEP_ARTIFACTS === "1";
const screenshot = async (window: Page, name: string) => {
  const path = SCREENSHOTS
    ? join(SCREENSHOTS, `${name}.png`)
    : KEEP_ARTIFACTS
      ? test.info().outputPath(`${name}.png`)
      : null;
  if (!path) return;
  await motionSettled(window);
  await window.screenshot({ path });
};

const COPY = {
  en: {
    file: "Supplier register.xlsx",
    allNfFile: "Uncovered log.xlsx",
    source: "Supplier audit.md",
    facts:
      "North Supply agreed annual spend of 1,200 and Net 30 terms. East Metals agreed annual spend of 1,500 and Net 30 terms. South Logistics agreed annual spend of 1,800 and Net 30 terms.",
    sheet: "Suppliers",
    headers: ["Supplier", "Spend", "Terms", "Region"],
    rows: (i: number) =>
      i === 1
        ? ["North Supply", "9,200", "Net 30", "North"]
        : i === 2
          ? ["East Metals", "9,500", "Net 30", "East"]
          : i === 3
            ? ["South Logistics", "9,800", "Net 30", "South"]
            : [`Vendor ${i}`, `${2000 + i}`, "Net 60", `Region ${i}`],
    threeLook: "3 need a look",
    allNf: "6 not found",
    allNfAll: "6 not found",
    threeLookAll: "3 need a look",
    uncovered: "Your Documents don’t cover most of this",
    notFoundRow: /not found in your Documents/,
    showMore: "Show more",
    everyResult: "file-every-result",
    closingLine: /cells weren’t found in the Documents checked against\.$/,
    contradicted: ["9,200", "9,500", "9,800"],
    supported: ["Net 30"],
    sourceQuote: "North Supply agreed annual spend of 1,200 and Net 30 terms.",
  },
  "zh-CN": {
    file: "项目清单.xlsx",
    allNfFile: "未覆盖台账.xlsx",
    source: "项目核对底稿.md",
    facts:
      "华东一期预算为1200万元，结算为月结。华南二期预算为1500万元，结算为月结。华北三期预算为1800万元，结算为月结。",
    sheet: "汇总表",
    headers: ["项目", "预算", "结算", "地区"],
    rows: (i: number) =>
      i === 1
        ? ["华东一期", "9200万", "月结", "华东"]
        : i === 2
          ? ["华南二期", "9500万", "月结", "华南"]
          : i === 3
            ? ["华北三期", "9800万", "月结", "华北"]
            : [`项目 ${i}`, `${2000 + i}万`, "季结", `区域 ${i}`],
    threeLook: "3 处需要留意",
    allNf: "6 处未找到",
    allNfAll: "6 处未找到",
    threeLookAll: "3 处需要留意",
    uncovered: "你的文档基本没有涉及这些内容",
    notFoundRow: /处在文档里未找到/,
    showMore: "显示更多",
    everyResult: "file-every-result",
    closingLine: /个单元格在所核对的文档中未找到。$/,
    contradicted: ["9200万", "9500万", "9800万"],
    supported: ["月结"],
    sourceQuote: "华东一期预算为1200万元，结算为月结。",
  },
} as const;

function registerXlsx(lang: "en" | "zh-CN", rowCount = 24): Buffer {
  const c = COPY[lang];
  const book = new WorkbookBuilder();
  const sheet = book.sheet(c.sheet);
  for (const [idx, h] of c.headers.entries()) {
    sheet.text(`${String.fromCharCode(65 + idx)}1`, h);
  }
  for (let i = 1; i <= rowCount; i++) {
    const [name = "", spend = "", terms = "", region = ""] = c.rows(i);
    const r = i + 1;
    sheet.text(`A${r}`, name).text(`B${r}`, spend).text(`C${r}`, terms).text(`D${r}`, region);
  }
  return book.xlsx();
}

function allNotFoundXlsx(): Buffer {
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Uncovered").text("A1", "Item").text("B1", "Value").text("C1", "Owner");
  for (const [index, label] of ["Alpha", "Beta", "Gamma"].entries()) {
    const row = index + 2;
    sheet
      .text(`A${row}`, label)
      .text(`B${row}`, `Unknown-${index + 1}`)
      .text(`C${row}`, `Owner-${index + 1}`);
  }
  return book.xlsx();
}

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
});
test.afterEach(async () => {
  await Promise.all(folders.map(removeDataFolder));
});

for (const language of ["en", "zh-CN"] as const) {
  test(`mostly-uncovered workbook counts Not-found apart across button, card, sheet, Next, Copy, and restart (${language})`, async () => {
    const [dataDir = "", sources = "", ownBin = "", scenarioDir = ""] = folders;
    const c = COPY[language];
    const truth: NonNullable<OwnAiCheckConfig["truth"]> = [
      { match: c.sheet, verdict: "nothing to check" },
      { match: "Uncovered", verdict: "nothing to check" },
      ...c.contradicted.map((match) => ({
        match,
        verdict: "contradicted",
        sourceQuote: c.sourceQuote,
        explanation:
          language === "en"
            ? "The audit file records a lower agreed spend."
            : "核对底稿记录的预算更低。",
      })),
      ...c.supported.map((match) => ({
        match,
        verdict: "supported",
        sourceQuote: c.sourceQuote,
      })),
      { match: "", verdict: "not found", explanation: "Not in the Documents." },
    ];
    await writeFile(join(sources, c.source), c.facts);
    await writeFile(join(sources, c.file), registerXlsx(language, 24));
    await writeFile(join(sources, c.allNfFile), allNotFoundXlsx());
    await writeOwnAiCheckConfig(scenarioDir, { truth });

    const ownAi = await installOwnAiDriverShim(ownBin);
    const { app, window } = await launchApp(dataDir, {
      ownAi,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    const prefix = language === "en" ? "en" : "zh";
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [
        join(sources, c.source),
        join(sources, c.file),
        join(sources, c.allNfFile),
      ]);

      // 1. Check the 24-row register: 3 contradicted, 3 supported, 66 not found.
      await openDocumentFromAll(window, c.file.replace(/\.xlsx$/, ""));
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, button);
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 45_000 });
      await expect(button).toContainText(c.threeLook);

      const card = window.getByTestId("file-check-card");
      await expect(card).toBeVisible();
      await expect(card).toContainText(c.uncovered);
      await expect(card.getByTestId("file-check-item")).toHaveCount(3);
      const toggle = card.getByTestId("file-check-not-found-toggle");
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(toggle).toContainText(c.notFoundRow);
      await expect(card.getByTestId("file-check-not-found-item")).toHaveCount(0);
      await screenshot(window, `${prefix}-card-folded`);

      // Open the folded Not-found list: shows 50 rows + "Show more".
      await pointAndClick(window, toggle);
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(card.getByTestId("file-check-not-found-item")).toHaveCount(50);
      const showMore = card.getByTestId("file-check-not-found-more");
      await expect(showMore).toHaveText(c.showMore);
      await screenshot(window, `${prefix}-card-opened`);

      await pointAndClick(window, showMore);
      expect(await card.getByTestId("file-check-not-found-item").count()).toBeGreaterThan(50);

      // Copy corrections copies only the 3 contradicted cells + one closing not-found line.
      await catchCopies(window);
      await pointAndClick(window, card.getByTestId("file-check-copy-corrections"));
      await expect.poll(() => copied(window)).toMatch(c.closingLine);
      const copiedText = await copied(window);
      expect(copiedText).toContain("3. ");
      expect(copiedText).not.toContain("4. ");

      // Clicking a Not-found item from the opened list opens its claim card & outline on the sheet.
      await pointAndClick(window, card.getByTestId("file-check-not-found-item").first());
      await expect(card).toBeHidden();
      await expect(window.getByTestId("claim-card")).toBeVisible();
      await expect(window.getByTestId("viewer-cell-open")).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("claim-card")).toBeHidden();

      // Sheet without "Show every check result": only the 3 contradicted cells carry marks.
      await expect(window.locator('td[data-check="contradicted"]')).toHaveCount(3);
      await expect(window.locator('td[data-check="look"]')).toHaveCount(0);
      await screenshot(window, `${prefix}-sheet-default`);

      // Next / Previous and "1 of 3" .. "3 of 3" go through only the 3 contradicted cells.
      await pointAndClick(window, window.locator('td[data-check="contradicted"]').first());
      const claimCard = window.getByTestId("claim-card");
      await expect(claimCard).toBeVisible();
      await expect(claimCard.getByTestId("claim-place")).toContainText("B2");
      await expect(claimCard).toContainText("1");
      await expect(claimCard).toContainText("3");
      await pointAndClick(window, claimCard.getByTestId("claim-next"));
      await expect(claimCard.getByTestId("claim-place")).toContainText("B3");
      await pointAndClick(window, claimCard.getByTestId("claim-next"));
      await expect(claimCard.getByTestId("claim-place")).toContainText("B4");
      await pointAndClick(window, claimCard.getByTestId("claim-next"));
      await expect(claimCard.getByTestId("claim-place")).toContainText("B2");
      await window.keyboard.press("Escape");

      // Turn on "Show every check result": Not-found cells now show marks on the sheet too.
      // For ZH, capture this final picture in dark mode so one of the 8 pictures is dark.
      if (language === "zh-CN") {
        await window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await core.updateSettings({ device: { appearance: "dark" } });
        });
      }
      await pointAndClick(window, button);
      await expect(card).toBeVisible();
      await pointAndClick(window, card.getByTestId(c.everyResult));
      await window.keyboard.press("Escape");
      expect(await window.locator('td[data-check="look"]').count()).toBeGreaterThan(0);
      await screenshot(
        window,
        language === "zh-CN" ? `${prefix}-sheet-every-dark` : `${prefix}-sheet-every`,
      );
      if (language === "zh-CN") {
        await window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await core.updateSettings({ device: { appearance: "light" } });
        });
      }

      // 2. Check the all-not-found workbook: neutral "<N> not found", never "Checked" or "Partly checked".
      await openDocumentFromAll(window, c.allNfFile.replace(/\.xlsx$/, ""));
      const nfButton = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, nfButton);
      await expect(nfButton).toHaveAttribute("data-state", "checked", { timeout: 45_000 });
      await expect(nfButton).toContainText(c.allNf);
      await expect(nfButton).not.toContainText(language === "en" ? "Checked" : "已核对");
      await expect(nfButton).not.toContainText(language === "en" ? "Partly" : "部分");
    } finally {
      await app.close();
    }

    // 3. Restart on the same data folder: All, Home, and tab agree.
    const restarted = await launchApp(dataDir, {
      ownAi,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(restarted.window);
      await setWindowSize(restarted.app, restarted.window, 1440, 900);
      // Open All and verify both files' states.
      await openAll(restarted.window);
      const regCard = allItem(restarted.window, c.file.replace(/\.xlsx$/, "")).first();
      await expect(regCard).toContainText(c.threeLookAll, { timeout: 15_000 });
      const nfCard = allItem(restarted.window, c.allNfFile.replace(/\.xlsx$/, "")).first();
      await expect(nfCard).toContainText(c.allNfAll, { timeout: 15_000 });

      // Reopen the all-not-found file tab and verify its button still says "<N> not found".
      await pointAndClick(restarted.window, nfCard.getByTestId("all-open"));
      const tabButton = restarted.window.getByTestId("file-check").getByTestId("note-check");
      await expect(tabButton).toContainText(c.allNf, { timeout: 15_000 });
    } finally {
      await restarted.app.close();
    }
  });
}

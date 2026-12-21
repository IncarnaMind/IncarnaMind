import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core";
import { NUMBERING, paragraph, table, wordFile } from "../tests/helpers/word";
import { documentInAll, openAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMindName,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  motionSettled,
  openDocumentMenu,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useLocalChatModel,
} from "./app";

/*
 * Word version redline (#1259): comparing two versions of a Word Document opens a redline Note
 * whose first line names both versions and their saved times, shows unchanged paragraphs cleanly,
 * keeps table cells as cells, lists changes in the Changes pane with All / Unresolved, runs
 * Check the changes against other Documents (never the reviewed Document), supports Accept /
 * Reject + Undo + ⌘K Accept all / Reject all, works in English and Simplified Chinese, and
 * discards an untouched redline Note when its tab closes (#1337).
 * Set INCARNAMIND_SCREENSHOTS to a folder to also save stills at 1440px and 900px, light and dark,
 * English and Simplified Chinese.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function setAppearance(window: Page, theme: "light" | "dark"): Promise<void> {
  await window.evaluate(async (appearance) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance } });
  }, theme);
  await expect(window.locator("html")).toHaveAttribute("data-theme", theme);
  await window.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().map((a) => a.finished));
  });
}

async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

function amendmentDraft1(): Buffer {
  return wordFile({
    numbering: NUMBERING,
    body: [
      paragraph("AMENDMENT AGREEMENT", { style: "Title" }),
      paragraph("Background", { style: "Heading1" }),
      paragraph("(A) The Facility Agreement was entered into on 14 February 2024."),
      paragraph("(B) Net debt to EBITDA was 3.1 times at 30 September."),
      paragraph("1. Leverage", { style: "Heading1" }),
      paragraph("1.1 Unchanged opening recital stays clean."),
      paragraph(
        "1.2 Clause 7.1 is amended so that Leverage shall not exceed 3.5:1 on each Test Date.",
      ),
      paragraph("2. Margin and schedule", { style: "Heading1" }),
      paragraph("2.1 The Margin is 2.25% per annum."),
      paragraph("Deliver audited accounts within 90 days.", { numId: 1 }),
      paragraph("Deliver compliance certificates each quarter.", { numId: 1 }),
      table([
        ["Metric", "Limit"],
        ["Net debt to EBITDA", "3.50:1"],
        ["Interest cover", "4.00x"],
      ]),
    ].join(""),
  });
}

function amendmentDraft2(): Buffer {
  return wordFile({
    numbering: NUMBERING,
    body: [
      paragraph("AMENDMENT AGREEMENT", { style: "Title" }),
      paragraph("Background", { style: "Heading1" }),
      paragraph(
        "(A) The Facility Agreement was entered into on 14 February 2024. Like-for-like sales grew 4.1% in the third quarter.",
      ),
      paragraph(
        "(B) Net debt to EBITDA was 3.1 times at 30 September. Free cash flow was £84m in the quarter.",
      ),
      paragraph("1. Leverage", { style: "Heading1" }),
      paragraph("1.1 Unchanged opening recital stays clean."),
      paragraph(
        "1.2 Clause 7.1 is amended so that Leverage shall not exceed 3.75:1 on each Test Date up to and including 31 March 2027.",
      ),
      paragraph("2. Margin and schedule", { style: "Heading1" }),
      paragraph("2.1 The Margin is 2.50% per annum."),
      paragraph("Deliver audited accounts within 90 days.", { numId: 1 }),
      paragraph("Deliver compliance certificates each month.", { numId: 1 }),
      table([
        ["Metric", "Limit"],
        ["Net debt to EBITDA", "3.75:1"],
        ["Interest cover", "4.00x"],
      ]),
    ].join(""),
  });
}

async function importWordDraft(
  window: Page,
  app: Parameters<typeof interceptOpenDialog>[0],
  filePath: string,
  expectNewVersion: boolean,
): Promise<void> {
  await interceptOpenDialog(app, filePath);
  const dialog = await importWordFromMenu(window);
  await expect(dialog.getByTestId("word-import-add-original")).toBeChecked();
  if (expectNewVersion) {
    await expect(dialog.getByTestId("word-import-new-version")).toBeChecked();
  } else {
    await expect(dialog.getByTestId("word-import-new-version")).toHaveCount(0);
  }
  await dialog.getByTestId("word-import-confirm").click();
  await expect(dialog).toBeHidden();
}

async function waitForEarlierWordVersion(window: Page, name: string): Promise<void> {
  await expect
    .poll(
      async () =>
        window.evaluate(async (docName) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const docs = await bridge.listDocuments();
          const hit = docs.find((d) => d.name === docName);
          return hit?.status === "ready" && hit.earlierWordVersion !== null;
        }, name),
      { timeout: 20_000 },
    )
    .toBe(true);
}

let dataDir: string;
let home: string;
let files: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  files = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(files);
});

test("compares two Word versions as a redline, checks changes against other Documents, supports Accept/Reject/Undo and ⌘K, in English and Chinese", async () => {
  const { app, window } = await launchApp(dataDir, { home, fakeChat: true });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window);

  // Add another Document that contradicts one inserted claim and supports another.
  const q3Path = join(files, "Q3 Results.md");
  await writeFile(
    q3Path,
    "# Q3 Results\n\nLike-for-like sales grew 3.1% in the third quarter. Free cash flow was £84m in the quarter.\n",
  );
  await addDocuments(window, [q3Path]);
  await expectReadyDocuments(window, 1);

  const dir1 = join(files, "v1");
  const dir2 = join(files, "v2");
  await mkdir(dir1, { recursive: true });
  await mkdir(dir2, { recursive: true });
  const draft1Path = join(dir1, "Facility amendment.docx");
  const draft2Path = join(dir2, "Facility amendment.docx");
  await writeFile(draft1Path, amendmentDraft1());
  await writeFile(draft2Path, amendmentDraft2());

  // Import draft 1: only one version exists, so Compare is not offered in the Document menu.
  await importWordDraft(window, app, draft1Path, false);
  await expectReadyDocuments(window, 2);
  await openAll(window);
  const row1 = documentInAll(window, "Facility amendment");
  await openDocumentMenu(row1);
  await expect(
    row1.getByTestId("document-file-actions").getByTestId("document.compareVersions"),
  ).toHaveCount(0);
  await window.keyboard.press("Escape");

  // Import draft 2 as a newer version of draft 1.
  await importWordDraft(window, app, draft2Path, true);
  await waitForEarlierWordVersion(window, "Facility amendment");

  // Document menu now offers "Compare with draft 1".
  await openAll(window);
  const row2 = documentInAll(window, "Facility amendment");
  await openDocumentMenu(row2);
  const compareItem = row2
    .getByTestId("document-file-actions")
    .getByTestId("document.compareVersions");
  await expect(compareItem).toHaveText("Compare with draft 1");
  await pointAndClick(window, compareItem);

  // Redline tab opens with first line naming both versions and dates, no repeated title field.
  await expect(frontMindName(window)).toContainText("Facility amendment: draft 1 → draft 2");
  const headerLine = window.getByTestId("redline-header-line");
  await expect(headerLine).toBeVisible();
  await expect(headerLine).toContainText("Draft 1 (");
  await expect(headerLine).toContainText("→ Draft 2 (");

  const editor = window.getByTestId("mind-editor");
  // Unchanged paragraph has no marks.
  const unchanged = editor.locator("p", { hasText: "1.1 Unchanged opening recital stays clean." });
  await expect(unchanged).toBeVisible();
  await expect(unchanged.locator("del, ins")).toHaveCount(0);

  // Deleted words are struck, inserted words are underlined.
  const leverage = editor.locator("p", { hasText: "Clause 7.1" });
  await expect(leverage.locator("del.proposal-delete", { hasText: "3.5:1" })).toBeVisible();
  await expect(leverage.locator("ins.proposal-insert", { hasText: "3.75:1" })).toBeVisible();

  // Table keeps cells as cells, with only the changed cell marked inside the cell.
  const changedCell = editor.locator("td", { hasText: "3.50:1" });
  await expect(changedCell.locator("del.proposal-delete", { hasText: "3.50:1" })).toBeVisible();
  await expect(changedCell.locator("ins.proposal-insert", { hasText: "3.75:1" })).toBeVisible();
  const cleanCell = editor.locator("td", { hasText: "4.00x" });
  await expect(cleanCell).toBeVisible();
  await expect(cleanCell.locator("del, ins")).toHaveCount(0);

  // Changes pane is open beside the page with All / Unresolved, count, no author filter, and Check button.
  const pane = window.getByTestId("review-pane");
  await expect(pane).toHaveAttribute("data-placement", "beside");
  await expect(pane.getByTestId("review-author-menu")).toHaveCount(0);
  const cards = pane.getByTestId("review-change");
  const initialCount = await cards.count();
  expect(initialCount).toBeGreaterThanOrEqual(6);
  await expect(pane.getByTestId("redline-remaining")).toHaveText(`${initialCount} to review`);

  // "Check the changes" runs on demand, flags the contradicted claim against Q3 Results,
  // and never cites Facility amendment itself.
  await pointAndClick(window, pane.getByTestId("redline-check-button"));
  await expect(pane.getByTestId("redline-check-done")).toBeVisible({ timeout: 20_000 });
  await expect(pane.getByTestId("redline-count-contradicted")).toContainText("≠");

  // Select the contradicted card (4.1% sales growth).
  const contraCard = cards.filter({ hasText: "4.1%" }).first();
  await pointAndClick(window, contraCard.locator("[data-review-id]"));
  await expect(contraCard).toHaveAttribute("data-selected", "true");
  const why = contraCard.getByTestId("redline-card-why");
  await expect(why).toBeVisible();
  await expect(why).not.toContainText("Facility amendment");
  await expect(contraCard.getByTestId("redline-open-evidence")).toHaveText("Open");

  // Capture stills at 1440px and 900px, light and dark, English and Chinese when requested.
  if (SCREENSHOTS) {
    await screenshot(window, "redline-1440-light-en");
    await setAppearance(window, "dark");
    await screenshot(window, "redline-1440-dark-en");
    await setLanguage(window, "zh-CN");
    await screenshot(window, "redline-1440-dark-zh");
    await setAppearance(window, "light");
    await screenshot(window, "redline-1440-light-zh");

    await setWindowSize(app, window, 900, 720);
    await expect(window.getByTestId("review-fold")).toBeVisible();
    await screenshot(window, "redline-900-folded-light-zh");
    await pointAndClick(window, window.getByTestId("review-fold"));
    await expect(pane).toHaveAttribute("data-placement", "over");
    await screenshot(window, "redline-900-light-zh");
    await setAppearance(window, "dark");
    await screenshot(window, "redline-900-dark-zh");
    await setLanguage(window, "en");
    await screenshot(window, "redline-900-dark-en");
    await setAppearance(window, "light");
    await screenshot(window, "redline-900-light-en");

    await setWindowSize(app, window, 1440, 900);
    await expect(pane).toHaveAttribute("data-placement", "beside");
    await pointAndClick(window, contraCard.locator("[data-review-id]"));
  }

  // "Open" opens Q3 Results beside the redline.
  await pointAndClick(window, contraCard.getByTestId("redline-open-evidence"));
  await expect(window.getByTestId("viewer-title")).toHaveText("Q3 Results");
  const viewerTab = window.getByTestId("document-tab").filter({ hasText: "Q3 Results" });
  await viewerTab.hover();
  await viewerTab.locator("..").getByTestId("tab-close").click();
  await expect(window.getByTestId("viewer")).toHaveCount(0);

  // Accept acts at once, stays in All as Accepted, leaves Unresolved, and ⌘Z brings it back.
  await pointAndClick(window, contraCard.locator("[data-review-id]"));
  await pointAndClick(window, contraCard.getByTestId("review-accept"));
  await expect(contraCard).toHaveAttribute("data-state", "accepted");
  await expect(contraCard.getByTestId("review-status")).toHaveText("Accepted");
  await pointAndClick(window, pane.getByTestId("review-filter-unresolved").locator(".."));
  await expect(cards).toHaveCount(initialCount - 1);
  await pointAndClick(window, pane.getByTestId("review-filter-all").locator(".."));
  await expect(cards).toHaveCount(initialCount);

  await window.keyboard.press("ControlOrMeta+z");
  await expect(contraCard).toHaveAttribute("data-state", "waiting");

  // Reject acts at once and ⌘Z brings it back.
  await pointAndClick(window, contraCard.locator("[data-review-id]"));
  await pointAndClick(window, contraCard.getByTestId("review-reject"));
  await expect(contraCard).toHaveAttribute("data-state", "rejected");
  await window.keyboard.press("ControlOrMeta+z");
  await expect(contraCard).toHaveAttribute("data-state", "waiting");

  // Simplified Chinese labels in header, pane, ⌘K, and Document menu.
  await setLanguage(window, "zh-CN");
  await expect(headerLine).toContainText("第 1 稿（");
  await expect(headerLine).toContainText("→ 第 2 稿（");
  await expect(pane.getByTestId("review-filter-all").locator("..")).toHaveText("全部");
  await expect(pane.getByTestId("review-filter-unresolved").locator("..")).toHaveText("未处理");
  await expect(pane.getByTestId("redline-remaining")).toHaveText(`${initialCount} 处待处理`);
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("比较两个版本");
  await expect(window.getByTestId("palette-item").filter({ hasText: "比较两个版本…" })).toHaveCount(
    1,
  );
  await window.keyboard.press("Escape");

  // Back to English: ⌘K Accept all and Reject all work from the pane.
  await setLanguage(window, "en");
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("Accept all changes");
  await pointAndClick(
    window,
    window.getByTestId("palette-item").filter({ hasText: "Accept all changes" }).first(),
  );
  await expect(pane.getByTestId("redline-remaining")).toHaveText("0 to review");
  await window.keyboard.press("ControlOrMeta+z");
  await expect(pane.getByTestId("redline-remaining")).toHaveText(`${initialCount} to review`);

  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("Reject all changes");
  await pointAndClick(
    window,
    window.getByTestId("palette-item").filter({ hasText: "Reject all changes" }).first(),
  );
  await expect(pane.getByTestId("redline-remaining")).toHaveText("0 to review");

  // Closing and reopening the same comparison reuses the same redline Note rather than making a second one.
  const firstMindId = await window.getByTestId("mind-pane").getAttribute("data-mind-id");
  const redlineTab = window
    .getByTestId("mind-tab")
    .filter({ hasText: "Facility amendment: draft 1 → draft 2" });
  await redlineTab.hover();
  await redlineTab.locator("..").getByTestId("tab-close").click();

  await openAll(window);
  const row3 = documentInAll(window, "Facility amendment");
  await openDocumentMenu(row3);
  await pointAndClick(
    window,
    row3.getByTestId("document-file-actions").getByTestId("document.compareVersions"),
  );
  await expect(window.getByTestId("mind-pane")).toHaveAttribute("data-mind-id", firstMindId ?? "");

  await app.close();
});

test("closing an untouched redline Note discards it (#1337)", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);

  const dir1 = join(files, "v1");
  const dir2 = join(files, "v2");
  await mkdir(dir1, { recursive: true });
  await mkdir(dir2, { recursive: true });
  const draft1Path = join(dir1, "Amendment.docx");
  const draft2Path = join(dir2, "Amendment.docx");
  await writeFile(draft1Path, wordFile({ body: paragraph("Margin is 2.25% per annum.") }));
  await writeFile(draft2Path, wordFile({ body: paragraph("Margin is 2.50% per annum.") }));

  await importWordDraft(window, app, draft1Path, false);
  await expectReadyDocuments(window, 1);
  await importWordDraft(window, app, draft2Path, true);
  await waitForEarlierWordVersion(window, "Amendment");

  await openAll(window);
  const row = documentInAll(window, "Amendment");
  await openDocumentMenu(row);
  await pointAndClick(
    window,
    row.getByTestId("document-file-actions").getByTestId("document.compareVersions"),
  );
  await expect(window.getByTestId("redline-header-line")).toBeVisible();
  const redlineId = await window.getByTestId("mind-pane").getAttribute("data-mind-id");
  expect(redlineId).toBeTruthy();

  const redlineTab = window
    .getByTestId("mind-tab")
    .filter({ hasText: "Amendment: draft 1 → draft 2" });
  await redlineTab.hover();
  await redlineTab.locator("..").getByTestId("tab-close").click();

  await expect
    .poll(async () =>
      window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.listMinds()).some((m) => m.id === id);
      }, redlineId),
    )
    .toBe(false);

  await app.close();
});

import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { gone, withParts } from "../tests/helpers/workbookParts";
import { openDocumentFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/**
 * A workbook with a damaged sheet, opened (#3963): the sheet viewer says above its tabs which
 * sheet couldn't be read whole, as the unread lists say it, and a workbook none of whose sheets
 * could be read opens on the fix for a damaged file, not on an empty sheet. English and Chinese.
 */
const WORKBOOKS = join(__dirname, "../tests/fixtures/workbooks");
const SHEET2 = "xl/worksheets/sheet2.xml";
const allGone = { "xl/worksheets/sheet1.xml": gone, [SHEET2]: gone };

const CASES = {
  en: {
    fixture: "rows-out-of-view.xlsx",
    // All finds a Document by a part of its name, so neither name may hold the other.
    partly: "Ledger",
    broken: "Broken book",
    damaged: "“Filtered”: couldn’t be read whole, the file may be damaged",
    fix: "Damaged file: save a copy from its app, then add it",
  },
  "zh-CN": {
    fixture: "rows-out-of-view-zh.xlsx",
    partly: "台账",
    broken: "损坏的账簿",
    damaged: "“筛选”：未能完整读取，文件可能已损坏",
    fix: "文件已损坏：在它的应用中另存一份，再添加副本",
  },
} as const;

/** Saves a still into the run's results, which the specs workflow keeps. */
async function still(window: Page, name: string) {
  if (process.env.INCARNAMIND_KEEP_ARTIFACTS !== "1") return;
  await motionSettled(window);
  await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

let dataDir: string;
let library: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  library = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(library);
});

for (const [language, words] of Object.entries(CASES) as [
  keyof typeof CASES,
  (typeof CASES)[keyof typeof CASES],
][]) {
  test(`a damaged sheet is named above the tabs, and a workbook with none read opens on its fix (${language})`, async () => {
    test.setTimeout(120_000);
    const book = readFileSync(join(WORKBOOKS, words.fixture));
    await writeFile(join(library, `${words.partly}.xlsx`), withParts(book, { [SHEET2]: gone }));
    await writeFile(join(library, `${words.broken}.xlsx`), withParts(book, allGone));
    const { app, window } = await launchApp(dataDir, { home: library });
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await window.evaluate(async (path) => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addLinkedFolder(
        path,
      );
    }, library);
    await expect
      .poll(
        () =>
          window.evaluate(async () => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const documents = await bridge.listDocuments();
            return (
              documents.length === 2 &&
              documents.every((each) => each.status !== "queued" && each.status !== "extracting")
            );
          }),
        { timeout: 60_000 },
      )
      .toBe(true);

    await openDocumentFromAll(window, words.partly);
    const notice = window.getByTestId("viewer-sheet-damaged").filter({ visible: true });
    await expect(notice).toHaveText(words.damaged);
    await expect(window.getByTestId("viewer-sheet-tab").filter({ visible: true })).toHaveCount(1);
    await still(window, `damaged-sheet-${language}`);

    await openDocumentFromAll(window, words.broken);
    await expect(window.getByText(words.fix).filter({ visible: true })).toBeVisible();
    await expect(window.getByTestId("viewer-sheet-empty").filter({ visible: true })).toHaveCount(0);
    await still(window, `damaged-workbook-${language}`);
    await app.close();
  });
}

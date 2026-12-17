import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge, Document } from "../src/core/api";
import { xlsxOf } from "../tests/helpers/office";
import { documentInAll, openAll, openAllItemMenu, openDocumentFromAll } from "./all";
import {
  createDataFolder,
  launchApp,
  pointAndClick,
  removeDataFolder,
  secondWindow,
  setLanguage,
  setWindowSize,
} from "./app";

/**
 * A workbook read with its hidden sheets says so after a restart, and turns them off (#2338): its
 * menu's row is ticked and turns them off with Undo, its details say it in one line, and the
 * viewer's tabs say which sheets the workbook hides. English and Chinese, 1440 and 900 wide, with
 * a still of each.
 */
async function screenshot(window: Page, name: string): Promise<void> {
  await window.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== "running"),
  );
  await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

const WORDS = {
  en: {
    row: "Read hidden sheets too",
    panel: "Read with its hidden sheets",
    tab: "Hidden in the workbook",
  },
  "zh-CN": {
    row: "同时读取隐藏工作表",
    panel: "已连同隐藏工作表一起读取",
    tab: "在工作簿中已隐藏",
  },
} as const;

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

const bridge = (window: Page) => ({
  budget: () =>
    window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listDocuments()).find((each) => each.name === "Budget 2026") ?? null;
    }),
});

/** Waits until the workbook is read, with its hidden sheets or without. */
async function readAs(window: Page, hidden: boolean): Promise<Document> {
  let found: Document | null = null;
  await expect
    .poll(
      async () => {
        found = await bridge(window).budget();
        return found?.status === "ready" && found.readHiddenSheets === hidden;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  if (!found) throw new Error("The workbook isn't there.");
  return found;
}

async function open(language: "en" | "zh-CN"): Promise<{ app: ElectronApplication; window: Page }> {
  const { app, window } = await launchApp(dataDir, { home: library });
  await setWindowSize(app, window, 1440, 900);
  await setLanguage(window, language);
  return { app, window };
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a workbook read with its hidden sheets says so after a restart, and turns them off (${language})`, async () => {
    test.setTimeout(240_000);
    await writeFile(
      join(library, "Budget 2026.xlsx"),
      xlsxOf([
        { name: "Visible", rows: [["Region"], ["North"]] },
        { name: "Q3 raw", state: "hidden", rows: [["Secret"], ["1"]] },
        { name: "Q4 raw", state: "veryHidden", rows: [["Secret"], ["2"]] },
        { name: "Summary", rows: [["Total"], ["3"]] },
      ]),
    );
    const first = await open(language);
    await first.window.evaluate(async (path) => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addLinkedFolder(
        path,
      );
    }, library);
    const unread = await readAs(first.window, false);
    await first.window.evaluate(async (id) => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.readHiddenSheets(id);
    }, unread.id);
    await readAs(first.window, true);
    await first.app.close();

    // After a restart, nothing of the session's Undo is left: the menu, the details and the
    // viewer say it, and the menu turns it off.
    const { app, window } = await open(language);
    const words = WORDS[language];
    for (const width of [1440, 900]) {
      await setWindowSize(app, window, width, 900);
      await openAll(window);
      const item = documentInAll(window, "Budget 2026");
      const menu = await openAllItemMenu(window, item);
      const row = menu.getByTestId("document.readHiddenSheets");
      await expect(row).toHaveAttribute("aria-checked", "true");
      await expect(row).toContainText(words.row);
      await screenshot(window, `menu-${language}-${width}`);
      await window.keyboard.press("Escape");

      const again = await openAllItemMenu(window, item);
      await pointAndClick(window, again.getByTestId("file.info"));
      const panel = window.getByTestId("info-panel");
      await expect(panel.getByTestId("info-hidden-sheets")).toHaveText(words.panel);
      await screenshot(window, `panel-${language}-${width}`);
      await window.keyboard.press("Escape");
      await expect(panel).toBeHidden();

      await openDocumentFromAll(window, "Budget 2026");
      const tabs = window.getByTestId("viewer-sheet-tab");
      // Hidden sheets are read after the visible ones, which keep their Unit numbers (#740).
      await expect(tabs).toHaveText(["Visible", "Summary", "Q3 raw", "Q4 raw"]);
      for (const name of ["Visible", "Summary"]) {
        await expect(tabs.filter({ hasText: name })).not.toHaveAttribute("data-hidden");
      }
      for (const name of ["Q3 raw", "Q4 raw"]) {
        await expect(tabs.filter({ hasText: name })).toHaveAttribute("data-hidden", "true");
        await expect(tabs.filter({ hasText: name })).toHaveAccessibleDescription(words.tab);
      }
      await screenshot(window, `viewer-${language}-${width}`);
    }

    // The ticked row turns them off: the viewer drops them, the details say nothing of them, and a
    // second window on the same data follows.
    const other = await secondWindow(app);
    await openAll(window);
    const item = documentInAll(window, "Budget 2026");
    const menu = await openAllItemMenu(window, item);
    await pointAndClick(window, menu.getByTestId("document.readHiddenSheets"));
    await readAs(window, false);
    const off = await openAllItemMenu(window, item);
    await expect(off.getByTestId("document.readHiddenSheets")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await window.keyboard.press("Escape");
    await openDocumentFromAll(window, "Budget 2026");
    await expect(window.getByTestId("viewer-sheet-tab")).toHaveText(["Visible", "Summary"]);
    await openAll(other);
    const otherMenu = await openAllItemMenu(other, documentInAll(other, "Budget 2026"));
    await expect(otherMenu.getByTestId("document.readHiddenSheets")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await other.keyboard.press("Escape");
    await openDocumentFromAll(other, "Budget 2026");
    await expect(other.getByTestId("viewer-sheet-tab")).toHaveText(["Visible", "Summary"]);
    await other.close();

    // Undo reads them again.
    await window.keyboard.press("ControlOrMeta+z");
    await readAs(window, true);
    await expect(window.getByTestId("viewer-sheet-tab")).toHaveText([
      "Visible",
      "Summary",
      "Q3 raw",
      "Q4 raw",
    ]);
    await app.close();
  });
}

import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { allItems, openAll, openFolderInAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Taking the Notes out (#5078): several chosen in All, a Folder's, or all of them, one file for
 * each in a new folder where exports go.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await Promise.all([dataDir, sources].map(removeDataFolder));
});

const setUp = (window: Page, out: string) =>
  window.evaluate(async (folder) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.setOutputLocation(folder);
    const reports = await core.createLibraryGroup({ name: "Reports", description: "" });
    for (const title of ["Q3 lease review", "Harbour Street summary", "Rent comparison"]) {
      const { id } = await core.createMind({ title });
      await core.moveToFolder({ mindIds: [id], documentIds: [], folderId: reports.id });
    }
    await core.createMind({ title: "Reading list" });
  }, out);

for (const language of ["en", "zh-CN"] as const) {
  const words =
    language === "en"
      ? {
          settings: "Settings",
          menu: "Export 4 notes…",
          folder: /^Exports › Notes \d{4}-\d\d-\d\d$/,
          done: "Exported 4 notes",
          one: "Exported 2 notes",
          failed: "1 note couldn’t be exported",
        }
      : {
          settings: "设置",
          menu: "导出 4 篇笔记…",
          folder: /^Exports › 笔记 \d{4}-\d\d-\d\d$/,
          done: "已导出 4 篇笔记",
          one: "已导出 2 篇笔记",
          failed: "1 篇笔记未能导出",
        };

  // protects=several Notes, a Folder's and all of them are each exported from where the User stands, to the folder the window named (#5078); fails_when=a way in is missing, the window names another place, or a Note that failed isn't named.
  test(`exporting several notes (${language})`, async () => {
    const out = join(sources, "Exports");
    await mkdir(out);
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1200, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setUp(window, out);
      await openAll(window);
      const items = allItems(window);
      await expect(items).toHaveCount(4);
      for (let at = 0; at < 4; at++) {
        await items
          .nth(at)
          .getByTestId("all-open")
          .click({ modifiers: ["ControlOrMeta"] });
      }
      await expect(window.getByTestId("all-selection-export")).toHaveText(words.menu);
      await items.nth(1).getByTestId("all-open").click({ button: "right" });
      const row = window.getByTestId("notes.export").filter({ visible: true });
      await expect(row).toHaveText(words.menu);
      await expect(window.getByTestId("selection.delete").filter({ visible: true })).toBeVisible();
      await screenshot(window, `notes-export-menu-${language}`);
      await row.click();

      const dialog = window.getByTestId("notes-export");
      const place = dialog.getByTestId("export-save-to");
      await expect(place).toHaveText(words.folder);
      const named = ((await place.textContent()) ?? "").split(" › ")[1] ?? "";
      await screenshot(window, `notes-export-window-${language}`);
      await dialog.getByTestId("notes-export-start").click();
      await expect(dialog.getByRole("heading")).toHaveText(words.done);
      await expect(dialog.getByTestId("notes-exported-where")).toHaveText(words.folder);
      await screenshot(window, `notes-export-done-${language}`);
      await dialog.getByTestId("notes-export-close").click();
      await expect(dialog).toBeHidden();
      expect((await readdir(join(out, named))).toSorted()).toEqual([
        "Reading list.docx",
        "Reports",
      ]);
      expect(await readdir(join(out, named, "Reports"))).toHaveLength(3);

      await window.keyboard.press("Escape");
      const folder = await openFolderInAll(window, "Reports");
      await folder.getByTestId("folder-menu").click();
      await window.getByTestId("notes.export").filter({ visible: true }).click();
      await expect(place).toHaveText("Exports › Reports");
      await dialog.getByTestId("export-format").selectOption("markdown");
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const gone = (await core.listMinds()).find((mind) => mind.title === "Rent comparison");
        if (gone) await core.deleteMind(gone.id);
      });
      await dialog.getByTestId("notes-export-start").click();
      await expect(dialog.getByRole("heading")).toHaveText(words.one);
      await expect(dialog.getByTestId("notes-export-failed")).toHaveText(words.failed);
      await expect(dialog.getByTestId("notes-export-failure")).toContainText("Rent comparison");
      await screenshot(window, `notes-export-failed-${language}`);
      await window.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      expect((await readdir(join(out, "Reports"))).toSorted()).toEqual([
        "Harbour Street summary.md",
        "Q3 lease review.md",
      ]);

      await window
        .getByTestId("sidebar-footer")
        .getByRole("button", { name: words.settings, exact: true })
        .click();
      await window.getByTestId("export-all-notes").click();
      await expect(dialog.getByRole("heading")).toContainText("3");
      await expect(place).toHaveText(`Exports › ${named} 2`);
      await screenshot(window, `notes-export-all-${language}`);
    } finally {
      await app.close();
    }
  });
}

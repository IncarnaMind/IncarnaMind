import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { allItem, allItems, openAll, openFolderInAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Finding and tidying in a Library of some weeks (#5078): Search shows every match when asked, a
 * selection ends with the Folder it was made in, a deleted Folder says what stays, and Recently
 * deleted is reached from the top of a long All.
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

const LEASES = 24;
const name = (n: number) => `Lease ${String(n).padStart(2, "0")}`;

async function addLeases(window: Page): Promise<void> {
  await mkdir(sources, { recursive: true });
  const paths = Array.from({ length: LEASES }, (_, at) => join(sources, `${name(at + 1)}.md`));
  await Promise.all(
    paths.map((path, at) =>
      writeFile(
        path,
        at < 8
          ? `The notice period of unit ${at + 1} is ninety days.\n`
          : `Rent for unit ${at + 1} is due monthly.\n`,
      ),
    ),
  );
  await addDocuments(window, paths);
}

/** Puts the first three leases and a Note in a Folder, and makes an empty one. */
const fileSome = (window: Page) =>
  window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const reports = await core.createLibraryGroup({ name: "Reports", description: "" });
    await core.createLibraryGroup({ name: "Archive", description: "" });
    const documents = await core.listDocuments();
    const first = documents.filter((each) => /Lease 0[1-3]/.test(each.path)).map(({ id }) => id);
    const mind = await core.createMind({ title: "Summary" });
    await core.moveToFolder({ mindIds: [mind.id], documentIds: first, folderId: reports.id });
  });

const undoLine = (window: Page) => window.getByTestId("undo-line");
const palette = (window: Page) => window.getByTestId("palette");

for (const language of ["en", "zh-CN"] as const) {
  const words =
    language === "en"
      ? {
          all: "Show all 8",
          stays: "Moved “Reports” to Recently deleted. Its 3 files and 1 note stay in All.",
          empty: "This Folder is empty.",
          trash: "trash",
          deleted: "Recently deleted · 1",
        }
      : {
          all: "显示全部 8 个",
          stays: "已将“Reports”移到回收站，其中的 3 个文件和 1 篇笔记仍在“全部”中",
          empty: "这个文件夹里还没有内容。",
          trash: "垃圾桶",
          deleted: "回收站 · 1",
        };

  // protects=every text match can be reached in Search, a selection never acts on items of another Folder or that a search hides, a deleted Folder says its files stay, and Recently deleted is one press away and in sight (#5078); fails_when=matches past the fifth are cut without a word, the count bar follows the User into another Folder, or the section opens out of sight.
  test(`finding and tidying in a full Library (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1100, 700);
    await addLeases(window);
    await fileSome(window);

    await openAll(window);
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("notice period");
    const found = palette(window).locator('[data-group="documentText"]');
    const rows = found.getByTestId("palette-item");
    await expect(rows).toHaveCount(6);
    await expect(rows.last()).toContainText(words.all);
    await screenshot(window, `search-show-all-${language}`);
    await rows.last().click();
    await expect(rows).toHaveCount(8);
    await expect(rows.nth(5)).toHaveAttribute("aria-selected", "true");
    await expect(palette(window)).toBeVisible();
    await window.keyboard.press("Escape");

    await openFolderInAll(window, "Reports");
    await allItem(window, name(1)).click({ modifiers: ["ControlOrMeta"] });
    await allItem(window, name(2)).click({ modifiers: ["ControlOrMeta"] });
    await expect(window.getByTestId("all-selection")).toBeVisible();
    await openFolderInAll(window, "Archive");
    await expect(window.getByTestId("all-no-matches")).toContainText(words.empty);
    await expect(window.getByTestId("all-selection")).toHaveCount(0);
    await screenshot(window, `folder-empty-${language}`);

    const line = await openFolderInAll(window, "Reports");
    await allItem(window, name(1)).click({ modifiers: ["ControlOrMeta"] });
    await allItem(window, name(2)).click({ modifiers: ["ControlOrMeta"] });
    const chosen = window.getByTestId("all-items").locator('[aria-selected="true"]');
    await expect(chosen).toHaveCount(2);
    await window.getByTestId("all-search-button").click();
    await window.getByTestId("all-search").fill(name(2));
    await expect(chosen).toHaveCount(1);
    await window.getByTestId("all-search").fill("");
    await expect(allItem(window, name(1))).toBeVisible();
    await expect(chosen).toHaveCount(1);
    await line.getByTestId("folder-menu").click();
    await window
      .getByTestId("folder-actions")
      .filter({ visible: true })
      .getByTestId("folder.delete")
      .click();
    await expect(undoLine(window).getByTestId("undo-message")).toHaveText(words.stays);
    await screenshot(window, `folder-deleted-${language}`);

    await openAll(window);
    await expect(allItems(window).first()).toBeVisible();
    const heading = window.getByTestId("deleted-heading");
    await expect(heading).not.toBeInViewport();
    await window.getByTestId("all-filter-button").click();
    const entry = window.getByTestId("all-filter-deleted");
    await expect(entry).toHaveText(words.deleted);
    await screenshot(window, `filter-menu-${language}`);
    await entry.click();
    await expect(heading).toBeInViewport();
    await expect(window.getByTestId("deleted-name")).toBeInViewport();
    await screenshot(window, `recently-deleted-${language}`);

    await window.getByTestId("deleted-heading").click();
    await window.getByTestId("all-scroller").evaluate((element) => element.scrollTo(0, 0));
    await expect(heading).not.toBeInViewport();
    await window.keyboard.press("ControlOrMeta+k");
    await window.keyboard.type(words.trash);
    await palette(window).locator('[data-key="command:deleted.show"]').click();
    await expect(heading).toBeInViewport();
    await app.close();
  });
}

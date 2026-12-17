import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { allItems, allPage, openAll, searchAll } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openManageTags,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * A Tag's count in the Tags window shows that Tag's Documents in All (#1250), through All's own
 * filter: the menu lists the Tags in use after the Folders, counts the choice and clears it.
 */

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const shot = async (window: Page, name: string) => {
  await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
};

const shownNames = async (window: Page) =>
  (await allItems(window).getByTestId("all-open").allInnerTexts())
    .map((each) => each.trim().replace(/\.txt$/, ""))
    .sort();

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: Parameters<typeof translate>[1], values?: Record<string, string | number>) =>
    translate(language, key, values);

  test(`a Tag's count in the Tags window shows only its Documents in All, through All's filter, which lists the Tags in use, counts, combines and clears them, at 1440 and 900 (${language})`, async () => {
    test.setTimeout(240_000);
    for (const name of ["Tide tables", "Harbour report", "Ferry times"]) {
      await writeFile(join(sources, `${name}.txt`), `${name}: the harbour's notes.\n`);
    }
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1440, 900);
      await addDocuments(
        window,
        ["Tide tables", "Harbour report", "Ferry times"].map((name) =>
          join(sources, `${name}.txt`),
        ),
      );
      await writeNote(window, "Harbour Note", [{ text: "Boats wait at low water." }]);
      const ids = await (await coreOf(window)).evaluate(async (core) => {
        const harbour = await core.createTag({ name: "Harbour", colour: "teal" });
        const tides = await core.createTag({ name: "Tides", colour: "yellow" });
        await core.createTag({ name: "Unused" });
        const documents = await core.listDocuments();
        const id = (name: string) => documents.find((each) => each.name.startsWith(name))?.id ?? "";
        await core.addTagToDocuments([id("Tide tables"), id("Harbour report")], harbour.id);
        await core.addTagToDocuments([id("Tide tables")], tides.id);
        return { harbour: harbour.id, tides: tides.id };
      });

      // All narrowed first, by a search: the count pressed replaces it.
      await searchAll(window, "Ferry");
      await expect.poll(() => shownNames(window)).toEqual(["Ferry times"]);

      await openManageTags(window, language);
      const dialog = window.getByTestId("tags-dialog");
      const count = dialog
        .locator(`[data-testid="tag-row"][data-tag-id="${ids.harbour}"]`)
        .getByTestId("tag-count");
      await expect(count).toHaveAttribute("data-count", "2");
      await expect(count).toHaveAccessibleName(t("tags.dialog.show", { name: "Harbour" }));
      await pointAndClick(window, count);
      await expect(dialog).toBeHidden();
      await expect(allPage(window)).toBeVisible();
      await expect.poll(() => shownNames(window)).toEqual(["Harbour report", "Tide tables"]);
      const button = allPage(window).getByTestId("all-filter-button");
      await expect(button).toHaveAccessibleName(`${t("all.filterSort")} (1)`);
      await shot(window, `tag-filtered-1440-${language}`);

      // The menu's Tags, after the Folders: those in use only, the pressed one chosen.
      await button.click();
      const menu = window.getByTestId("all-filter-menu");
      const tagRows = menu.getByTestId("all-filter-tag");
      await expect(tagRows).toHaveText(["Harbour", "Tides"]);
      await expect(
        menu.locator(`[data-testid="all-filter-tag"][data-value="${ids.harbour}"]`),
      ).toHaveAttribute("aria-checked", "true");
      const folders = await menu.getByTestId("all-filter-folders").boundingBox();
      const tags = await menu.getByTestId("all-filter-tags").boundingBox();
      expect(folders && tags && tags.y > folders.y).toBe(true);
      await shot(window, `tag-menu-1440-${language}`);

      // Several Tags: any of them. Tides alone: its one Document.
      await menu.locator(`[data-testid="all-filter-tag"][data-value="${ids.tides}"]`).click();
      await expect(button).toHaveAccessibleName(`${t("all.filterSort")} (2)`);
      await expect.poll(() => shownNames(window)).toEqual(["Harbour report", "Tide tables"]);
      await menu.locator(`[data-testid="all-filter-tag"][data-value="${ids.harbour}"]`).click();
      await expect.poll(() => shownNames(window)).toEqual(["Tide tables"]);

      // With a format no tagged item has, nothing matches: the page's own empty state clears it.
      await menu.locator('[data-testid="all-filter-kind"][data-value="note"]').click();
      await window.keyboard.press("Escape");
      const none = allPage(window).getByTestId("all-no-matches");
      await expect(none).toBeVisible();
      await none.getByTestId("all-clear-all").click();
      await expect
        .poll(() => shownNames(window))
        .toEqual(["Ferry times", "Harbour Note", "Harbour report", "Tide tables"]);

      // At 900: pressed again from the Tags window, the menu open and the page.
      await setWindowSize(app, window, 900, 760);
      await openManageTags(window, language);
      await pointAndClick(window, count);
      await expect(dialog).toBeHidden();
      await expect.poll(() => shownNames(window)).toEqual(["Harbour report", "Tide tables"]);
      await shot(window, `tag-filtered-900-${language}`);
      await button.click();
      await expect(tagRows).toHaveCount(2);
      await shot(window, `tag-menu-900-${language}`);
      await window.keyboard.press("Escape");

      // A deleted Tag leaves the filter: All shows everything again.
      await (await coreOf(window)).evaluate((core, id) => core.deleteTag(id), ids.harbour);
      await expect(button).toHaveAccessibleName(t("all.filterSort"));
      await expect
        .poll(() => shownNames(window))
        .toEqual(["Ferry times", "Harbour Note", "Harbour report", "Tide tables"]);
      await openAll(window);
    } finally {
      await app.close();
    }
  });
}

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { allItem, allItemByKey, allPage, fromFolderMenu, openAll, openFolderInAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMindName,
  launchApp,
  nameMind,
  newMind,
  removeDataFolder,
  setWindowSize,
  typeWithInputMethod,
} from "./app";

/*
 * In All (docs/agents/interaction.md, rules 1 and 6): Enter on a focused Note or Document opens
 * it; F2 renames it in place; Esc cancels; Enter saves, but not while an input method is
 * composing. A Folder is renamed the same way from its line. Each runs in English and Chinese.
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

const setLanguage = (window: Page, language: "en" | "zh-CN") =>
  window.evaluate(
    (value) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: value },
      }),
    language,
  );

const createFolder = (window: Page, name: string) =>
  window.evaluate(
    (value) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.createLibraryGroup({
        name: value,
        description: "",
      }),
    name,
  );

/** The field an item's name is typed in, while it is being renamed. */
const nameField = (window: Page): Locator => allPage(window).locator("input");

/** F2 renames and Esc cancels; Enter saves; an input method's Enter doesn't. */
async function renames(window: Page, from: string, to: string) {
  const key = await allItem(window, from).getAttribute("data-item");
  if (!key) throw new Error(`${from} isn't in All.`);
  const item = allItemByKey(window, key).getByTestId("all-open");
  const opener = (name: string) => item.filter({ hasText: name });
  const field = nameField(window);
  await opener(from).focus();
  await window.keyboard.press("F2");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(from);
  await window.keyboard.type("Not this");
  await window.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(opener(from)).toBeFocused();

  await window.keyboard.press("F2");
  await expect(field).toBeFocused();
  await field.fill(to);
  await window.keyboard.press("Enter");
  // The item has the focus again, wherever the new name put it in the list.
  await expect(opener(to)).toBeFocused();
  await expect(field).toHaveCount(0);

  await window.keyboard.press("F2");
  await expect(field).toBeFocused();
  await typeWithInputMethod(window, field, "新名称");
  await expect(opener("新名称")).toBeFocused();
  await expect(field).toHaveCount(0);
}

for (const language of ["en", "zh-CN"] as const) {
  test(`Enter opens a focused Note or Document in All, F2 renames it, and a Folder renames from its line (${language})`, async () => {
    await writeFile(join(sources, "Tides.txt"), "Spring tides come twice a month.\n");
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1100, 700);
      await dismissChatSetup(window);
      await addDocuments(window, [join(sources, "Tides.txt")]);
      await createFolder(window, "Ocean");
      await newMind(window);
      await nameMind(window, "Shortlist");
      await newMind(window);
      await nameMind(window, "Notes");
      await setLanguage(window, language);

      // Enter opens a Note that isn't open, and starts no rename.
      await openAll(window);
      const shortlist = allItem(window, "Shortlist").getByTestId("all-open");
      await shortlist.focus();
      await window.keyboard.press("Enter");
      await expect(frontMindName(window)).toHaveText("Shortlist");
      await expect(nameField(window)).toHaveCount(0);

      // Enter opens a Document in the viewer.
      await openAll(window);
      await allItem(window, "Tides").getByTestId("all-open").focus();
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("viewer-title")).toHaveText("Tides");

      await openAll(window);
      await renames(window, "Notes", "Reading list");
      await renames(window, "Tides", "Tide tables");

      // A Folder renames from its line in All, Esc cancelling and Enter saving.
      await openFolderInAll(window, "Ocean");
      await fromFolderMenu(window, "folder.rename");
      const field = window.getByTestId("all-folder-line").locator("input");
      await expect(field).toBeFocused();
      await window.keyboard.type("Not this");
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("all-folder-line")).toContainText("Ocean");
      await fromFolderMenu(window, "folder.rename");
      await field.fill("Seas");
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("all-folder-line")).toContainText("Seas");
    } finally {
      await app.close();
    }
  });
}

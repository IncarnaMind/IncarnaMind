import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { allItem, fromAllItemMenu, openAll, openFromAll, openRecentlyDeleted } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  frontMindName,
  launchApp,
  mindWrittenBefore,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  tabMenu,
} from "./app";

/*
 * Undo puts the Note back on screen (#2195): a Note's delete closes its tabs, so its restore
 * has to open them again, from the tab's menu, its sidebar row or ⌘K, in either language.
 * A row in the list with nothing on screen reads as an Undo that did nothing.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const LANGUAGES = ["en", "zh-CN"] as const;

const TITLE = "Harbour log";
const WORDS = "The harbour log for the week.";

const noteRow = (window: Page, title: string): Locator => allItem(window, title);

const undoAction = (window: Page) =>
  pointAndClick(window, window.getByTestId("undo-line").getByTestId("undo-action"));

/** What the User sees once the Note is back: its page in front, its words on it. */
async function expectNoteOnScreen(window: Page): Promise<void> {
  await expect(frontMindName(window)).toHaveText(TITLE);
  await expect(frontMind(window)).toContainText(WORDS);
}

/** Two Notes, the one under test open in front of "Tide tables". */
async function twoNotes(window: Page): Promise<void> {
  await dismissChatSetup(window);
  await mindWrittenBefore(window, "Tide tables", [{ note: "Neap tides are the smallest." }]);
  await mindWrittenBefore(window, TITLE, [{ note: WORDS }]);
  await openFromAll(window, "Tide tables");
  await openFromAll(window, TITLE);
  // Each shown from its own tab, so the one before the Note under test is "Tide tables", not All.
  const tab = (title: string) => window.getByTestId("mind-tab").filter({ hasText: title });
  await pointAndClick(window, tab("Tide tables"));
  await expect(frontMindName(window)).toHaveText("Tide tables");
  await pointAndClick(window, tab(TITLE));
  await expectNoteOnScreen(window);
}

for (const language of LANGUAGES) {
  test(`a Note deleted from its tab menu is the one on screen again after Undo (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, language);
    await twoNotes(window);

    const menu = await tabMenu(window);
    await pointAndClick(window, menu.getByTestId("mind.delete"));
    // The delete took the Note off the screen: the other one shows.
    await expect(frontMindName(window)).toHaveText("Tide tables");
    await expect(noteRow(window, TITLE)).toHaveCount(0);
    await screenshot(window, `deleted-${language}`);

    await undoAction(window);

    await screenshot(window, `undone-${language}`);
    await expectNoteOnScreen(window);
    await app.close();
  });

  test(`a Note deleted from its ⋯ in All is back in All and in its tab after ⌘Z, with All kept in front (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, language);
    await twoNotes(window);

    await openAll(window);
    const row = noteRow(window, TITLE);
    await fromAllItemMenu(window, row, "mind.delete");
    await expect(row).toHaveCount(0);

    await window.keyboard.press("ControlOrMeta+z");

    // Nothing replaces what the User is in: the Note is listed again and its tab is back.
    await expect(row).toHaveCount(1);
    await expect(window.getByTestId("all-page")).toBeVisible();
    await expect(window.getByTestId("mind-tab").filter({ hasText: TITLE })).toHaveCount(1);
    await app.close();
  });
}

for (const language of LANGUAGES) {
  test(`a Note deleted from ⌘K is the one on screen again after Undo (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, language);
    await twoNotes(window);

    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("> delete");
    await pointAndClick(window, window.locator('[data-key="command:mind.delete"]'));
    await expect(frontMindName(window)).toHaveText("Tide tables");
    await expect(noteRow(window, TITLE)).toHaveCount(0);

    await undoAction(window);

    await expectNoteOnScreen(window);
    await app.close();
  });

  test(`a Note restored from Recently deleted leaves All in front, with no tab of it (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, language);
    await twoNotes(window);

    const menu = await tabMenu(window);
    await pointAndClick(window, menu.getByTestId("mind.delete"));
    await expect(frontMindName(window)).toHaveText("Tide tables");

    // Recently deleted is at the foot of All, so the User goes there to restore it.
    await openRecentlyDeleted(window);
    const deleted = window.getByTestId("deleted-item").filter({ hasText: TITLE });
    await pointAndClick(window, deleted.getByTestId("deleted-restore"));
    await expect(noteRow(window, TITLE)).toBeVisible();

    // Nothing replaces what the User is in: All stays, and no tab of the Note opens.
    await expect(window.getByTestId("all-page")).toBeVisible();
    await expect(frontMindName(window)).toHaveCount(0);
    await expect(window.getByTestId("mind-tab").filter({ hasText: TITLE })).toHaveCount(0);
    await app.close();
  });
}

for (const language of LANGUAGES) {
  test(`Undo of a Note deleted from its tab menu is where it was: the same tab, shown, after a second delete and Undo (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, language);
    await twoNotes(window);
    const shownTabId = () =>
      window
        .locator('[data-testid="mind-tab"][aria-selected="true"]')
        .first()
        .getAttribute("data-tab-id");
    const kept = await shownTabId();

    const deleteFromTabMenu = async () => {
      const menu = await tabMenu(window);
      await pointAndClick(window, menu.getByTestId("mind.delete"));
      await expect(frontMindName(window)).toHaveText("Tide tables");
    };

    await deleteFromTabMenu();
    await undoAction(window);
    await expectNoteOnScreen(window);
    expect(await shownTabId()).toBe(kept);

    await deleteFromTabMenu();
    await undoAction(window);
    await expectNoteOnScreen(window);
    // One tab of the Note, not two: the delete-and-restore twice over leaves no copy behind.
    await expect(window.getByTestId("mind-tab").filter({ hasText: TITLE })).toHaveCount(1);
    expect(await shownTabId()).toBe(kept);
    await app.close();
  });
}

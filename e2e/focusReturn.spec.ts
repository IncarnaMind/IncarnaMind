import { expect, test } from "@playwright/test";
import { allItems, openAll, openFolderInAll } from "./all";
import {
  checkCard,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  frontMind,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
} from "./ownAiStandIn";

/*
 * Esc out of an overlay leaves the field behind it able to type (#2107).
 * Chromium gives a text field the focus back when an overlay over it closes,
 * but not its caret, so the word typed next went nowhere. The palette, the
 * popover menus and the dialogs take and give back the focus through one
 * helper now, and every check below runs in English and Simplified Chinese.
 */

let dataDir: string;
let binDir: string;
let homeDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  binDir = await createDataFolder();
  homeDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(binDir);
  await removeDataFolder(homeDir);
});

test("Esc out of the editor's ⌘K still types: the whole word lands in the Note", async () => {
  for (const [language, word] of [
    ["en", "harvest"],
    ["zh-CN", "调查"],
  ] as const) {
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, 1280, 660);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await newMind(window);
    await enterContent(window);
    await window.keyboard.type("Alpha");
    if (language !== "en") await setLanguage(window, language);

    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toBeHidden();
    await enterContent(window);
    await window.keyboard.type(word);
    await expect(frontMind(window).getByTestId("mind-editor")).toHaveText(`Alpha${word}`);
    await app.close();
  }
});

test("Esc out of ⌘K leaves the Note's own-AI input able to type, with the caret it had", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  for (const [language, word] of [
    ["en", "harvest"],
    ["zh-CN", "调查"],
  ] as const) {
    const { app, window } = await launchApp(dataDir, { home: homeDir, ownAi: shim });
    await setWindowSize(app, window, 1280, 660);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await newMind(window);
    const input = window.getByTestId("note-ask-input");
    await input.click();
    await window.keyboard.type("first ");
    await window.keyboard.press("End");
    await expect(input).toHaveValue("first ");
    if (language !== "en") await setLanguage(window, language);

    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toBeHidden();
    // The field looks focused, as it did before: what the keys do is the point.
    await expect(input).toBeFocused();

    await window.keyboard.type(word);
    await expect(input).toHaveValue(`first ${word}`);
    await app.close();
  }
});

test("Esc out of a ⋯ menu gives the focus back to the row it was opened from, in both languages", async () => {
  for (const language of ["en", "zh-CN"] as const) {
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, 1280, 660);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await newMind(window);
    if (language !== "en") await setLanguage(window, language);

    await openAll(window);
    const mind = allItems(window).first();
    const row = mind.getByTestId("all-open");
    const menu = mind.getByTestId("mind-actions");
    await row.focus();
    await expect(row).toBeFocused();
    await window.keyboard.press("Shift+F10");
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId("mind.open")).toBeFocused();

    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(row).toBeFocused();
    // The row takes the keys again: the menu opens from it once more.
    await window.keyboard.press("Shift+F10");
    await expect(menu).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await app.close();
  }
});

test("Esc out of dialogs opened from a menu returns focus to the menu opener, or a visible page control if that opener is gone", async () => {
  test.setTimeout(90_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1280, 720);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    const folderId = await (await coreOf(window)).evaluate(async (core) => {
      const folder = await core.createLibraryGroup({ name: "Harbour pack", description: "" });
      return folder.id;
    });
    await writeNote(window, "Harbour brief", [{ text: "Harbour brief." }], { folderId });

    // 1. Add a web page opened from + › More returns focus to + on Escape.
    const plus = window.getByTestId("plus-menu");
    await pointAndClick(window, plus);
    const more = window.getByTestId("plus-more");
    await expect(more).toBeVisible();
    await more.click();
    const webItem = window.getByTestId("plus-add-web-page");
    await expect(webItem).toBeVisible();
    await webItem.click();
    const webDialog = window.getByTestId("add-web-page-dialog");
    await expect(webDialog).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(webDialog).toBeHidden();
    await expect(plus).toBeFocused();

    // 2. Export notes dialog opened from a Folder's ⋯ menu in All returns focus to that ⋯ button on Escape.
    const folder = await openFolderInAll(window, "Harbour pack");
    const moreButton = folder.getByTestId("folder-menu");
    await pointAndClick(window, moreButton);
    const exportItem = window.getByTestId("notes.export").filter({ visible: true });
    await expect(exportItem).toBeVisible();
    await pointAndClick(window, exportItem);
    const exportDialog = window.getByTestId("notes-export");
    await expect(exportDialog).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(exportDialog).toBeHidden();
    await expect(moreButton).toBeFocused();

    // 3. If the menu opener disappears before Escape, focus lands on a visible page control, never body.
    await pointAndClick(window, moreButton);
    await expect(exportItem).toBeVisible();
    await pointAndClick(window, exportItem);
    await expect(exportDialog).toBeVisible();
    await (await coreOf(window)).evaluate((core, id) => core.deleteLibraryGroup(id), folderId);
    await expect(moreButton).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(exportDialog).toBeHidden();
    const landed = await window.evaluate(() => {
      const el = document.activeElement;
      return {
        isBody: el === document.body || el === document.documentElement || el === null,
        connected: el?.isConnected ?? false,
      };
    });
    expect(landed).toEqual({ isBody: false, connected: true });
  } finally {
    await app.close();
  }
});

test("with three tabs open and the last shown, fallback lands on the shown tab and Esc from the check card leaves Cmd+K on the Note", async () => {
  test.setTimeout(90_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1280, 720);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await openAll(window);
    await newMind(window);
    await newMind(window);
    await window.keyboard.type("Harbour revenue was 42 million.");
    const tabs = window.locator('[data-testid="tab-group"][data-focused] [role="tab"]');
    await expect(tabs).toHaveCount(3);
    const shownTab = tabs.nth(2);
    await expect(shownTab).toHaveAttribute("aria-selected", "true");

    // Open Cmd+K when focus is on body (no opener to return to) and press Escape: focus lands on the 3rd (shown) tab, never a close button or tab 1.
    await window.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toBeHidden();
    await expect(shownTab).toBeFocused();

    // Open the Note's check card and press Escape: focus lands on the check button and Cmd+K offers the Note's commands.
    const noteCheck = window.getByTestId("note-head-badge").getByTestId("note-check");
    await expect(noteCheck).toBeEnabled();
    const card = await checkCard(window);
    await expect(card).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(noteCheck).toBeFocused();
    await window.keyboard.press("ControlOrMeta+k");
    const search = window.getByTestId("palette-search");
    await expect(search).toBeFocused();
    await search.fill("Duplicate");
    await expect(
      window.getByTestId("palette-item").filter({ hasText: "Duplicate" }).first(),
    ).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toBeHidden();
  } finally {
    await app.close();
  }
});

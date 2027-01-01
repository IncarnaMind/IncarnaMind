import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { allItem, allItems, fromAllItemMenu, openAll } from "./all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const LANGUAGES = ["en", "zh-CN"] as const;

const mindRow = (window: Page, title: string): Locator => allItem(window, title);

const mindItem = (window: Page, title: string): Locator =>
  mindRow(window, title).getByTestId("all-open");

const rowTitles = async (window: Page) => {
  await openAll(window);
  return allItems(window).getByTestId("all-open").allTextContents();
};

/** Each a moment after the one before: All lists two of the same millisecond by name (#1741). */
const mindsNamed = (window: Page, ...titles: string[]) =>
  window.evaluate(async (names) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    for (const title of names) {
      await core.createMind({ title });
      await new Promise((done) => setTimeout(done, 5));
    }
  }, titles);

for (const language of LANGUAGES) {
  test(`after Record a meeting and the first time's Start, it records and the notes have the focus, with no start block or card (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1100, 720);
    await setLanguage(window, language);

    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-record-meeting"));
    await pointAndClick(window, window.getByTestId("first-recording-start"));
    await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
    await expect(window.locator('[data-testid="mind-editor"]:visible')).toBeFocused();
    await expect(window.getByTestId("meeting-start")).toHaveCount(0);
    await expect(window.locator("dialog[open]")).toHaveCount(0);
    expect(
      (await (await coreOf(window)).evaluate((core) => core.listMeetings())).map(
        (each) => each.status,
      ),
    ).toEqual(["recording"]);
    await app.close();
  });
}

test("after Record a meeting by keyboard, Enter on the first time's Start records and what is typed next goes into the notes", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1100, 720);

  await window.getByTestId("plus-menu").focus();
  await window.keyboard.press("Enter");
  await window.getByTestId("plus-record-meeting").focus();
  await window.keyboard.press("Enter");
  // The first time on a device, the sheet's Start has the focus: Enter records.
  await expect(window.getByTestId("first-recording-start")).toBeFocused();
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
  const notes = window.locator('[data-testid="mind-editor"]:visible');
  await expect(notes).toBeFocused();

  await window.keyboard.type("Agenda");
  await expect(notes).toContainText("Agenda");
  await expect(window.locator("dialog[open]")).toHaveCount(0);
  await app.close();
});

for (const language of LANGUAGES) {
  test(`after Delete in a Mind's menu, the focus is on the next Mind's row, and Undo brings the Mind back (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, language);
    await mindsNamed(window, "Alpha", "Bravo", "Charlie");
    await expect.poll(() => rowTitles(window)).toEqual(["Charlie", "Bravo", "Alpha"]);

    const deleteFromMenu = async (title: string) => {
      const row = mindRow(window, title);
      await fromAllItemMenu(window, row, "mind.delete");
      await expect(row).toHaveCount(0);
    };

    await deleteFromMenu("Charlie");
    await expect(mindItem(window, "Bravo")).toBeFocused();

    await window.keyboard.press("ControlOrMeta+z");
    await expect(mindItem(window, "Charlie")).toBeVisible();
    await expect(mindItem(window, "Bravo")).toBeFocused();

    const last = (await rowTitles(window)).at(-1) ?? "";
    const previous = (await rowTitles(window)).at(-2) ?? "";
    await deleteFromMenu(last);
    await expect(mindItem(window, previous)).toBeFocused();

    await window.keyboard.press("ControlOrMeta+z");
    await expect(mindItem(window, last)).toBeVisible();
    await expect(mindItem(window, previous)).toBeFocused();
    await app.close();
  });
}

test("after Delete of the only item in All, the focus is on All's filter, and Undo brings the Mind back", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1440, 900);
  await mindsNamed(window, "Solo");
  await openAll(window);

  const row = mindRow(window, "Solo");
  await fromAllItemMenu(window, row, "mind.delete");
  await expect(row).toHaveCount(0);
  const above = window.locator('[data-testid="all-filter"][aria-selected="true"]');
  await expect(above).toBeFocused();

  await window.keyboard.press("ControlOrMeta+z");
  await expect(mindItem(window, "Solo")).toBeVisible();
  await expect(above).toBeFocused();
  await app.close();
});

test("after Delete from a Mind's menu opened with the keyboard, the focus is on the next row", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1440, 900);
  await mindsNamed(window, "Alpha", "Bravo", "Charlie");
  await expect.poll(() => rowTitles(window)).toEqual(["Charlie", "Bravo", "Alpha"]);

  await mindItem(window, "Bravo").focus();
  await window.keyboard.press("Shift+F10");
  const menu = window.locator('[role="menu"][data-testid$="-actions"]:visible');
  await expect(menu).toBeVisible();
  await menu.getByTestId("mind.delete").focus();
  await window.keyboard.press("Enter");
  await expect(mindItem(window, "Bravo")).toHaveCount(0);
  await expect(mindItem(window, "Alpha")).toBeFocused();
  await app.close();
});

test("after Duplicate and Delete from the Note's menu by keyboard, focus lands in the new Note or on the remaining tab", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1100, 720);
    await mindsNamed(window, "Harbour brief");
    await openAll(window);
    await mindItem(window, "Harbour brief").click();
    await expect(window.locator('[data-testid="mind-editor"]:visible')).toBeVisible();

    await window.getByTestId("page-menu").focus();
    await window.keyboard.press("Enter");
    const menu = window.locator('[role="menu"][data-testid="page-actions"]:visible');
    await expect(menu).toBeVisible();
    await menu.getByTestId("mind.duplicate").focus();
    await window.keyboard.press("Enter");
    await expect(window.locator('[data-testid="mind-editor"]:visible')).toBeFocused();

    await window.getByTestId("page-menu").focus();
    await window.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await menu.getByTestId("mind.delete").focus();
    await window.keyboard.press("Enter");
    await expect
      .poll(() =>
        window.evaluate(
          () => document.activeElement !== null && document.activeElement !== document.body,
        ),
      )
      .toBe(true);
  } finally {
    await app.close();
  }
});

import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  allItem,
  allPage,
  expectNoteCount,
  fromAllItemMenu,
  openAll,
  openAllItemMenu,
  showAllAs,
} from "./all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  frontMindName,
  leaveText,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import { endFeel, startFeel } from "./feel";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const opener = (window: Page, title: string) => allItem(window, title).getByTestId("all-open");

const mindsNamed = (window: Page, ...titles: string[]) =>
  window.evaluate(async (names) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    for (const title of names) await core.createMind({ title });
  }, titles);

test("All: open, rename in place, move, delete and Undo, and a new Note and Folder", async () => {
  const run = await startFeel(dataDir, "all");
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await (await coreOf(window)).evaluate((core) =>
    core.createLibraryGroup({ name: "Finance", description: "" }),
  );
  await mindsNamed(window, "Alpha", "Bravo", "Charlie");
  await openAll(window);
  await showAllAs(window, "list");

  await feel.step("open a Note", async () => {
    await pointAndClick(window, opener(window, "Bravo"));
    await expect(frontMindName(window)).toHaveText("Bravo");
  });

  await feel.step("rename in place", async () => {
    await openAll(window);
    await opener(window, "Bravo").focus();
    await window.keyboard.press("F2");
    const field = allPage(window).locator("input");
    await expect(field).toBeFocused();
    await field.fill("Budget");
    await window.keyboard.press("Enter");
    await expect(opener(window, "Budget")).toBeVisible();
  });
  await feel.expectFocus("rename in place", opener(window, "Budget"));

  await feel.step("menu opened and closed", async () => {
    const menu = await openAllItemMenu(window, allItem(window, "Budget"));
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });
  // The ⋯ button shows only on hover, so Esc gives focus back to its item (ObjectMenu).
  await feel.expectFocus("menu opened and closed", opener(window, "Budget"));

  await feel.step("move to a Folder", async () => {
    await fromAllItemMenu(window, allItem(window, "Budget"), "mind.moveTo");
    const picker = window.locator('[data-testid="move-to-picker"]:visible');
    await pointAndClick(
      window,
      picker.getByTestId("move-to-option").filter({ hasText: "Finance" }),
    );
    await expect(picker).toHaveCount(0);
    await expect(allItem(window, "Budget").getByTestId("all-folder")).toHaveText("Finance");
  });
  await feel.expectFocus("move to a Folder", opener(window, "Budget"));

  await feel.step(
    "delete",
    async () => {
      await fromAllItemMenu(window, allItem(window, "Alpha"), "mind.delete");
      await expect(allItem(window, "Alpha")).toHaveCount(0);
    },
    { moves: "all-row" },
  );
  await feel.expectFocus("delete", opener(window, "Charlie"));

  await feel.step(
    "Undo",
    async () => {
      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(allItem(window, "Alpha")).toBeVisible();
    },
    { moves: "all-row" },
  );

  await feel.step("new Note", async () => {
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-new-mind"));
    await expectNoteCount(window, 4);
  });
  await feel.expectFocus("new Note", window.locator('[data-testid="mind-editor"]:visible'));

  await feel.step("new Folder", async () => {
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-new-folder"));
    await expect(window.getByTestId("all-folder-line").locator("input")).toBeVisible();
  });
  await feel.expectFocus("new Folder", window.getByTestId("all-folder-line").locator("input"));

  await endFeel(run);
});

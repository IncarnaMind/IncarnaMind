import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  allItem,
  allItemByKey,
  fromAllItemMenu,
  fromFolderMenu,
  openAll,
  openFolderInAll,
} from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  nameMind,
  newMind,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

/*
 * Every name renames where it is shown (docs/agents/interaction.md, rule 1):
 * a Document in the viewer's header and its item in All, a Folder on its line
 * in All, a Mind in its tab and its item. No dialog opens, and the core holds
 * the new name.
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

const documentNames = async (window: Page) =>
  (await (await coreOf(window)).evaluate((core) => core.listDocuments())).map((each) => each.name);

async function writeTexts(...names: string[]): Promise<string[]> {
  return Promise.all(
    names.map(async (name) => {
      const path = join(sources, `${name}.txt`);
      await writeFile(path, `${name} notes.\n`);
      return path;
    }),
  );
}

/** Esc keeps the old name; Enter on a blank or the same name changes nothing. */
async function cancels(window: Page, field: Locator, shown: Locator, name: string) {
  await expect(field).toBeFocused();
  await window.keyboard.type("Not this");
  await window.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(shown).toHaveText(name);
}

test("a Document renames in its item in All and in the viewer's header, by double-click, F2 and the menu, with no dialog", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await addDocuments(window, await writeTexts("Tides"));
    await openAll(window);

    // Its item in All: F2 (a click opens the Document, so a double-click can't stay here).
    const key = await allItem(window, "Tides").getAttribute("data-item");
    if (!key) throw new Error("Tides isn't in All.");
    const row = allItemByKey(window, key);
    const name = row.getByTestId("all-open");
    await name.focus();
    await window.keyboard.press("F2");
    const field = row.getByRole("textbox");
    await cancels(window, field, name, "Tides");
    await expect(name).toBeFocused();
    await window.keyboard.press("F2");
    await field.fill("Tide tables");
    await window.keyboard.press("Enter");
    await expect(name).toHaveText("Tide tables");
    await expect.poll(() => documentNames(window)).toEqual(["Tide tables"]);
    await expect(window.getByRole("dialog")).toHaveCount(0);

    // Its menu's Rename.
    await fromAllItemMenu(window, row, "document.rename");
    await expect(field).toBeFocused();
    await field.fill("Tide notes");
    await window.keyboard.press("Enter");
    await expect(name).toHaveText("Tide notes");

    // The viewer's header: open it, then double-click its name, or press F2 on it.
    await pointAndClick(window, name);
    const title = window.getByTestId("viewer-header").getByTestId("viewer-title");
    await expect(title).toHaveText("Tide notes");
    await title.dblclick();
    const header = window.getByTestId("viewer-title-rename");
    await expect(header).toBeFocused();
    await header.fill("Tide log");
    await window.keyboard.press("Enter");
    await expect(title).toHaveText("Tide log");
    await title.focus();
    await window.keyboard.press("F2");
    await expect(header).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(title).toHaveText("Tide log");
    await expect.poll(() => documentNames(window)).toEqual(["Tide log"]);
  } finally {
    await app.close();
  }
});

test("a Folder renames on its line in All from its menu: Esc keeps the name, a blank one changes nothing", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate(async (core) => {
      await core.createLibraryGroup({ name: "Finance", description: "Invoices" });
    });
    const line = await openFolderInAll(window, "Finance");
    const field = line.getByRole("textbox");
    await fromFolderMenu(window, "folder.rename");
    await cancels(window, field, line.getByTestId("all-folder-name"), "Finance");

    await fromFolderMenu(window, "folder.rename");
    await field.fill("   ");
    await window.keyboard.press("Enter");
    await expect(field).toHaveCount(0);
    await expect(line).toContainText("Finance");
    await expect(window.getByRole("alert")).toHaveCount(0);

    await fromFolderMenu(window, "folder.rename");
    await field.fill("Accounts");
    await window.keyboard.press("Enter");
    await expect(line).toContainText("Accounts");
    await expect(window.getByRole("dialog")).toHaveCount(0);
    const names = await (await coreOf(window)).evaluate(async (core) =>
      (await core.getLibrary()).groups.map((group) => group.name),
    );
    expect(names).toEqual(["Accounts"]);

    // One step of Undo.
    await window.getByTestId("undo-line").getByTestId("undo-action").click();
    await expect(line).toContainText("Finance");
  } finally {
    await app.close();
  }
});

test("a Mind renames in its tab by double-click and F2, and Enter that confirms an input method's composition doesn't save", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await newMind(window);
    await nameMind(window, "Shortlist");
    const tab = window.getByTestId("tab-title");
    await tab.dblclick();
    const field = window.getByTestId("tab-rename");
    await expect(field).toBeFocused();
    await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    await expect(field).toBeVisible();
    await field.fill("Reading list");
    await window.keyboard.press("Enter");
    await expect(tab).toHaveText("Reading list");
  } finally {
    await app.close();
  }
});

test("a Note renamed in All keeps the focus on it, even when frames come late", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate(async (core) => {
      for (const title of ["Alpha", "Bravo", "Charlie"]) await core.createMind({ title });
    });
    await openAll(window);
    const key = await allItem(window, "Bravo").getAttribute("data-item");
    if (!key) throw new Error("Bravo isn't in All.");
    const bravo = allItemByKey(window, key);
    await bravo.getByTestId("all-open").focus();

    // Frames come only when the test lets them, as on a slow computer: the list has moved before the next one.
    type Frames = { one(): void; rest(): void };
    await window.evaluate(() => {
      const held: FrameRequestCallback[] = [];
      const real = globalThis.requestAnimationFrame;
      const run = () => {
        for (const callback of held.splice(0)) callback(performance.now());
      };
      globalThis.requestAnimationFrame = (callback) => held.push(callback);
      (globalThis as unknown as { frames: Frames }).frames = {
        one: run,
        rest() {
          while (held.length > 0) run();
          globalThis.requestAnimationFrame = real;
        },
      };
    });
    const frames = (which: keyof Frames) =>
      window.evaluate(
        (name) => (globalThis as unknown as { frames: Frames }).frames[name](),
        which,
      );

    await window.keyboard.press("F2");
    const field = bravo.getByRole("textbox");
    await expect(field).toBeFocused();
    await frames("one");
    await field.fill("Budget");
    await window.keyboard.press("Enter");
    await frames("rest");

    await expect(bravo.getByTestId("all-open")).toHaveText("Budget");
    await expect(bravo.getByTestId("all-open")).toBeFocused();
  } finally {
    await app.close();
  }
});

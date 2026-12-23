import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { allItem, allPage, fromAllItemMenu, openAll, openAllItemMenu } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  openMoreMenu,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * New Folder (⇧⌘N, Ctrl+Shift+N) makes "Untitled Folder" and shows it in All
 * with its name field open in the Folder's line: Enter keeps what is typed, Esc
 * keeps "Untitled Folder", ⌘Z takes it all back. New Folder with these makes the
 * Folder with the chosen Documents (and Minds) in it, in one step to undo;
 * a Folder something was filed in since is kept, and the line says so.
 * Each is checked in the core, through the bridge. Set INCARNAMIND_SCREENSHOTS
 * to a folder to also save screenshots there.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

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

async function screenshot(window: Page, name: string): Promise<void> {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const nameField = (window: Page) => window.getByTestId("all-folder-line").locator("input");
const undoMessage = (window: Page) => window.getByTestId("undo-line").getByTestId("undo-message");

const folderNames = async (window: Page) =>
  (await (await coreOf(window)).evaluate((core) => core.getLibrary())).groups
    .map((group) => group.name)
    .sort();

/** Each Folder's name and the Folder it is in, by name, so a Folder inside another can't pass for one beside it. */
const folderPlaces = async (window: Page): Promise<Record<string, string | null>> =>
  (await coreOf(window)).evaluate(async (core) => {
    const groups = (await core.getLibrary()).groups;
    const nameOf = (id: string | null) => groups.find((each) => each.id === id)?.name ?? null;
    return Object.fromEntries(groups.map((group) => [group.name, nameOf(group.parentId)]));
  });

/** How many Documents a Folder holds, by its name, as the core has it. */
const documentsIn = async (window: Page, name: string): Promise<number> =>
  (await coreOf(window)).evaluate(async (core, folderName) => {
    const library = await core.getLibrary();
    const folder = library.groups.find((group) => group.name === folderName);
    return library.assignments.filter((each) => each.groupId === folder?.id).length;
  }, name);

/** How many Notes a Folder holds, by its name, as the core has it. */
const mindsIn = async (window: Page, name: string): Promise<number> =>
  (await coreOf(window)).evaluate(async (core, folderName) => {
    const folder = (await core.getLibrary()).groups.find((group) => group.name === folderName);
    return (await core.listMinds()).filter((mind) => mind.folderId === folder?.id).length;
  }, name);

/** All with every item in sight: no Folder chosen in it. */
async function showEverything(window: Page): Promise<void> {
  await openAll(window);
  const line = window.getByTestId("all-folder-line");
  if (await line.isVisible()) await line.getByTestId("all-folder-clear").click();
}

/** ⌘-clicks items in All, by name, adding each to the selection. */
async function selectInAll(window: Page, ...names: string[]): Promise<void> {
  await showEverything(window);
  for (const name of names) {
    await pointAndClick(window, allItem(window, name).getByTestId("all-open"), {
      modifiers: ["ControlOrMeta"],
    });
  }
}

/** The Folder each Document is filed in, by name (null: Not in a Folder), as the core has it. */
async function filedIn(window: Page, names: string[]): Promise<(string | null)[]> {
  const ids = await Promise.all(names.map((name) => documentIdOf(window, name)));
  return (await coreOf(window)).evaluate(async (core, documentIds) => {
    const library = await core.getLibrary();
    return documentIds.map((id) => {
      const groupId = library.assignments.find((each) => each.documentId === id)?.groupId ?? null;
      return library.groups.find((group) => group.id === groupId)?.name ?? null;
    });
  }, ids);
}

async function writeTexts(...names: string[]): Promise<string[]> {
  return Promise.all(
    names.map(async (name) => {
      const path = join(sources, `${name}.txt`);
      await writeFile(path, `${name} notes.\n`);
      return path;
    }),
  );
}

/** Types a name through an input method: its candidate's Enter changes nothing, the next Enter saves. */
async function typeWithInputMethod(window: Page, field: Locator, name: string): Promise<void> {
  const session = await window.context().newCDPSession(window);
  try {
    await session.send("Input.imeSetComposition", {
      text: "dierzhang",
      selectionStart: 9,
      selectionEnd: 9,
    });
    await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    await expect(field).toBeVisible();
    await session.send("Input.insertText", { text: name });
    await expect(field).toHaveValue(name);
  } finally {
    await session.detach();
  }
  await window.keyboard.press("Enter");
}

test("⇧⌘N makes “Untitled Folder” with its name open in All: Enter keeps a typed name, Esc keeps “Untitled Folder”, ⌘Z removes it", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    const field = nameField(window);

    // Type a name and press Enter: it is the Folder's name, and the line says what was made.
    await window.keyboard.press("ControlOrMeta+Shift+n");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Untitled Folder");
    await window.keyboard.type("Finance");
    await window.keyboard.press("Enter");
    await expect(field).toHaveCount(0);
    await expect.poll(() => folderNames(window)).toContain("Finance");
    await expect.poll(() => folderNames(window)).toEqual(["Finance"]);
    await expect(undoMessage(window)).toHaveText("Made “Finance”");
    await expect(window.getByRole("dialog")).toHaveCount(0);

    // ⌘Z removes it, naming and all; ⇧⌘Z brings it back with its name.
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => folderNames(window)).not.toContain("Finance");
    await expect.poll(() => folderNames(window)).toEqual([]);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => folderNames(window)).toContain("Finance");
    await expect.poll(() => folderNames(window)).toEqual(["Finance"]);

    // Esc keeps the name it was made with, and what was typed is dropped.
    await window.keyboard.press("ControlOrMeta+Shift+n");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Untitled Folder");
    await window.keyboard.type("Not kept");
    await window.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expect.poll(() => folderNames(window)).toContain("Untitled Folder");
    await expect.poll(() => folderNames(window)).toEqual(["Finance", "Untitled Folder"]);
    await expect(undoMessage(window)).toHaveText("Made “Untitled Folder”");

    // ⌘Z removes that one, and Finance stays.
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => folderNames(window)).not.toContain("Untitled Folder");
    await expect.poll(() => folderNames(window)).toEqual(["Finance"]);
  } finally {
    await app.close();
  }
});

test("the + menu makes a Folder at the top level, and a Folder's ⋯ makes one inside it", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    const field = nameField(window);

    await pointAndClick(window, window.getByTestId("plus-menu"));
    const item = window.getByTestId("plus-new-folder");
    await expect(item).toContainText("New Folder");
    await expect(item).toContainText(/⇧⌘N|Ctrl\+Shift\+N/);
    await pointAndClick(window, item);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Untitled Folder");
    await window.keyboard.type("Reading");
    await window.keyboard.press("Enter");
    await expect.poll(() => folderNames(window)).toContain("Reading");

    // The Folder's ⋯ has "New Folder inside": one item, making a Folder inside Reading, not
    // beside it.
    await expect(window.getByTestId("all-folder-line")).toContainText("Reading");
    await window.getByTestId("all-folder-line").getByTestId("folder-menu").click();
    const entry = window.getByTestId("folder.newInside");
    await expect(entry).toContainText("New Folder inside");
    await pointAndClick(window, entry);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Untitled Folder");
    await window.keyboard.type("Studies");
    await window.keyboard.press("Enter");
    await expect
      .poll(() => folderPlaces(window))
      .toEqual({
        Reading: null,
        Studies: "Reading",
      });
  } finally {
    await app.close();
  }
});

test("a blank name changes nothing, a name another Folder has is said in a line, and a second new Folder is numbered", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    const field = nameField(window);
    await (await coreOf(window)).evaluate((core) =>
      core.createLibraryGroup({ name: "Finance", description: "" }),
    );

    await window.keyboard.press("ControlOrMeta+Shift+n");
    await expect(field).toBeFocused();
    await window.keyboard.type("   ");
    await window.keyboard.press("Enter");
    await expect(field).toHaveCount(0);
    await expect.poll(() => folderNames(window)).toContain("Untitled Folder");

    // Finance is taken beside it, whatever its case: the Folder keeps the name it has. A name is
    // taken only among a Folder's siblings (#2425), and ⇧⌘N would make this one inside the
    // Untitled Folder the keyboard is still on (#246), so the + menu makes it.
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-new-folder"));
    await expect(field).toHaveValue("Untitled Folder 2");
    await window.keyboard.type("finance");
    await window.keyboard.press("Enter");
    await expect(window.getByRole("alert")).toContainText("already exists");
    await expect.poll(() => folderNames(window)).toContain("Untitled Folder 2");
    await expect
      .poll(() => folderPlaces(window))
      .toEqual({ Finance: null, "Untitled Folder": null, "Untitled Folder 2": null });
  } finally {
    await app.close();
  }
});

test("New Folder with these puts the Documents selected in All in the new Folder, named in place; one ⌘Z puts them back and removes it", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await addDocuments(window, await writeTexts("Chen 2019", "Taha 1997", "Leeds July", "Other"));
    await selectInAll(window, "Chen 2019", "Taha 1997", "Leeds July");
    const bar = window.getByTestId("all-selection");
    await expect(bar).toContainText("3 selected");

    // A selected item's ⋯ offers it for all three.
    const menu = await openAllItemMenu(window, allItem(window, "Chen 2019"));
    await expect(menu.getByTestId("folder.newWith")).toHaveText(/New Folder with 3 Documents/);
    await pointAndClick(window, menu.getByTestId("folder.newWith"));
    const field = nameField(window);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Untitled Folder");
    // The three are in it already, as the name is typed; the selection is spent.
    await expect.poll(() => documentsIn(window, "Untitled Folder")).toBe(3);
    await expect(bar).toHaveCount(0);
    await window.keyboard.type("Chapter 2 sources");
    await window.keyboard.press("Enter");
    await expect.poll(() => documentsIn(window, "Chapter 2 sources")).toBe(3);
    expect(await filedIn(window, ["Chen 2019", "Taha 1997", "Leeds July", "Other"])).toEqual([
      "Chapter 2 sources",
      "Chapter 2 sources",
      "Chapter 2 sources",
      null,
    ]);
    await expect(undoMessage(window)).toHaveText("Made “Chapter 2 sources” with 3 Documents");

    // One ⌘Z: the three are back where they were, and the Folder is gone.
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => folderNames(window)).not.toContain("Chapter 2 sources");
    expect(await filedIn(window, ["Chen 2019", "Taha 1997", "Leeds July", "Other"])).toEqual([
      null,
      null,
      null,
      null,
    ]);
    await expect.poll(() => folderNames(window)).toEqual([]);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => documentsIn(window, "Chapter 2 sources")).toBe(3);
  } finally {
    await app.close();
  }
});

test("a Document another window filed in the new Folder since keeps it when its making is undone, and the line says so, in English and Chinese", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await addDocuments(window, await writeTexts("Chen 2019", "Taha 1997"));
    const field = nameField(window);

    // The Folder is made with the first Document in it, from its own item's ⋯.
    const newFolderWith = async (name: string) => {
      await showEverything(window);
      await fromAllItemMenu(window, allItem(window, name), "folder.newWith");
    };
    await newFolderWith("Chen 2019");
    await expect(field).toBeFocused();
    await window.keyboard.type("Chapter 2 sources");
    await window.keyboard.press("Enter");
    await expect.poll(() => documentsIn(window, "Chapter 2 sources")).toBe(1);

    // Another window files the second in it after it was made: that work is not this step's to take back.
    const taha = await documentIdOf(window, "Taha 1997");
    const fileIn = (folderName: string, id: string) =>
      coreOf(window).then((core) =>
        core.evaluate(
          async (bridge, [name, documentId]) => {
            const library = await bridge.getLibrary();
            const folder = library.groups.find((each) => each.name === name);
            if (!folder) throw new Error("The Folder isn't there.");
            await bridge.moveToFolder({ documentIds: [documentId], folderId: folder.id });
          },
          [folderName, id] as const,
        ),
      );
    await fileIn("Chapter 2 sources", taha);
    await expect.poll(() => documentsIn(window, "Chapter 2 sources")).toBe(2);

    // ⌘Z: the Folder stays with what was filed in it since, and the Document it was made with goes back.
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => documentsIn(window, "Chapter 2 sources")).toBe(1);
    expect(await filedIn(window, ["Chen 2019", "Taha 1997"])).toEqual([null, "Chapter 2 sources"]);
    await expect(window.getByTestId("undo-note")).toHaveText(
      "Kept the Folder “Chapter 2 sources”: you’ve filed things in it since.",
    );

    // In Chinese, a Folder made and named in Chinese.
    await setLanguage(window, "zh-CN");
    await newFolderWith("Chen 2019");
    await expect(field).toBeFocused();
    await typeWithInputMethod(window, field, "第二章资料");
    await expect.poll(() => documentsIn(window, "第二章资料")).toBe(1);
    await fileIn("第二章资料", taha);
    await expect.poll(() => documentsIn(window, "第二章资料")).toBe(2);
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => documentsIn(window, "第二章资料")).toBe(1);
    await expect(window.getByTestId("undo-note")).toHaveText(
      "保留了文件夹“第二章资料”：之后你在里面放了其他内容。",
    );
  } finally {
    await app.close();
  }
});

test("⌃⌘N on a selected item in All does the same for the whole selection, and does nothing off an item", async () => {
  test.skip(process.platform !== "darwin", "⌃⌘N is Finder's chord, and macOS only has it");
  const { app, window } = await launchApp(dataDir);
  try {
    // Wide enough for a Document opened from the Library to sit beside it.
    await setWindowSize(app, window, 1400, 800);
    await dismissChatSetup(window);
    await addDocuments(window, await writeTexts("Alpha", "Beta", "Gamma", "Delta"));
    // Off a row, the chord does nothing.
    await window.keyboard.press("Control+Meta+n");
    await expect.poll(() => folderNames(window)).toEqual([]);

    // All's selection: ⌘-click adds an item; the chord acts from the focused one.
    await selectInAll(window, "Alpha", "Beta");
    await allItem(window, "Beta").getByTestId("all-open").focus();
    await window.keyboard.press("Control+Meta+n");
    await expect(nameField(window)).toBeFocused();
    await window.keyboard.type("Pair");
    await window.keyboard.press("Enter");
    await expect.poll(() => documentsIn(window, "Pair")).toBe(2);
    expect(await filedIn(window, ["Alpha", "Beta", "Gamma", "Delta"])).toEqual([
      "Pair",
      "Pair",
      null,
      null,
    ]);
    await expect(undoMessage(window)).toHaveText("Made “Pair” with 2 Documents");

    // Again, for two more.
    await selectInAll(window, "Gamma", "Delta");
    await expect(window.getByTestId("all-selection")).toContainText("2 selected");
    await allItem(window, "Delta").getByTestId("all-open").focus();
    await window.keyboard.press("Control+Meta+n");
    await expect(nameField(window)).toBeFocused();
    await window.keyboard.press("Enter");
    expect(await filedIn(window, ["Alpha", "Beta", "Gamma", "Delta"])).toEqual([
      "Pair",
      "Pair",
      "Untitled Folder",
      "Untitled Folder",
    ]);
  } finally {
    await app.close();
  }
});

test("a selection of Documents in All makes one Folder with all of them by the right-click menu, one ⌘Z puts each back; with a Mind in it, the menu is Export, Move to… and Delete", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await addDocuments(window, await writeTexts("Alpha", "Beta", "Gamma"));
    await newMind(window);
    await nameMind(window, "Plan");
    const opener = (name: string) => allItem(window, name).getByTestId("all-open");
    const shownMenu = window.locator('[role="menu"][data-testid$="-actions"]:visible');
    await selectInAll(window, "Alpha", "Beta");
    await expect(window.getByTestId("all-selection")).toContainText("2 selected");

    // A selected item's menu is for the selection.
    await pointAndClick(window, opener("Beta"), { button: "right" });
    const entry = window.getByTestId("folder.newWith");
    await expect(entry).toHaveText(/New Folder with 2 Documents/);
    await pointAndClick(window, entry);
    await expect(nameField(window)).toBeFocused();
    await window.keyboard.type("Pair");
    await window.keyboard.press("Enter");
    await expect.poll(() => documentsIn(window, "Pair")).toBe(2);
    await expect.poll(() => mindsIn(window, "Pair")).toBe(0);
    expect(await filedIn(window, ["Alpha", "Beta", "Gamma"])).toEqual(["Pair", "Pair", null]);
    await expect(undoMessage(window)).toHaveText("Made “Pair” with 2 Documents");
    // The selection is spent once its items are in the Folder.
    await expect(window.getByTestId("all-selection")).toHaveCount(0);

    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => folderNames(window)).not.toContain("Pair");
    expect(await filedIn(window, ["Alpha", "Beta", "Gamma"])).toEqual([null, null, null]);
    const mindFolders = await (await coreOf(window)).evaluate(async (core) =>
      (await core.listMinds()).map((each) => each.folderId),
    );
    expect(mindFolders).toEqual([null]);

    // With a Mind in the selection too, its kinds mixed, the menu holds Export (of the Mind), Move to… and Delete only.
    await selectInAll(window, "Alpha", "Beta", "Plan");
    await expect(window.getByTestId("all-selection")).toContainText("3 selected");
    await pointAndClick(window, opener("Beta"), { button: "right" });
    await expect(shownMenu.getByRole("menuitem")).toHaveText([
      /^Export 1 note…/,
      /^Move 3 items to…/,
      /^Delete 3 items/,
    ]);
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");

    // An unselected item's menu is for that item alone.
    await pointAndClick(window, opener("Gamma"), { button: "right" });
    await expect(window.getByTestId("folder.newWith")).toHaveText(/New Folder with this Document/);
    await window.keyboard.press("Escape");
  } finally {
    await app.close();
  }
});

test("a Mind's ⋯ makes a Folder with that Mind in it, and ⌘Z puts it back", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await newMind(window);
    await nameMind(window, "Plan");
    await openAll(window);
    const actions = await openAllItemMenu(window, allItem(window, "Plan"));
    const entry = (await openMoreMenu(window, actions)).getByTestId("folder.newWith");
    await expect(entry).toHaveText(/New Folder with this note/);
    await pointAndClick(window, entry);
    const field = nameField(window);
    await expect(field).toBeFocused();
    await window.keyboard.type("Projects");
    await window.keyboard.press("Enter");
    await expect.poll(() => mindsIn(window, "Projects")).toBe(1);
    const folderOfMind = async () =>
      (await (await coreOf(window)).evaluate((core) => core.listMinds()))[0]?.folderId ?? null;
    expect(await folderOfMind()).not.toBeNull();
    await expect(undoMessage(window)).toHaveText("Made “Projects” with “Plan”");
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => folderNames(window)).not.toContain("Projects");
    expect(await folderOfMind()).toBeNull();
  } finally {
    await app.close();
  }
});

test("in Chinese: “未命名文件夹”, a name typed through an input method isn't cut off by its Enter, and the line is in Chinese", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 900, 700);
    await dismissChatSetup(window);
    await setLanguage(window, "zh-CN");
    const field = nameField(window);
    await window.keyboard.press("ControlOrMeta+Shift+n");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("未命名文件夹");
    await typeWithInputMethod(window, field, "第二章资料");
    await expect(field).toHaveCount(0);
    await expect.poll(() => folderNames(window)).toContain("第二章资料");
    await expect.poll(() => folderNames(window)).toEqual(["第二章资料"]);
    await expect(undoMessage(window)).toHaveText("已新建文件夹“第二章资料”");

    await pointAndClick(window, window.getByTestId("plus-menu"));
    await expect(window.getByTestId("plus-new-folder")).toContainText("新建文件夹");
    await window.keyboard.press("Escape");

    // With the Documents selected in the Library, in Chinese too.
    await addDocuments(window, await writeTexts("甲", "乙"));
    await selectInAll(window, "甲", "乙");
    const menu = await openAllItemMenu(window, allItem(window, "乙"));
    await expect(menu.getByTestId("folder.newWith")).toHaveText(
      /^新建文件夹并放入 2 个文档(⌃⌘N)?$/,
    );
    await pointAndClick(window, menu.getByTestId("folder.newWith"));
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("未命名文件夹");
    await window.keyboard.press("Enter");
    await expect(undoMessage(window)).toHaveText("已新建文件夹“未命名文件夹”，放入 2 个文档");
  } finally {
    await app.close();
  }
});

test("with the sidebar hidden, the name is still typed in All's Folder line", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate(async (core) => {
      await core.createLibraryGroup({ name: "Finance", description: "" });
    });
    await addDocuments(window, await writeTexts("Tide notes"));
    const field = nameField(window);

    // ⇧⌘N from anywhere in the window.
    await window.keyboard.press("ControlOrMeta+Shift+n");
    await expect(field).toBeFocused();
    await window.keyboard.type("Reading");
    await window.keyboard.press("Enter");
    await expect.poll(() => folderNames(window)).toContain("Reading");

    // With the sidebar hidden, All still shows the new Folder with its name to type.
    await window.keyboard.press("ControlOrMeta+\\");
    await expect(window.getByTestId("sidebar-announcement")).toHaveText("Sidebar hidden");
    await window.keyboard.press("ControlOrMeta+Shift+n");
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport();
    await window.keyboard.type("Notes");
    await window.keyboard.press("Enter");
    await expect.poll(() => folderNames(window)).toEqual(["Finance", "Notes", "Reading"]);
  } finally {
    await app.close();
  }
});

test("the File menu has New Folder on ⇧⌘N, no other menu item has those keys, and choosing it makes a Folder", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    const items = await app.evaluate(({ Menu }) => {
      const found: { path: string; accelerator: string }[] = [];
      const walk = (menu: Electron.Menu, path: string) => {
        for (const item of menu.items) {
          const here = `${path} > ${item.label}`;
          if (item.accelerator) found.push({ path: here, accelerator: String(item.accelerator) });
          if (item.submenu) walk(item.submenu, here);
        }
      };
      const menu = Menu.getApplicationMenu();
      if (menu) walk(menu, "");
      return found;
    });
    const keysOf = (accelerator: string) =>
      accelerator
        .toLowerCase()
        .split("+")
        .map((part) => (part === "commandorcontrol" ? "cmdorctrl" : part))
        .sort()
        .join("+");
    const holders = items.filter((item) => keysOf(item.accelerator) === "cmdorctrl+n+shift");
    expect(holders.map((item) => item.path)).toEqual([" > File > New Folder"]);

    await app.evaluate(({ Menu }) => {
      const file = Menu.getApplicationMenu()?.items.find((item) => item.label === "File");
      file?.submenu?.items.find((item) => item.label === "New Folder")?.click();
    });
    await expect(nameField(window)).toBeFocused();
    await window.keyboard.press("Escape");
    await expect.poll(() => folderNames(window)).toEqual(["Untitled Folder"]);
  } finally {
    await app.close();
  }
});

for (const { width, language } of [
  { width: 900, language: "en" },
  { width: 1600, language: "en" },
  { width: 900, language: "zh-CN" },
  { width: 1600, language: "zh-CN" },
] as const) {
  test(`the name field and the selection menu hold at ${width}px, in ${language === "en" ? "English" : "Chinese"}`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, width, 760);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await addDocuments(window, await writeTexts("Alpha", "Beta"));
      const page = allPage(window);
      const field = nameField(window);
      const inside = async (inner: Locator, outer: Locator) => {
        const [innerBox, outerBox] = await Promise.all([inner.boundingBox(), outer.boundingBox()]);
        if (!innerBox || !outerBox) throw new Error("Something isn't laid out.");
        expect(innerBox.x).toBeGreaterThanOrEqual(outerBox.x);
        expect(innerBox.x + innerBox.width).toBeLessThanOrEqual(outerBox.x + outerBox.width);
      };

      await window.keyboard.press("ControlOrMeta+Shift+n");
      await expect(field).toBeFocused();
      await inside(field, page);
      await screenshot(window, `new-folder-field-${language}-${width}`);
      await window.keyboard.press("Escape");
      await window.keyboard.press("ControlOrMeta+z");
      await expect(field).toHaveCount(0);
      await expect.poll(() => folderNames(window)).toEqual([]);

      await selectInAll(window, "Alpha", "Beta");
      const menu = await openAllItemMenu(window, allItem(window, "Beta"));
      const entry = menu.getByTestId("folder.newWith");
      await expect(entry).toHaveText(
        language === "en"
          ? /^New Folder with 2 Documents(⌃⌘N)?$/
          : /^新建文件夹并放入 2 个文档(⌃⌘N)?$/,
      );
      const box = await entry.boundingBox();
      expect(box?.height).toBeLessThan(40);
      await motionSettled(window);
      await screenshot(window, `new-folder-selection-menu-${language}-${width}`);
      await pointAndClick(window, entry);
      await expect(field).toBeFocused();
      await inside(field, page);
      await screenshot(window, `new-folder-with-these-${language}-${width}`);
      await window.keyboard.press("Escape");
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => folderNames(window)).toEqual([]);
    } finally {
      await app.close();
    }
  });
}

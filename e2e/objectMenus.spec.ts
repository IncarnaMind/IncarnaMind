import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { contractFile } from "../tests/helpers/wordLookFiles";
import { allItems, allPage, openAll, openFolderInAll, openFromAll, showAllAs } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  importWordFile,
  launchApp,
  linkedFolderRow,
  linkFolderFromSidebar,
  menuCommands,
  mindWrittenBefore,
  motionSettled,
  nameMind,
  newMind,
  openLinkedFolder,
  openLinkedFolderMenu,
  openMoreMenu,
  openPageMenu,
  pageMenuButton,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showSourceLocations,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * Every object has one menu, in one order (#223): a right-click opens the
 * menu its ⋯ button opens, each item shows its shortcut, and the keyboard
 * drives it. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots
 * of the menus there.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

let dataDir: string;
let sources: string;
let bin: string;
let home: string;
let scenario: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  home = await createDataFolder();
  scenario = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(bin);
  await removeDataFolder(home);
  await removeDataFolder(scenario);
});

async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/** Moves the mouse onto an element in small steps, as a person does, and returns where it is. */
async function slideTo(window: Page, target: Locator): Promise<{ x: number; y: number }> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("The element isn't visible.");
  const point = { x: box.x + Math.min(48, box.width / 2), y: box.y + box.height / 2 };
  await window.mouse.move(point.x, point.y, { steps: 8 });
  return point;
}

async function rightClick(window: Page, target: Locator): Promise<{ x: number; y: number }> {
  const point = await slideTo(window, target);
  await window.mouse.click(point.x, point.y, { button: "right" });
  return point;
}

/**
 * Whether the item shows the focus ring DESIGN.md gives every control: a solid accent outline, 2px,
 * drawn inside the item so the menu's scrolling can't clip it.
 */
const ringShows = (item: Locator) =>
  item.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--color-accent)";
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(element);
    return (
      style.outlineStyle === "solid" &&
      Number.parseFloat(style.outlineWidth) >= 2 &&
      style.outlineColor === accent &&
      Number.parseFloat(style.outlineOffset) < 0
    );
  });

/**
 * Every row of the menu is in view, or the menu scrolls and shows it does (#1501): a row outside the
 * menu's frame is a row reached only by scrolling, which nothing must leave unsaid.
 */
async function expectReachable(menu: Locator): Promise<void> {
  await expect(menu.getByRole("menuitem").first()).toBeVisible();
  const reach = await menu.evaluate((element) => {
    const frame = element.getBoundingClientRect();
    const out = [...element.querySelectorAll('[role^="menuitem"]')].filter((row) => {
      const box = row.getBoundingClientRect();
      return box.top < frame.top - 1 || box.bottom > frame.bottom + 1;
    });
    return {
      inWindow: frame.top >= 0 && frame.bottom <= window.innerHeight,
      out: out.map((row) => row.getAttribute("data-testid")),
      scrolls: element.scrollHeight > element.clientHeight + 1,
      says: getComputedStyle(element).backgroundImage.includes("gradient"),
    };
  });
  expect(reach.inWindow).toBe(true);
  if (reach.out.length > 0) {
    expect(reach.scrolls && reach.says, `${reach.out.join(", ")} out of view and no cue`).toBe(
      true,
    );
  }
}

/** The rows of a menu whose words run out of them, over the row above or below. */
function wordsPastTheirRow(menu: Locator): Promise<string[]> {
  return menu.locator('[role^="menuitem"]').evaluateAll((rows) =>
    rows.flatMap((row) => {
      const words = document.createRange();
      words.selectNodeContents(row);
      const said = words.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return said.top < box.top - 1 || said.bottom > box.bottom + 1 ? [row.textContent ?? ""] : [];
    }),
  );
}

/**
 * Right-clicks an object, reads its menu, closes it, then opens the ⋯ button of the
 * same object and reads that: they are one menu. Returns the commands.
 */
async function sameFromBothWays(
  window: Page,
  row: Locator,
  hit: Locator,
  button: Locator,
  menu: Locator,
): Promise<string[]> {
  await rightClick(window, hit);
  const byRightClick = await menuCommands(menu);
  await expectReachable(menu);
  expect(await wordsPastTheirRow(menu)).toEqual([]);
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await slideTo(window, hit);
  await row.hover();
  await button.click();
  const byButton = await menuCommands(menu);
  expect(byButton).toEqual(byRightClick);
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  return byRightClick;
}

/** The newest Note in All, its opener and its ⋯. */
async function noteInAll(window: Page) {
  await openAll(window);
  const item = allPage(window).locator('[data-item^="mind:"]').first();
  return {
    item,
    hit: item.getByTestId("all-open"),
    button: item.getByTestId("mind-menu"),
    menu: item.getByTestId("mind-actions"),
  };
}

/** The first Document in All, its opener and its ⋯. */
async function documentInAll(window: Page) {
  await openAll(window);
  const item = allPage(window).locator('[data-item^="document:"]').first();
  return {
    item,
    hit: item.getByTestId("all-open"),
    button: item.getByTestId("document-file-menu"),
    menu: item.getByTestId("document-file-actions"),
  };
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a Mind's menu shows every row in a window 800 px tall, Delete last after its rule (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1280, 800);
    await newMind(window);
    const { hit, menu } = await noteInAll(window);
    await rightClick(window, hit);
    const commands = await menuCommands(menu);
    expect(commands.slice(-2)).toEqual(["—", "mind.delete"]);
    await expect(menu.getByTestId("mind.delete")).toBeInViewport({ ratio: 1 });
    const scrolls = await menu.evaluate(
      (element) => element.scrollHeight > element.clientHeight + 1,
    );
    expect(scrolls).toBe(false);
    await expectReachable(menu);
    await screenshot(window, `menu-mind-800-${language}`);
    await app.close();
  });
}

test("a menu the window can't hold scrolls and says so: its cut edge shows, the wheel and End reach the rest", async () => {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1280, 800);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  const { hit: documentHit, menu } = await documentInAll(window);
  await rightClick(window, documentHit);
  await menuCommands(menu);
  await expectReachable(menu);
  // The window's shortest height holds every menu, so a short frame stands in for a taller menu.
  await menu.evaluate((element) => {
    element.style.maxHeight = "240px";
  });
  await expectReachable(menu);
  expect(await menu.evaluate((element) => element.scrollHeight > element.clientHeight + 1)).toBe(
    true,
  );
  await screenshot(window, "menu-scrolls-top");
  const scrolled = () => menu.evaluate((element) => element.scrollTop);
  expect(await scrolled()).toBe(0);
  const box = await menu.boundingBox();
  if (!box) throw new Error("The menu isn't laid out.");
  await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await window.mouse.wheel(0, 120);
  await expect.poll(scrolled).toBeGreaterThan(0);
  await expect(menu.getByTestId("document.open")).toBeFocused();
  await window.keyboard.press("End");
  await expect(menu.getByTestId("document.delete")).toBeFocused();
  await expect(menu.getByTestId("document.delete")).toBeInViewport();
  await screenshot(window, "menu-scrolls-end");
  await app.close();
});

test("a right-click opens the menu the ⋯ button opens, for a Mind, a Document, a Folder, a Linked folder, a tab, an Answer and a Citation", async () => {
  const library = join(sources, "Library");
  await mkdir(library, { recursive: true });
  await writeFile(join(library, "Reading notes.md"), "# Notes\n\nAttention lets a model focus.\n");
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const claudeBin = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await setWindowSize(app, window, 1600, 800);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await (await coreOf(window)).evaluate(async (core) => {
    await core.createLibraryGroup({ name: "Finance", description: "" });
  });

  // A Mind written before Questions went to the assistant (#201), with a Question and its Answer;
  // and a Mind holding a Citation of a page written by the User's own AI stand-in.
  await mindWrittenBefore(window, "Tide questions", [
    { question: "When do spring tides happen?", answer: "At new moon and at full moon." },
  ]);
  const tidesDocId = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listDocuments()).find((each) => each.name === "Tides")?.id;
  });
  expect(tidesDocId).toBeTruthy();
  await writeOwnAiScenario(scenario, {
    mode: "cite-script",
    target: "note",
    entries: [
      {
        docId: tidesDocId,
        quoteMatch: "Spring tides happen at new moon and at full moon.",
        citeQuote: "Spring tides happen at new moon and at full moon.",
        text: "Spring tides happen at new moon and at full moon {{H}}.",
      },
    ],
  });
  await newMind(window);
  await nameMind(window, "Cited notes");
  const editor = window.getByTestId("mind-editor");
  await askNoteOwnAi(window, "When do spring tides happen?");
  await expect(editor.getByTestId("citation")).toHaveCount(1);
  await newMind(window);

  // A Mind: Open, Open in new tab; Duplicate, Check, Tie out figures, Export… (one item, which
  // opens the Export button's menu), History and More ›; Move to… and Rename in one group; then
  // Delete after a rule.
  const mind = await noteInAll(window);
  const mindMenu = await sameFromBothWays(window, mind.item, mind.hit, mind.button, mind.menu);
  expect(mindMenu).toEqual([
    "mind.open",
    "mind.openTab",
    "—",
    "mind.duplicate",
    "mind.check",
    "mind.tieOut",
    "mind.exportMenu",
    "mind-more",
    "—",
    "mind.moveTo",
    "mind.rename",
    "—",
    "mind.delete",
  ]);
  await rightClick(window, mind.hit);
  const mindActions = mind.menu;
  await menuCommands(mindActions);
  await screenshot(window, "menu-mind");
  // More ›: the rest, in its own order. Tidy Chinese text is there only for Chinese text, and
  // outline is offered while the Note's editor is in front (not while All is).
  expect(await menuCommands(await openMoreMenu(window, mindActions))).toEqual([
    "mind.checkContradictions",
    "mind.useAsSource",
    "folder.newWith",
  ]);
  await screenshot(window, "menu-mind-more");
  await window.keyboard.press("Escape");
  await window.keyboard.press("Escape");

  // A Document in All: Open first, its own actions, its file's, Delete last.
  const document = await documentInAll(window);
  const documentMenu = await sameFromBothWays(
    window,
    document.item,
    document.hit,
    document.button,
    document.menu,
  );
  expect(documentMenu).toEqual([
    "document.open",
    "document.openTab",
    "document.peek",
    "—",
    "document.ask",
    "document.startMind",
    "document.showAnnotations",
    "document.dontCite",
    "—",
    "document.moveTo",
    "folder.newWith",
    "—",
    "document.rename",
    "document.citeAs",
    "—",
    "document.exportAnnotations",
    "document.openExternally",
    "document.showInFolder",
    "file.copyPath",
    "file.info",
    "—",
    "document.delete",
  ]);
  await rightClick(window, document.hit);
  await menuCommands(document.menu);
  await screenshot(window, "menu-document");
  await window.keyboard.press("Escape");

  // A Folder, on its line while All shows it.
  const folder = await openFolderInAll(window, "Finance");
  const folderMenu = await sameFromBothWays(
    window,
    folder,
    folder.getByTestId("all-folder-name"),
    folder.getByTestId("folder-menu"),
    folder.getByTestId("folder-actions"),
  );
  expect(folderMenu).toEqual([
    "folder.open",
    "—",
    "folder.newMind",
    "folder.addDocuments",
    "folder.newInside",
    "folder.editDescription",
    "folder.keepInside",
    "—",
    "folder.moveTo",
    "—",
    "folder.rename",
    "—",
    "file.info",
    "—",
    "folder.delete",
  ]);

  // A Linked folder, its Folder in Folders (#3613): a Folder's menu with its folder's actions, and
  // Unlink… in Delete's place.
  await linkFolderFromSidebar(app, window, library);
  await showSourceLocations(window);
  await openLinkedFolder(window, "Library");
  const linked = linkedFolderRow(window, "Library");
  const linkedMenu = await sameFromBothWays(
    window,
    linked,
    linked.getByTestId("all-folder-name"),
    linked.getByTestId("folder-menu"),
    linked.getByTestId("folder-actions"),
  );
  expect(linkedMenu).toEqual([
    "folder.open",
    "—",
    "folder.newMind",
    "folder.addDocuments",
    "folder.newInside",
    "folder.ask",
    "folder.editDescription",
    "folder.keepInside",
    "linkedFolder.fileAsFolder",
    "linkedFolder.pause",
    "—",
    "folder.moveTo",
    "—",
    "folder.rename",
    "—",
    "linkedFolder.reveal",
    "file.copyPath",
    "file.info",
    "linkedFolder.locate",
    "—",
    "linkedFolder.unlink",
  ]);

  // Filed as no Folder, All's filter still offers it, and its line has its folder's menu.
  await (await openLinkedFolderMenu(linked)).getByTestId("linkedFolder.fileAsFolder").click();
  await expect(linked).toHaveCount(0);
  await openFolderInAll(window, "Library");
  const own = window.getByTestId("all-linked-line");
  await expect(own).toHaveCount(1);
  await expect(allItems(window)).toHaveCount(1);
  const ownMenu = await sameFromBothWays(
    window,
    own,
    own.getByTestId("all-folder-name"),
    own.getByTestId("linked-folder-menu"),
    own.getByTestId("linked-folder-actions"),
  );
  expect(ownMenu).toEqual([
    "linkedFolder.fileAsFolder",
    "linkedFolder.pause",
    "—",
    "linkedFolder.reveal",
    "file.copyPath",
    "file.info",
    "linkedFolder.locate",
    "—",
    "linkedFolder.unlink",
  ]);

  // A tab: its own actions, then Close and Close other tabs last. The keyboard opens the same menu
  // as the right-click, its ⋯ being out of sight in the tab.
  const tab = window.getByTestId("mind-tab").last();
  await tab.click();
  await rightClick(window, tab);
  const tabMenu = tab.locator("..").getByTestId("tab-actions");
  const byRightClick = await menuCommands(tabMenu);
  // Its Mind's items first, then the tab's own, and Delete last.
  const tabOwn = byRightClick.indexOf("tab.split");
  expect(byRightClick.slice(0, tabOwn)).toEqual([
    "mind.duplicate",
    "mind.check",
    "mind.tieOut",
    "mind.exportMenu",
    "tab-more",
    "—",
  ]);
  expect(byRightClick.slice(-2)).toEqual(["—", "mind.delete"]);
  expect(byRightClick.indexOf("tab.rename")).toBeLessThan(byRightClick.indexOf("tab.close"));
  expect(byRightClick.indexOf("tab.close")).toBeLessThan(byRightClick.indexOf("tab.closeOthers"));
  // Close and its kin come before Delete, after a rule.
  expect(byRightClick[byRightClick.indexOf("tab.close") - 1]).toBe("—");
  await window.keyboard.press("Escape");
  await expect(tabMenu).toBeHidden();
  await tab.focus();
  await window.keyboard.press("Shift+F10");
  expect(await menuCommands(tabMenu)).toEqual(byRightClick);
  await window.keyboard.press("Escape");
  await expect(tab).toBeFocused();

  // An Answer, in its Mind: Copy; then Delete.
  await openFromAll(window, "Tide questions", false);
  const written = window.getByTestId("mind-editor").getByTestId("answer");
  await expect(written).toBeVisible();
  const answerMenu = written.getByTestId("answer-actions");
  await rightClick(window, written.locator(".answer-content p").first());
  const answerByRightClick = await menuCommands(answerMenu);
  expect(answerByRightClick).toEqual(["answer.copy", "—", "block.delete"]);
  await window.keyboard.press("Escape");
  await slideTo(window, written);
  await written.getByTestId("answer-menu").click();
  expect(await menuCommands(answerMenu)).toEqual(answerByRightClick);
  await window.keyboard.press("Escape");

  // A Citation's right-click menu has all actions; its card leaves out the visible ones.
  await openFromAll(window, "Cited notes", false);
  const citation = window.getByTestId("mind-editor").getByTestId("citation");
  const citationMenu = citation.getByTestId("citation-actions");
  await rightClick(window, citation.getByTestId("citation-chip"));
  expect(await menuCommands(citationMenu)).toEqual([
    "citation.open",
    "—",
    "citation.signOff",
    "—",
    "citation.remove",
  ]);
  await screenshot(window, "menu-citation");
  await pointAndClick(window, citationMenu.getByTestId("citation.open"));
  await expect(window.getByTestId("viewer")).toBeVisible();
  await citation.getByTestId("citation-chip").hover();
  const card = window.getByTestId("citation-card");
  await expect(card).toBeVisible();
  await card.getByTestId("citation-menu").click();
  expect(await menuCommands(card.getByTestId("citation-actions"))).toEqual(["citation.remove"]);
  await window.keyboard.press("Escape");

  await app.close();
});

test("the context-menu key and Shift+F10 open the focused row's menu; arrows move, Enter runs, Esc closes and returns the focus to the row", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await newMind(window);
  const { hit: row, menu } = await noteInAll(window);

  for (const key of ["ContextMenu", "Shift+F10"]) {
    await row.focus();
    await window.keyboard.press(key);
    await expect(menu).toBeVisible();
    // The first item has the focus; the arrows move through the items and wrap round. The focused
    // one shows the blue ring, not only a faint fill (#157).
    await expect(menu.getByTestId("mind.open")).toBeFocused();
    await expect.poll(() => ringShows(menu.getByTestId("mind.open"))).toBe(true);
    await window.keyboard.press("ArrowDown");
    await expect(menu.getByTestId("mind.openTab")).toBeFocused();
    await expect.poll(() => ringShows(menu.getByTestId("mind.openTab"))).toBe(true);
    await expect.poll(() => ringShows(menu.getByTestId("mind.open"))).toBe(false);
    await window.keyboard.press("ArrowUp");
    await window.keyboard.press("ArrowUp");
    await expect(menu.getByTestId("mind.delete")).toBeFocused();
    // Esc closes it and the focus is back on the row, not lost.
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(row).toBeFocused();
  }

  // Enter runs the focused item: Export… opens the Export button's menu for this Mind, whose
  // Export options… opens the sheet.
  await row.focus();
  await window.keyboard.press("Shift+F10");
  const target = menu.getByTestId("mind.exportMenu");
  for (let step = 0; step < 20; step++) {
    if (await target.evaluate((item) => item === document.activeElement)) break;
    await window.keyboard.press("ArrowDown");
  }
  await expect(target).toBeFocused();
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("export-menu")).toBeVisible();
  await expect(menu).toBeHidden();
  await window.getByTestId("export-options").click();
  await expect(window.getByTestId("export-dialog")).toBeVisible();
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("export-dialog")).toBeHidden();
  await app.close();
});

test("each item shows its shortcut as the system writes it, and the labels are in Chinese too", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 900, 700);
  await newMind(window);
  const { hit, menu } = await noteInAll(window);

  await rightClick(window, hit);
  await expect(menu.getByTestId("mind.moveTo")).toHaveText(/^Move to…(⇧⌘M|Ctrl\+Shift\+M)$/);
  await expect(menu.getByTestId("mind.rename")).toHaveText(/^RenameF2$/);
  await screenshot(window, "menu-mind-narrow");
  await window.keyboard.press("Escape");

  await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
      user: { language: "zh-CN" },
    }),
  );
  await rightClick(window, hit);
  await expect(menu.getByRole("menuitem")).toHaveText([
    "打开",
    "在新标签页中打开",
    "创建副本",
    "核对",
    "核对数字",
    "导出…",
    "更多",
    /^移动到…(⇧⌘M|Ctrl\+Shift\+M)$/,
    /^重命名F2$/,
    "删除",
  ]);
  await screenshot(window, "menu-mind-zh-narrow");
  // The menu stays inside the window and its items on one line each, at this width.
  const box = await menu.boundingBox();
  if (!box) throw new Error("The menu isn't laid out.");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(900);
  for (const item of await menu.getByRole("menuitem").all()) {
    expect((await item.boundingBox())?.height).toBeLessThanOrEqual(32);
  }
  // More ›, in Chinese: the rest, inside the window, each item on one line.
  const more = await openMoreMenu(window, menu);
  await expect(more.getByRole("menuitem")).toHaveText([
    "核对矛盾",
    "作为来源使用",
    /^新建文件夹并放入此笔记(⌃⌘N)?$/,
  ]);
  await screenshot(window, "menu-mind-zh-more-narrow");
  const moreBox = await more.boundingBox();
  if (!moreBox) throw new Error("More isn't laid out.");
  expect(moreBox.x).toBeGreaterThanOrEqual(0);
  expect(moreBox.x + moreBox.width).toBeLessThanOrEqual(900);
  for (const item of await more.getByRole("menuitem").all()) {
    expect((await item.boundingBox())?.height).toBeLessThanOrEqual(32);
  }
  await app.close();
});

test("a right-click opens the menu at the pointer, the ⋯ at its button, and the keyboard at the row", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1600, 900);
  await newMind(window);
  const { item: mind, hit, button, menu } = await noteInAll(window);
  const nearBy = async (point: { x: number; y: number }) => {
    await motionSettled(window);
    const box = await menu.boundingBox();
    if (!box) throw new Error("The menu isn't laid out.");
    expect(Math.abs(point.x - box.x)).toBeLessThan(4);
    expect(Math.abs(point.y - box.y)).toBeLessThan(4);
  };

  const point = await rightClick(window, hit);
  await expect(menu).toBeVisible();
  await nearBy(point);
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // The ⋯ opens it under the button, not at the last pointer.
  await mind.hover();
  await button.click();
  await motionSettled(window);
  const buttonBox = await button.boundingBox();
  const menuBox = await menu.boundingBox();
  if (!buttonBox || !menuBox) throw new Error("Not laid out.");
  expect(menuBox.y).toBeGreaterThanOrEqual(buttonBox.y + buttonBox.height - 2);
  await window.keyboard.press("Escape");

  // The keyboard opens it at the focused item.
  await hit.focus();
  await window.keyboard.press("Shift+F10");
  await motionSettled(window);
  const rowBox = await mind.boundingBox();
  const keyedBox = await menu.boundingBox();
  if (!rowBox || !keyedBox) throw new Error("Not laid out.");
  expect(keyedBox.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 2);
  expect(keyedBox.y).toBeLessThan(rowBox.y + rowBox.height + 16);
  await app.close();
});

/** Reads a box that must be there. */
async function boxOf(
  target: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await target.boundingBox();
  if (!box) throw new Error("The element isn't laid out.");
  return box;
}

test("the context-menu key opens a row's menu in All and a tab's menu beside it, with the first item focused, and Esc returns to it", async () => {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1600, 900);
  await newMind(window);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  const height = await window.evaluate(() => globalThis.innerHeight);

  const tab = window.getByTestId("mind-tab").first();
  const tabMenu = window.getByTestId("tab-actions");
  await tab.focus();
  await window.keyboard.press("Shift+F10");
  await expect(tabMenu).toBeVisible();
  await expect(tabMenu.getByRole("menuitem").first()).toBeFocused();
  await motionSettled(window);
  const tabBox = await boxOf(tab);
  const underTab = await boxOf(tabMenu);
  expect(underTab.y).toBeGreaterThanOrEqual(tabBox.y + tabBox.height - 2);
  expect(underTab.y).toBeLessThan(tabBox.y + tabBox.height + 16);
  expect(Math.abs(underTab.x - (tabBox.x + 24))).toBeLessThan(8);
  await window.keyboard.press("Escape");
  await expect(tab).toBeFocused();

  await openAll(window);
  await showAllAs(window, "list");
  const row = allPage(window).locator('[data-item^="document:"]').first();
  const main = row.getByTestId("all-open");
  const menu = window.getByTestId("document-file-actions").filter({ visible: true });
  await main.focus();
  await window.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await motionSettled(window);
  const rowBox = await boxOf(row);
  const beside = await boxOf(menu);
  expect(Math.abs(beside.x - (rowBox.x + 24))).toBeLessThan(8);
  expect(beside.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 2);
  expect(beside.y + beside.height).toBeLessThanOrEqual(height);
  await window.keyboard.press("Escape");
  await expect(main).toBeFocused();
  await app.close();
});

/**
 * Opens the menu of `row` with the context-menu key and checks it stays beside the row, inside the
 * window and under `floor`, with every item reachable: the last one, by keyboard, ends up inside the menu.
 */
async function expectBesideRow(
  window: Page,
  row: Locator,
  main: Locator,
  menu: Locator,
  floor: number,
) {
  await main.scrollIntoViewIfNeeded();
  await main.focus();
  await window.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await motionSettled(window);
  const height = await window.evaluate(() => globalThis.innerHeight);
  const rowBox = await boxOf(row);
  const box = await boxOf(menu);
  expect(box.y).toBeGreaterThanOrEqual(floor);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
  const above = box.y + box.height <= rowBox.y + 2;
  const below = box.y >= rowBox.y + rowBox.height - 2;
  expect(above || below).toBe(true);
  await window.keyboard.press("End");
  const last = menu.locator('[role^="menuitem"]').last();
  await expect(last).toBeFocused();
  const lastBox = await boxOf(last);
  const scrolled = await boxOf(menu);
  expect(lastBox.y).toBeGreaterThanOrEqual(scrolled.y - 1);
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(scrolled.y + scrolled.height + 1);
  await window.keyboard.press("Escape");
  await expect(main).toBeFocused();
}

test("at the default window height and the smallest, the context-menu key opens a row's menu in All beside the row, scrolling when the room is short", async () => {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  const sizes = [
    [1600, 660],
    [900, 560],
  ] as const;
  await openAll(window);
  await showAllAs(window, "list");
  const row = allPage(window).locator('[data-item^="document:"]').first();
  const main = row.getByTestId("all-open");
  const menu = window.getByTestId("document-file-actions").filter({ visible: true });
  for (const [width, height] of sizes) {
    await setWindowSize(app, window, width, height);
    await expectBesideRow(window, row, main, menu, 8);
  }
  // The row low in the window: the menu goes above it.
  await (await coreOf(window)).evaluate(async (core) => {
    for (let index = 1; index <= 14; index++) await core.createMind({ title: `Notes ${index}` });
  });
  await expect(allPage(window).locator('[data-item^="mind:"]')).toHaveCount(14);
  for (const [width, height] of sizes) {
    await setWindowSize(app, window, width, height);
    await expectBesideRow(window, row, main, menu, 8);
  }
  await app.close();
});

test("a Folder's Edit description starts the flow the app already has", async () => {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await (await coreOf(window)).evaluate(async (core) => {
    await core.createLibraryGroup({ name: "Finance", description: "Invoices" });
  });

  const folder = await openFolderInAll(window, "Finance");
  await rightClick(window, folder.getByTestId("all-folder-name"));
  await window.getByTestId("folder-actions").getByTestId("folder.editDescription").click();
  const form = allPage(window).locator("form");
  await expect(form.locator("input").first()).toHaveValue("Finance");
  await expect(form.locator("textarea")).toHaveValue("Invoices");
  await app.close();
});

test("a menu opens at once while another is closing, and a right-click on another row replaces the open menu", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1600, 900);
  await newMind(window);
  await newMind(window);
  await openAll(window);
  const notes = allPage(window).locator('[data-item^="mind:"]');
  const [first, second] = [notes.nth(0), notes.nth(1)];
  const firstMenu = first.getByTestId("mind-actions");
  const secondMenu = second.getByTestId("mind-actions");

  // Esc, then at once a right-click on another row: the new menu opens, the old one is gone.
  await rightClick(window, first.getByTestId("all-open"));
  await expect(firstMenu).toBeVisible();
  await window.keyboard.press("Escape");
  await rightClick(window, second.getByTestId("all-open"));
  await expect(secondMenu).toBeVisible();
  await expect(firstMenu).toBeHidden();

  // With no Esc, a right-click on the row above dismisses it and opens that row's menu at once.
  await rightClick(window, first.getByTestId("all-open"));
  await expect(firstMenu).toBeVisible();
  await expect(secondMenu).toBeHidden();

  // Esc, then at once the ⋯ of the other row: one click opens it, though the first is still leaving.
  await window.keyboard.press("Escape");
  await second.hover();
  await second.getByTestId("mind-menu").click();
  await expect(secondMenu).toBeVisible();
  await expect(firstMenu).toBeHidden();

  // Esc, then at once Shift+F10 on the other row.
  await window.keyboard.press("Escape");
  await first.getByTestId("all-open").focus();
  await window.keyboard.press("Shift+F10");
  await expect(firstMenu).toBeVisible();
  await expect(secondMenu).toBeHidden();
  await app.close();
});

for (const language of ["en", "zh-CN"] as const) {
  test(`All's, the tab's and the page's Mind menus have one Export… and no format rows, fit at 900px tall without scrolling and end with Delete; Export… opens the Export button's menu (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    await nameMind(window, "Harbour survey");
    await window.getByTestId("mind-editor").click();
    await window.keyboard.type("Spring tides come twice a month.");
    const tab = window.getByTestId("mind-tab").filter({ hasText: "Harbour survey" }).first();
    const exportLabel = language === "en" ? "Export…" : "导出…";

    const surfaces: readonly [string, () => Promise<Locator>][] = [
      [
        "all",
        async () => {
          const { hit, menu } = await noteInAll(window);
          await rightClick(window, hit);
          return menu;
        },
      ],
      [
        "tab",
        async () => {
          await rightClick(window, tab);
          return tab.locator("..").getByTestId("tab-actions");
        },
      ],
      [
        "page",
        async () => {
          await tab.click();
          return openPageMenu(window);
        },
      ],
    ];
    for (const [name, open] of surfaces) {
      const menu = await open();
      const items = menu.getByRole("menuitem");
      await expect(items.first()).toBeVisible();
      const ids = await items.evaluateAll((all) =>
        all.map((each) => each.getAttribute("data-testid")),
      );
      expect(
        ids.filter((id) => id === "mind.exportMenu"),
        name,
      ).toHaveLength(1);
      expect(
        ids.filter(
          (id) =>
            id?.startsWith("mind.exportAs") || id === "mind.export" || id === "mind.exportOptions",
        ),
        name,
      ).toEqual([]);
      await expect(menu.getByTestId("mind.exportMenu"), name).toContainText(exportLabel);
      // Delete is the last item (the page's counts and switch follow it, outside the list).
      expect(ids.at(-1), name).toBe("mind.delete");
      if (name === "page") {
        // The Mind is open on this page: nothing to open it with.
        expect(ids, name).not.toContain("mind.open");
        expect(ids, name).not.toContain("mind.openTab");
      }
      // One name per way of opening: the Mind's menu says Open and Open in new tab, with no keys,
      // the tab's has one Split to the right with its keys, and none says "Open to the side".
      const texts = await items.allTextContents();
      expect(texts.join("\n"), name).not.toMatch(/Open to the side|在旁边打开|在侧边打开/);
      if (name === "all") {
        expect(texts.slice(0, 2), name).toEqual(
          language === "en" ? ["Open", "Open in new tab"] : ["打开", "在新标签页中打开"],
        );
      }
      if (name === "tab") {
        expect(
          ids.filter((id) => id === "tab.split"),
          name,
        ).toHaveLength(1);
        await expect(menu.getByTestId("tab.split"), name).toHaveText(
          language === "en"
            ? /^Split to the right(⌥⌘\\|Ctrl\+Alt\+\\)$/
            : /^向右拆分(⌥⌘\\|Ctrl\+Alt\+\\)$/,
        );
      }
      // Duplicate, Use as a source and Tidy Chinese text join this menu with the Note basics (#1935).
      expect(ids.length, name).toBeLessThanOrEqual(20);
      // It fits: no scrollbar, and inside the window.
      const fits = await menu.evaluate((element) => ({
        scrolls: element.scrollHeight > element.clientHeight + 1,
        bottom: element.getBoundingClientRect().bottom,
      }));
      expect(fits.scrolls, name).toBe(false);
      expect(fits.bottom, name).toBeLessThanOrEqual(900);
      await screenshot(window, `menu-mind-${name}-${language}`);
      await window.keyboard.press("Escape");
      await expect(menu, name).toBeHidden();
    }

    // Export… opens the Export button's own short menu, from each.
    for (const [name, open] of surfaces) {
      const menu = await open();
      await menu.getByTestId("mind.exportMenu").click();
      const exportMenu = window.getByTestId("export-menu");
      await expect(exportMenu, name).toBeVisible();
      await expect(menu, name).toBeHidden();
      // Word, the line that starts Check under it, its clean copy, PDF, More formats, Citation style, Export options.
      await expect(exportMenu.getByRole("menuitem"), name).toHaveCount(7);
      await window.keyboard.press("Escape");
      await expect(exportMenu, name).toBeHidden();
    }
    await app.close();
  });
}

test("the page menu keeps the place it opened in when its counts come in", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await importWordFile(app, window, sources, "Supply agreement.docx", contractFile());
  const editor = window.getByTestId("mind-editor");
  await expect(editor.locator("[data-word-look]").first()).toBeVisible({ timeout: 120_000 });
  await expect(window.getByTestId("mind-word-progress")).toHaveCount(0);

  // The height the menu takes once its counts are in.
  const first = await openPageMenu(window);
  await expect(first.getByTestId("page-counts")).toBeVisible();
  const height = await first.evaluate((element) => element.scrollHeight);
  await window.keyboard.press("Escape");
  await expect(first).toBeHidden();

  const button = await pageMenuButton(window).boundingBox();
  if (!button) throw new Error("The page's menu button isn't drawn.");
  const below = button.y + button.height + 4;

  // Check both a tight window (1 px shorter than below + height) and one with room under the
  // button: with the count line reserving its height from the first frame, neither the menu's top
  // nor "Plain note" inside it moves when the counts finish arriving.
  for (const [windowHeight, expectedTop] of [
    [Math.round(below + 8 + height - 1), 8],
    [Math.round(below + 8 + height + 16), below],
  ] as const) {
    await setWindowSize(app, window, 1440, windowHeight);
    await window.evaluate(() => {
      const popover = document.querySelector<HTMLElement>('[data-testid="page-actions"]');
      if (!popover) throw new Error("No page menu.");
      const recorded = window as unknown as {
        __menuTops: string[];
        __plainYs: number[];
        __menuStop?: () => void;
      };
      recorded.__menuStop?.();
      recorded.__menuTops = [];
      recorded.__plainYs = [];
      const sample = () => {
        if (!popover.matches(":popover-open")) return;
        if (popover.style.top) recorded.__menuTops.push(popover.style.top);
        const plain = popover.querySelector<HTMLElement>('[data-testid="look-plain"]');
        if (plain) recorded.__plainYs.push(Math.round(plain.getBoundingClientRect().top));
      };
      const observer = new MutationObserver(sample);
      observer.observe(popover, {
        attributes: true,
        attributeFilter: ["style"],
        childList: true,
        subtree: true,
        characterData: true,
      });
      popover.addEventListener("toggle", sample);
      recorded.__menuStop = () => {
        observer.disconnect();
        popover.removeEventListener("toggle", sample);
      };
    });
    const menu = await openPageMenu(window);
    await expect(menu.getByTestId("page-counts")).toBeVisible();
    const { tops, plainYs } = await window.evaluate(() => {
      const recorded = window as unknown as {
        __menuTops: string[];
        __plainYs: number[];
        __menuStop?: () => void;
      };
      recorded.__menuStop?.();
      return {
        tops: [...new Set(recorded.__menuTops)].filter((top) => top !== ""),
        plainYs: [...new Set(recorded.__plainYs)],
      };
    });
    expect(tops, `the menu's top at height ${windowHeight}`).toHaveLength(1);
    expect(Math.abs(Number.parseFloat(tops[0] ?? "0") - expectedTop)).toBeLessThanOrEqual(1);
    expect(plainYs.length, `Plain note's y at height ${windowHeight}`).toBeGreaterThanOrEqual(1);
    expect(
      Math.max(...plainYs) - Math.min(...plainYs),
      `Plain note moved as counts arrived: ${plainYs.join(", ")}`,
    ).toBeLessThanOrEqual(1);
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
  await app.close();
});

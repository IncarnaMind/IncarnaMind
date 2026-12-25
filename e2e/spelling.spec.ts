import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import {
  capture,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  motionSettled,
  newMind,
  openExportOptions,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * A misspelled word's corrections in our own right-click menu (#5207). They come from the
 * computer's checker, which is on only on macOS: a stand-in answers for it on every system, and one
 * test asks the Mac's own.
 */

const LINE_START = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";
const LONG = "donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaften";
const WORDS: Record<string, string[]> = {
  recieve: ["receive", "relieve", "reprieve", "recipe"],
  zzqx: [],
  [LONG.slice(1)]: [LONG],
};

let dataDir: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
});

/** The app with a checker that knows only `WORDS`, and a dictionary that writes nothing. */
async function launchWithChecker(words = WORDS): Promise<Page> {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  const checker = join(dataDir, "checker.cjs");
  await writeFile(
    checker,
    `const { webFrame } = require("electron");
const words = ${JSON.stringify(words)};
webFrame.isWordMisspelled = (word) => Object.hasOwn(words, word);
webFrame.getWordSuggestions = (word) => words[word] ?? [];`,
  );
  await app.evaluate(({ session }, filePath) => {
    session.defaultSession.registerPreloadScript({ type: "frame", filePath });
  }, checker);
  await keepDictionary(app);
  await window.reload();
  await dismissChatSetup(window);
  return window;
}

/** Holds the words added to the dictionary, so that no test writes to the computer's own. */
async function keepDictionary(running: ElectronApplication): Promise<void> {
  await running.evaluate(({ session }) => {
    const added: string[] = [];
    Object.assign(globalThis, { addedToDictionary: added });
    session.defaultSession.addWordToSpellCheckerDictionary = (word) => added.push(word) > 0;
  });
}

const addedWords = () =>
  app?.evaluate(() => (globalThis as unknown as { addedToDictionary: string[] }).addedToDictionary);

const editorOf = (window: Page) => frontMind(window).getByTestId("mind-editor");

/** A Note of one line, its misspelled word in bold. */
async function noteWithBold(window: Page, before: string, word: string, after: string) {
  await newMind(window);
  await window.keyboard.type(before);
  await window.keyboard.press("ControlOrMeta+b");
  await window.keyboard.type(word);
  await window.keyboard.press("ControlOrMeta+b");
  await window.keyboard.type(after);
  await expect(editorOf(window).locator("strong")).toHaveText(word);
}

const itemsOf = (menu: Locator) =>
  menu
    .getByRole("menuitem")
    .evaluateAll((items) =>
      items.map((item) => item.getAttribute("title") ?? item.textContent?.trim() ?? ""),
    );

for (const [language, before, after, add] of [
  ["en", "We ", " the goods on Friday.", "Add to Dictionary"],
  ["zh-CN", "我们 ", " 周五的货。", "添加到词典"],
] as const) {
  // protects=#5207: a right-click on a misspelled word in a Note offers its first three corrections, then Add to Dictionary, above what the menu had; a correction keeps the word's bold and is one step of Undo; fails_when=the menu leaves them out or puts them elsewhere, the word loses its look, or Undo takes back more or less than the correction
  test(`a misspelled word in a Note is corrected from its right-click menu (${language})`, async () => {
    const window = await launchWithChecker();
    await setLanguage(window, language);
    await noteWithBold(window, before, "recieve", after);
    const editor = editorOf(window);
    const word = editor.locator("strong");
    const menu = window.getByTestId("block-actions");

    await pointAndClick(window, word, { button: "right" });
    await expect(menu).toBeVisible();
    const items = await itemsOf(menu);
    expect(items.slice(0, 4)).toEqual(["receive", "relieve", "reprieve", add]);
    await capture(window, `spelling-${language}`);
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    // A rightly spelled word has the menu as it was.
    await window.keyboard.press(LINE_START);
    await window.keyboard.press("Shift+F10");
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId("spelling-add")).toHaveCount(0);
    expect(await itemsOf(menu)).toEqual(items.slice(4));
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    await pointAndClick(window, word, { button: "right" });
    await pointAndClick(window, menu.getByTestId("spelling-correction").first());
    await expect(editor.locator("p").first()).toHaveText(`${before}receive${after}`);
    await expect(word).toHaveText("receive");
    // Typing goes on right after the corrected word.
    await window.keyboard.type("d");
    await expect(editor.locator("p").first()).toHaveText(`${before}received${after}`);
    await window.keyboard.press("Backspace");
    await expect(word).toHaveText("receive");
  });
}

// protects=#5207: the menu key opens a misspelled word's corrections for the word the cursor is in, the arrows and Enter take one, and Undo takes that alone back; fails_when=the keyboard has no way to a correction, or Undo also takes back what was typed before
test("the menu key offers the corrections of the word the cursor is in, and Undo takes one back", async () => {
  const window = await launchWithChecker();
  await newMind(window);
  await window.keyboard.type("Goods we recieve");
  const line = editorOf(window).locator("p").first();
  const menu = window.getByTestId("block-actions");
  await window.keyboard.press("Shift+F10");
  await expect(menu.getByTestId("spelling-correction").first()).toBeFocused();
  await window.keyboard.press("ArrowDown");
  await window.keyboard.press("Enter");
  await expect(line).toHaveText("Goods we relieve");
  await window.keyboard.press("ControlOrMeta+z");
  await expect(line).toHaveText("Goods we recieve");
});

// protects=#5207: a word with no corrections still offers Add to Dictionary, which keeps that word and leaves the cursor in the Note; fails_when=the menu says nothing of the word, another word is added, or the next key typed goes elsewhere
test("Add to Dictionary keeps the word and gives the Note back the keyboard", async () => {
  const window = await launchWithChecker();
  await noteWithBold(window, "Part ", "zzqx", " is here.");
  const menu = window.getByTestId("block-actions");
  await pointAndClick(window, editorOf(window).locator("strong"), { button: "right" });
  await expect(menu.getByTestId("spelling-correction")).toHaveCount(0);
  await pointAndClick(window, menu.getByTestId("spelling-add"));
  await expect(menu).toBeHidden();
  await expect.poll(addedWords).toEqual(["zzqx"]);
  await expect(editorOf(window)).toBeFocused();
});

// protects=#5207: a text box with no menu of its own, in a dialog, offers a misspelled word's corrections by the pointer and by the menu key, and its own Undo takes one back; fails_when=no menu opens there, it opens under the dialog, or the box keeps the wrong word
test("a text box in a dialog corrects a misspelled word", async () => {
  const window = await launchWithChecker();
  await newMind(window);
  await window.keyboard.type("Harbour prices");
  await openExportOptions(window);
  const sheet = window.getByTestId("export-dialog");
  await sheet.getByTestId("export-watermark").selectOption("words");
  const box = sheet.getByTestId("export-watermark-words");
  await pointAndClick(window, box);
  await window.keyboard.type("recieve");
  const menu = window.getByTestId("spelling-menu");

  await window.keyboard.press("Shift+F10");
  await expect(menu.getByTestId("spelling-correction").first()).toBeFocused();
  expect(await itemsOf(menu)).toEqual(["receive", "relieve", "reprieve", "Add to Dictionary"]);
  await capture(window, "spelling-dialog");
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(box).toBeFocused();
  await expect(sheet).toBeVisible();

  const at = await box.boundingBox();
  if (!at) throw new Error("The text box isn't visible.");
  await window.mouse.click(at.x + 24, at.y + at.height / 2, { button: "right" });
  await pointAndClick(window, menu.getByTestId("spelling-correction").first());
  await expect(box).toHaveValue("receive");
  await expect(box).toBeFocused();
  await window.keyboard.press("ControlOrMeta+z");
  await expect(box).toHaveValue("recieve");
});

// protects=#5207: a long correction takes one line, cut off inside a narrow window; fails_when=the menu leaves the window or the word wraps
test("a long correction fits a narrow window", async () => {
  const window = await launchWithChecker();
  await noteWithBold(window, "Die ", LONG.slice(1), " tagte.");
  if (app) await setWindowSize(app, window, 640, 480);
  const menu = window.getByTestId("block-actions");
  await pointAndClick(window, editorOf(window).locator("strong"), { button: "right" });
  const long = menu.getByTestId("spelling-correction");
  await expect(long).toHaveAttribute("title", LONG);
  await motionSettled(window);
  const [width, inMenu, item, add] = await Promise.all([
    window.evaluate(() => innerWidth),
    menu.boundingBox(),
    long.boundingBox(),
    menu.getByTestId("spelling-add").boundingBox(),
  ]);
  if (!inMenu || !item || !add) throw new Error("The menu isn't visible.");
  expect(inMenu.x).toBeGreaterThanOrEqual(0);
  expect(inMenu.x + inMenu.width).toBeLessThanOrEqual(width);
  expect(item.height).toBe(add.height);
});

// protects=#5207: with the computer's checker off, as on Linux, a word's menu stays as it was; fails_when=corrections or Add to Dictionary show for a checker that is off
test("with no checker the menu stays as it is", async () => {
  test.skip(process.platform === "darwin", "a Mac's checker is always on");
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await dismissChatSetup(window);
  await noteWithBold(window, "We ", "recieve", " goods.");
  const menu = window.getByTestId("block-actions");
  await pointAndClick(window, editorOf(window).locator("strong"), { button: "right" });
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("spelling-add")).toHaveCount(0);
});

// protects=#5207: the corrections are those of the Mac's own checker; fails_when=the menu can't reach it, or offers corrections for a word it holds right
test("the Mac's own checker gives the corrections", async () => {
  test.skip(process.platform !== "darwin", "the checker is off on Windows and Linux");
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await dismissChatSetup(window);
  await keepDictionary(app);
  await noteWithBold(window, "We ", "recieve", " goods.");
  const menu = window.getByTestId("block-actions");
  await pointAndClick(window, editorOf(window).locator("strong"), { button: "right" });
  await expect(menu.getByTestId("spelling-correction").first()).toHaveAttribute("title", "receive");
  await capture(window, "spelling-mac");
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await window.keyboard.press(LINE_START);
  await window.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("spelling-add")).toHaveCount(0);
});

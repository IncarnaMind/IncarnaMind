import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { PanelFaultOptions, PanelName } from "../src/shared/panels";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  enterContent,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  openDocumentAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

/*
 * A tab's content and a Settings page each fail alone (#1732). A Document that fails beside a
 * Note leaves the Note as it was while the User types in it: the same editor, its selection, an
 * open composition and its Undo. The line stays in the failed tab, under its tab strip, and the
 * other side of the split keeps working. Settings that fail say so where Settings opens; it
 * closes, ⌘K still works, and Reload draws the page again. Its stills go to
 * INCARNAMIND_SCREENSHOTS, or else with the test's results.
 */

const still = async (window: Page, name: string) => {
  await motionSettled(window);
  await window.screenshot({
    path: join(
      process.env.INCARNAMIND_SCREENSHOTS ?? test.info().outputPath("stills"),
      `${name}.png`,
    ),
  });
};

const fail = (window: Page, name: PanelName, options: PanelFaultOptions = {}) =>
  window.evaluate(
    ([panel, given]) => {
      (
        globalThis as unknown as {
          incarnamindTestHooks: { failPanel(name: string, options: PanelFaultOptions): void };
        }
      ).incarnamindTestHooks.failPanel(panel, given);
    },
    [name, options] as const,
  );

const WORDS = {
  en: { line: "This panel stopped working", reload: "Reload", settings: "Settings" },
  "zh-CN": { line: "此面板出错了", reload: "重新加载", settings: "设置" },
} as const;

const NOTE = "The harbour master logs the spring tides.";

let dataDir: string;
let binDir: string;
let homeDir: string;
let sourcesDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  binDir = await createDataFolder();
  homeDir = await createDataFolder();
  sourcesDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(binDir);
  await removeDataFolder(homeDir);
  await removeDataFolder(sourcesDir);
});

/** A Note being written, and a Document opened beside it. */
async function noteBesideDocument(language: keyof typeof WORDS, width: number) {
  const shim = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, { home: homeDir, ownAi: shim });
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await setLanguage(window, language);
  await setWindowSize(app, window, width, 900);
  const path = join(sourcesDir, "Tides.txt");
  await writeFile(path, "Harbours publish the times of high water.\n");
  await addDocuments(window, [path]);
  await newMind(window);
  await enterContent(window);
  await nameMind(window, "Tide log");
  await window.keyboard.type(NOTE);
  await openDocumentAt(window, { documentId: await documentIdOf(window, "Tides") });
  const tab = window.getByTestId("document-tab");
  await expect(tab).toBeVisible();
  const tabId = await tab.getAttribute("data-tab-id");
  const groupId = await tab.getAttribute("data-group-id");
  if (!tabId || !groupId) throw new Error("The Document's tab has no id.");
  const group = window.locator(`[data-testid="tab-group"][data-group-id="${groupId}"]`);
  await expect(group.getByTestId("viewer")).toBeVisible();
  return { app, window, tabId, group };
}

/** Marks the Note's editor, so a test sees whether the same one is still on screen. */
const markEditor = (editor: Locator) =>
  editor.evaluate((element) => {
    (element as HTMLElement & { kept?: boolean }).kept = true;
  });
const sameEditor = (editor: Locator) =>
  editor.evaluate((element) => (element as HTMLElement & { kept?: boolean }).kept === true);
const selected = (window: Page) => window.evaluate(() => getSelection()?.toString() ?? "");
/** How many characters the caret is from the end of its paragraph. */
const caretToEnd = (editor: Locator) =>
  editor.evaluate((dom) => {
    const { $head } = (dom as unknown as { editor: Editor }).editor.state.selection;
    return $head.parent.content.size - $head.parentOffset;
  });

/** Ends the Note's last Undo step, as a pause in typing longer than its capture time does. */
const endUndoStep = (window: Page) =>
  window.getByTestId("mind-editor").evaluate((dom) => {
    const editor = (dom as unknown as { editor: Editor }).editor;
    const plugin = editor.state.plugins.find(
      (each) => (each as unknown as { key: string }).key === "y-undo$",
    );
    const manager = (
      plugin?.getState(editor.state) as { undoManager?: { lastChange: number } } | undefined
    )?.undoManager;
    if (manager) manager.lastChange -= 650;
  });

test("a Document that fails beside a Note being typed in leaves the Note's editor, selection, composition and Undo as they were", async () => {
  test.setTimeout(120_000);
  const { app, window, tabId, group } = await noteBesideDocument("en", 1440);
  try {
    const editor = window.getByTestId("mind-editor");
    const noteGroup = window.locator('[data-testid="tab-group"]').filter({ has: editor });
    await editor.locator("p").first().click();
    await window.keyboard.press("End");
    await window.keyboard.type(" Neap tides follow.");
    await endUndoStep(window);
    for (let step = 0; step < 7; step++) await window.keyboard.press("Shift+ArrowLeft");
    expect(await selected(window)).toBe("follow.");
    await markEditor(editor);
    const scrolled = () =>
      editor.evaluate((element) => element.closest(".mind-scroller")?.scrollTop ?? null);
    const place = await scrolled();

    await fail(window, "tab", { tabId });

    const line = group.getByTestId("panel-failed");
    await expect(line).toBeVisible();
    await expect(line).toHaveAttribute("data-panel", "tab");
    await expect(line).toContainText(WORDS.en.line);
    await expect(line.getByTestId("panel-reload")).toHaveText(WORDS.en.reload);
    // The line stands in the failed tab, under its tab strip, and nowhere in the Note's side.
    await expect(group.getByTestId("tab-strip")).toBeVisible();
    await expect(group.getByTestId("viewer")).toHaveCount(0);
    await expect(noteGroup.getByTestId("panel-failed")).toHaveCount(0);
    const lineBox = await line.boundingBox();
    const groupBox = await group.boundingBox();
    if (!lineBox || !groupBox) throw new Error("The failed tab isn't on screen.");
    expect(lineBox.x).toBeGreaterThanOrEqual(groupBox.x);
    expect(lineBox.x + lineBox.width).toBeLessThanOrEqual(groupBox.x + groupBox.width);
    // The Note was not drawn again: the same editor, focused, with its place and selection.
    expect(await sameEditor(editor)).toBe(true);
    await expect(editor).toBeFocused();
    expect(await selected(window)).toBe("follow.");
    expect(await scrolled()).toBe(place);

    // The other side keeps working: typing replaces the selection, and Undo walks back.
    await window.keyboard.type("ebb.");
    await expect(editor.locator("p").first()).toHaveText(`${NOTE} Neap tides ebb.`);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("p").first()).toHaveText(`${NOTE} Neap tides follow.`);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.locator("p").first()).toHaveText(`${NOTE} Neap tides ebb.`);

    // Reload draws the Document again and puts the focus in it.
    await line.getByTestId("panel-reload").click();
    await expect(group.getByTestId("panel-failed")).toHaveCount(0);
    await expect(group.getByTestId("viewer")).toBeVisible();
    await expect
      .poll(() => group.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
    expect(await sameEditor(editor)).toBe(true);

    // A composition open in the Note when the Document fails, this time from an effect, is
    // committed where it was.
    await editor.locator("p").first().click();
    // The group the click brings forward can put the caret back where it was clicked (#1741).
    await expect(async () => {
      await window.keyboard.press("End");
      expect(await caretToEnd(editor)).toBe(0);
    }).toPass({ timeout: 10_000 });
    const cdp = await window.context().newCDPSession(window);
    try {
      await cdp.send("Input.imeSetComposition", {
        text: "chao",
        selectionStart: 4,
        selectionEnd: 4,
      });
      await expect(editor.locator("p").first()).toHaveText(`${NOTE} Neap tides ebb.chao`);
      await fail(window, "tab", { tabId, inEffect: true });
      await expect(group.getByTestId("panel-failed")).toBeVisible();
      expect(await sameEditor(editor)).toBe(true);
      await cdp.send("Input.insertText", { text: "潮" });
    } finally {
      await cdp.detach();
    }
    await expect(editor.locator("p").first()).toHaveText(`${NOTE} Neap tides ebb.潮`);
    await group.getByTestId("panel-reload").click();
    await expect(group.getByTestId("viewer")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("a healthy Note opened after a failed one shows no line, and Reload gives the failed Note back with the focus at its text and its Undo", async () => {
  test.setTimeout(120_000);
  const shim = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, { home: homeDir, ownAi: shim });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    await enterContent(window);
    await nameMind(window, "Tide log");
    await window.keyboard.type(NOTE);
    await endUndoStep(window);
    await window.keyboard.type(" Neap tides follow.");
    const failing = await window.getByTestId("mind-tab").first().getAttribute("data-tab-id");
    if (!failing) throw new Error("The Note's tab has no id.");

    await fail(window, "tab", { tabId: failing });
    await expect(window.getByTestId("panel-failed")).toBeVisible();
    await expect(window.getByTestId("mind-editor")).toHaveCount(0);

    await newMind(window);
    await expect(window.getByTestId("mind-editor")).toBeVisible();
    await expect(window.getByTestId("panel-failed")).toHaveCount(0);

    await window.locator(`[data-testid="mind-tab"][data-tab-id="${failing}"]`).click();
    await expect(window.getByTestId("panel-failed")).toBeVisible();
    await window.getByTestId("panel-reload").click();
    const editor = window.getByTestId("mind-editor");
    await expect(editor.locator("p").first()).toHaveText(`${NOTE} Neap tides follow.`);
    await expect(editor).toBeFocused();
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("p").first()).toHaveText(NOTE);
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`a failed Document beside a Note and a failed Settings page, at 1440 and 900 px, in ${language}`, async () => {
    test.setTimeout(120_000);
    const words = WORDS[language];
    const { app, window, tabId, group } = await noteBesideDocument(language, 1440);
    try {
      await fail(window, "tab", { tabId });
      const line = group.getByTestId("panel-failed");
      await expect(line).toContainText(words.line);
      await expect(window.getByTestId("mind-editor")).toBeVisible();
      await still(window, `document-failed-${language}-1440`);
      // Narrow, the groups share one strip, and the Document's tab still shows its line.
      await setWindowSize(app, window, 900, 860);
      await window.getByTestId("document-tab").click();
      await expect(window.getByTestId("panel-failed")).toContainText(words.line);
      await still(window, `document-failed-${language}-900`);
      await window.getByTestId("panel-reload").click();
      await expect(window.getByTestId("viewer")).toBeVisible();

      await window
        .getByTestId("sidebar-footer")
        .getByRole("button", { name: words.settings, exact: true })
        .click();
      const settings = window.getByTestId("settings");
      await settings.getByTestId("settings-nav-general").click();
      await fail(window, "settings");
      const page = settings.getByTestId("settings-page-general");
      const pageLine = page.getByTestId("panel-failed");
      await expect(pageLine).toContainText(words.line);
      await expect(pageLine.getByTestId("panel-reload")).toHaveText(words.reload);
      // Its title and close button stay, above the line.
      await expect(settings.getByTestId("settings-page-title")).toBeVisible();
      await expect(settings.getByTestId("settings-close")).toBeVisible();
      await still(window, `settings-failed-${language}-900`);
      await setWindowSize(app, window, 1440, 900);
      await still(window, `settings-failed-${language}-1440`);

      // It closes, and ⌘K and Settings open again; the page draws once Reload is pressed.
      await settings.getByTestId("settings-close").click();
      await expect(settings).toBeHidden();
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.press("Escape");
      // At 1440 px with the Document open beside the Note, the sidebar is folded and inert.
      await window.getByTestId("sidebar-toggle").click();
      await window
        .getByTestId("sidebar-footer")
        .getByRole("button", { name: words.settings, exact: true })
        .click();
      await settings.getByTestId("settings-nav-general").click();
      await expect(pageLine).toBeVisible();
      await pageLine.getByTestId("panel-reload").click();
      await expect(page.getByTestId("panel-failed")).toHaveCount(0);
      await expect(page.locator("button, input, select").first()).toBeVisible();
    } finally {
      await app.close();
    }
  });
}

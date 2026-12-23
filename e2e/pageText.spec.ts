import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { countFor, countText } from "../src/shared/wordCount";
import { allItems, openAll, openAllItemMenu } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  enterContent,
  focusSettled,
  launchApp,
  motionSettled,
  newMind,
  openPageMenu,
  pageMenuButton,
  paletteOffers,
  pointAndClick,
  pointAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  WORD_KEY,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * A Mind's page holds only its text (#908; DESIGN.md › A Mind's page: only its
 * text): no title field and nothing above the text, a ⋯ at the page's top
 * right with the Mind's menu and, at its foot, the counts. Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save screenshots of it.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

/** What is drawn on the page above its text, by class or tag: nothing, when nothing needs the User. */
const drawnAboveText = (window: Page) =>
  window.getByTestId("mind-pane").evaluate((pane) => {
    const editor = pane.querySelector('[data-testid="mind-editor"]');
    if (!editor) throw new Error("No text on the page.");
    const top = editor.getBoundingClientRect().top;
    return [...pane.querySelectorAll("*")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        // A screen reader's words take a pixel and show nothing.
        return box.height > 1 && box.bottom <= top && !element.contains(editor);
      })
      .map((element) => element.className || element.tagName);
  });

/** What ⌘K calls the switch for the count while writing, which says what running it does. */
async function countCommandText(window: Page): Promise<string> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(">word count while writing");
  const item = window.getByTestId("palette").locator('[data-key="command:mind.countShown"]');
  await expect(item).toBeVisible();
  // The name's own span carries it whole as its title, apart from the item's purpose line.
  const name = (await item.locator("span[title]").first().getAttribute("title")) ?? "";
  await window.keyboard.press("Escape");
  return name;
}

/** A menu's rows top to bottom, by test ID, a rule as "—". */
const menuShape = (menu: Locator) =>
  menu.evaluate((element) =>
    [
      ...element.querySelectorAll(
        '[role^="menuitem"], [data-testid="page-counts"], div.border-t.border-rule',
      ),
    ].map((each) =>
      each.matches("div.border-t") ? "—" : (each.getAttribute("data-testid") ?? ""),
    ),
  );

const menuItemIds = (menu: Locator) =>
  menu
    .locator('[role="menuitem"]')
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-testid") ?? ""));

test("the page starts with its text; the ⋯ in its tab strip opens by click and by keyboard, in the sidebar row's order, with the counts first", async () => {
  const { app, window } = await launchApp(dataDir);
  await assertNoBuiltInChatModel(window);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await newMind(window);
  await enterContent(window);
  await expect.poll(() => drawnAboveText(window)).toEqual([]);

  const text = "The tide turns at noon";
  await window.keyboard.type(text);

  // At the end of its tab strip (#3765), labelled for the Mind, and it stays while the text scrolls.
  const button = pageMenuButton(window);
  await expect(button).toHaveAccessibleName("More for The tide turns at noon");
  const pane = await window.getByTestId("mind-pane").boundingBox();
  const at = await button.boundingBox();
  if (!pane || !at) throw new Error("Not laid out.");
  expect(at.width).toBeCloseTo(28, 0);
  expect(at.x).toBeGreaterThan(pane.x + pane.width / 2);
  for (let line = 0; line < 60; line++) await window.keyboard.press("Enter");
  await window.keyboard.type("The last line.");
  expect((await button.boundingBox())?.y).toBeCloseTo(at.y, 0);

  // Its menu is the sidebar row's, in the same order, with Style as a submenu before Delete, the counts first.
  const menu = await openPageMenu(window);
  // The counts come in once the page is counted, in idle time.
  await expect(menu.getByTestId("page-counts")).toBeVisible();
  const pageItems = await menuItemIds(menu);
  // Three groups under the counts: what to do with the Note, where it is and how it reads, and
  // Delete (#3766).
  expect(await menuShape(menu)).toEqual([
    "page-counts",
    "—",
    "mind.duplicate",
    "mind.check",
    "mind.tieOut",
    "mind.exportMenu",
    "page-more",
    "—",
    "mind.moveTo",
    "mind.rename",
    "page-style",
    "page-versions",
    "page-split",
    "—",
    "mind.delete",
  ]);
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await openAll(window);
  const rowItems = await menuItemIds(await openAllItemMenu(window, allItems(window).first()));
  await window.keyboard.press("Escape");
  await window.getByTestId("mind-tab").first().click();
  expect(pageItems.length).toBeGreaterThan(5);
  // Minus what only the row offers (opening a Mind that is open), with Style and Split view before
  // Delete, which is last: about ten rows (#3766, #4189). The More row is the page's own.
  const shared = rowItems
    .filter((id) => !["mind.open", "mind.openTab"].includes(id))
    .map((id) => (id === "mind-more" ? "page-more" : id));
  expect(pageItems).toEqual([
    ...shared.slice(0, -1),
    "page-style",
    "page-versions",
    "page-split",
    "mind.delete",
  ]);
  expect(pageItems).toHaveLength(11);
  // What the menu no longer holds is in ⌘K, each once.
  for (const [id, words] of [
    ["mind.citationStyle", "Citation style"],
    ["tab.split", "Split to the right"],
    ["mind.countShown", "Show word count while writing"],
    ["mind.everyCheckResult", "Show every check result"],
  ] as const) {
    expect(await paletteOffers(window, id, words), id).toBe(1);
  }

  // Its Rename names the Mind in its tab, and its text stays as it is.
  await pointAndClick(window, (await openPageMenu(window)).getByTestId("mind.rename"));
  const field = window.getByTestId("tab-rename");
  await expect(field).toBeFocused();
  await field.fill("Tide notes");
  await field.press("Enter");
  await expect(button).toHaveAccessibleName("More for Tide notes");
  await expect(window.getByTestId("mind-editor").locator("p").first()).toHaveText(text);

  // By keyboard: Enter on the button, the first item focused; the counts first.
  await button.focus();
  await window.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await expect(menu.locator('[role="menuitem"]').first()).toBeFocused();
  const counts = menu.getByTestId("page-counts");
  const lines = countText(`${text}\nThe last line.`);
  await expect(counts).toHaveText(
    `${countFor(lines, "words")} words · ${countFor(lines, "characters")} characters`,
  );
  await expect(menu.getByTestId("page-count-shown")).toHaveCount(0);
  await expect(counts).toBeInViewport();
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, "page-menu-en-1440.png") });
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(window.getByTestId("mind-count")).toHaveCount(0);
  // Its switch is in ⌘K, which offers to show the count while it is off.
  expect(await countCommandText(window)).toBe("Show word count while writing");

  // The selection's count of the whole.
  await window.getByTestId("mind-editor").locator("p").first().click();
  await focusSettled(window, window.getByTestId("mind-editor"));
  await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await window.keyboard.press(`Shift+${WORD_KEY}+ArrowRight`);
  await window.keyboard.press(`Shift+${WORD_KEY}+ArrowRight`);
  await openPageMenu(window);
  // Moving by a word on Windows takes the space after it too, as everywhere on Windows.
  const selected = process.platform === "win32" ? 9 : 8;
  await expect(counts).toHaveText(
    `2 of ${countFor(lines, "words")} words · ${selected} of ${countFor(lines, "characters")} characters`,
  );

  // ⌘K reaches the switch too: the count shows at the page's bottom left.
  await window.keyboard.press("Escape");
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("word count while writing");
  await pointAndClick(
    window,
    window.getByTestId("palette-item").filter({ hasText: "Show word count while writing" }).first(),
  );
  await expect(window.getByTestId("mind-count-button")).toBeVisible();
  // On, ⌘K offers to hide it.
  expect(await countCommandText(window)).toBe("Hide word count while writing");
  await app.close();
});

for (const language of ["en", "zh-CN"] as const) {
  // The window's narrowest, 900px, leaves the page about 600px beside the sidebar and the assistant.
  for (const width of [1100, 900]) {
    test(`the page and its ⋯ hold at ${width}px in ${language}, the counts in the language's words`, async () => {
      const { app, window } = await launchApp(dataDir);
      await assertNoBuiltInChatModel(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, width, 760);
      await newMind(window);
      await enterContent(window);
      const text = language === "en" ? "Spring tides come twice a month." : "潮水每天涨落两次。";
      await window.keyboard.type(text);
      await expect.poll(() => drawnAboveText(window)).toEqual([]);

      const menu = await openPageMenu(window);
      const counted = countText(text);
      const words = countFor(counted, "words");
      const characters = countFor(counted, "characters");
      await expect(menu.getByTestId("page-counts")).toHaveText(
        language === "en"
          ? `${words} words · ${characters} characters`
          : `字数 ${words} · 字符数 ${characters}`,
      );
      await expect(menu.getByTestId("mind.delete")).toHaveText(
        language === "en" ? "Delete" : "删除",
      );
      // The menu and the button stay inside the window, and nothing scrolls sideways.
      const [box, button] = await Promise.all([
        menu.boundingBox(),
        pageMenuButton(window).boundingBox(),
      ]);
      if (!box || !button) throw new Error("Not laid out.");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(button.x + button.width).toBeLessThanOrEqual(width);
      expect(await window.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      if (SCREENSHOTS)
        await window.screenshot({ path: join(SCREENSHOTS, `page-menu-${language}-${width}.png`) });

      // Style, with its value, opens its choices beside the menu, inside the window.
      const style = menu.getByTestId("page-style");
      await expect(style).toContainText(language === "en" ? "StyleDefault" : "样式默认");
      await pointAt(window, style);
      const choices = window.getByTestId("page-style-menu");
      await expect(choices).toBeVisible();
      await motionSettled(window);
      const beside = await choices.boundingBox();
      if (!beside) throw new Error("Style's choices aren't laid out.");
      expect(beside.x).toBeGreaterThanOrEqual(0);
      expect(beside.x + beside.width).toBeLessThanOrEqual(width);
      expect(beside.y + beside.height).toBeLessThanOrEqual(760);
      if (SCREENSHOTS)
        await window.screenshot({ path: join(SCREENSHOTS, `page-style-${language}-${width}.png`) });
      await app.close();
    });
  }
}

test("Style › in the page's ⋯ opens its choices beside it by pointer and by keyboard; a choice shows on the page at once, and Other fonts… opens the list", async () => {
  const { app, window } = await launchApp(dataDir);
  await assertNoBuiltInChatModel(window);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await newMind(window);
  await enterContent(window);
  await window.keyboard.type("Spring tides come at new moon");
  const paragraph = window.getByTestId("mind-editor").locator("p").first();
  const familyOf = () => paragraph.evaluate((element) => getComputedStyle(element).fontFamily);
  const before = await familyOf();

  // By pointer: Serif changes the page at once, and the item says so; the menu stays for the next choice.
  const menu = await openPageMenu(window);
  const style = menu.getByTestId("page-style");
  await pointAt(window, style);
  const choices = window.getByTestId("page-style-menu");
  await expect(choices).toBeVisible();
  await pointAndClick(window, choices.getByTestId("mind-style-font-serif"));
  await expect.poll(familyOf).toMatch(/Source Serif 4/);
  await expect(choices.getByTestId("mind-style-font-serif")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(style).toContainText("Serif");
  await expect(window.getByTestId("undo-line")).toContainText("Font changed to Serif");
  await window.keyboard.press("Escape");
  await expect(choices).toBeHidden();
  await expect(style).toBeFocused();
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await pointAndClick(window, window.getByTestId("undo-action"));
  await expect.poll(familyOf).toBe(before);

  // By keyboard: → on Style opens its choices with the first focused; ← goes back.
  await pageMenuButton(window).focus();
  await window.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  // Its counts come a moment later, and until a key or the pointer touches the menu it moves the focus back to its first item.
  await expect(menu.getByTestId("page-counts")).toBeVisible();
  await style.focus();
  await window.keyboard.press("ArrowRight");
  await expect(choices).toBeVisible();
  await expect(choices.getByTestId("mind-style-font-default")).toBeFocused();
  await window.keyboard.press("ArrowLeft");
  await expect(choices).toBeHidden();
  await expect(style).toBeFocused();

  // Other fonts… closes the menu and opens the list of fonts beside the ⋯.
  await pointAt(window, style);
  await expect(choices).toBeVisible();
  await pointAndClick(window, choices.getByTestId("mind-style-other-fonts"));
  const picker = window.getByTestId("mind-style-font-picker");
  await expect(picker).toBeVisible();
  await expect(menu).toBeHidden();
  await window.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await app.close();
});

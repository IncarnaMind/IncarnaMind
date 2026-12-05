import { expect, type Locator, type Page } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";

/*
 * All (#4169): every Document, Note, meeting and page in one list. These are the ways a spec
 * reaches an item there, as a User does: All from the sidebar, the item by its name, its ⋯.
 */

export const allPage = (window: Page): Locator => window.getByTestId("all-page");

/** Opens All from the sidebar's row, or shows it where it is open. */
export async function openAll(window: Page): Promise<Locator> {
  const page = allPage(window);
  if (!(await page.isVisible())) await window.getByTestId("sidebar-all").click();
  await expect(page).toBeVisible();
  return page;
}

/** An item in All, its card or its row, by its name (exact, or a part of it with `exact: false`). */
export const allItem = (window: Page, name: string | RegExp, exact = true): Locator =>
  allPage(window)
    .locator('[data-testid="all-card"], [data-testid="all-row"]')
    .filter({
      has: window
        .getByTestId("all-open")
        .getByText(name, { exact: typeof name === "string" && exact }),
    });

/** Every item All shows now (only those drawn: a long list draws what is in sight). */
export const allItems = (window: Page): Locator =>
  allPage(window).locator('[data-testid="all-card"], [data-testid="all-row"]');

/** An item's id in All, as the core knows it (`mind:…`, `document:…`, `canvas:…`). */
export const allItemByKey = (window: Page, key: string): Locator =>
  allPage(window).locator(`[data-item="${key}"]`);

/** Opens an item from All by its name, as a click on it does: in its tab. */
export async function openFromAll(
  window: Page,
  name: string | RegExp,
  exact = true,
): Promise<void> {
  await openAll(window);
  const item = allItem(window, name, exact).first();
  await expect(item).toBeVisible();
  await item.getByTestId("all-open").click();
}

/** Opens an item's ⋯ menu in All; the item's kind names its menu (`mind`, `document-file`, `canvas`). */
export async function openAllItemMenu(window: Page, item: Locator): Promise<Locator> {
  await item.hover();
  const button = item.locator('[data-testid$="-menu"]').first();
  await button.click();
  const menu = window.locator('[role="menu"][data-testid$="-actions"]:visible').first();
  await expect(menu).toBeVisible();
  return menu;
}

/** Runs a command from an item's ⋯ in All, by its id (`mind.rename`, `document.moveTo`…). */
export async function fromAllItemMenu(window: Page, item: Locator, command: string): Promise<void> {
  const menu = await openAllItemMenu(window, item);
  await menu.getByTestId(command).click();
}

/** Shows All filtered to one Folder, by its name, from Filter and sort. */
export async function openFolderInAll(window: Page, name: string): Promise<Locator> {
  await openAll(window);
  await window.getByTestId("all-filter-button").click();
  const menu = window.getByTestId("all-filter-menu");
  await expect(menu).toBeVisible();
  await menu.getByTestId("all-filter-folder").filter({ hasText: name }).first().click();
  await window.keyboard.press("Escape");
  const line = window.getByTestId("all-folder-line");
  await expect(line).toContainText(name);
  return line;
}

/** Runs a command from the ⋯ of the Folder All is filtered to. */
export async function fromFolderMenu(window: Page, command: string): Promise<void> {
  const line = window.getByTestId("all-folder-line");
  await line.getByTestId("folder-menu").click();
  await window.getByTestId("folder-actions").getByTestId(command).click();
}

/** Searches All by name, from its Search; `""` clears it. */
export async function searchAll(window: Page, words: string): Promise<void> {
  await openAll(window);
  const field = window.getByTestId("all-search");
  if (!(await field.isVisible())) await window.getByTestId("all-search-button").click();
  await field.fill(words);
}

/** Shows All as a list (rows with each one's Folder and Check state) or a grid of previews. */
export async function showAllAs(window: Page, shown: "grid" | "list"): Promise<void> {
  const items = window.getByTestId("all-items");
  const toggle = window.getByTestId("all-view-toggle");
  if ((await toggle.getAttribute("data-shown")) !== shown) await toggle.click();
  await expect(items).toHaveAttribute("data-shown", shown);
}

/** Opens an item from All by its id (`mind:…`, `document:…`, `canvas:…`), as a click on it does. */
export async function openFromAllByKey(window: Page, key: string): Promise<void> {
  await openAll(window);
  const item = allItemByKey(window, key);
  await expect(item).toBeVisible();
  await item.getByTestId("all-open").click();
}

/** The Notes and meetings All shows now, once All is in front. */
export async function notesInAll(window: Page): Promise<Locator> {
  await openAll(window);
  return allPage(window).locator(
    '[data-testid="all-card"][data-kind="note"], [data-testid="all-card"][data-kind="meeting"], [data-testid="all-row"][data-kind="note"], [data-testid="all-row"][data-kind="meeting"]',
  );
}

/** Opens the Note All lists first (the one last opened or changed), as a click on it does. */
export async function openFirstNote(window: Page): Promise<void> {
  const notes = await notesInAll(window);
  await notes.first().getByTestId("all-open").click();
}

/** Waits until the app has this many Notes, without changing what the window shows. */
export async function expectNoteCount(window: Page, count: number): Promise<void> {
  await expect
    .poll(() =>
      window.evaluate(
        async () =>
          (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds())
            .length,
      ),
    )
    .toBe(count);
}

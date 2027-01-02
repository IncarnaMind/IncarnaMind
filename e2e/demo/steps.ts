import { expect, type Page } from "@playwright/test";

/** Opens a Mind by its name from ⌘K, as a person does. */
export async function openMind(window: Page, title: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(title);
  const item = window.getByTestId("palette-item").filter({ hasText: title }).first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(window.getByTestId("palette-search")).toBeHidden();
}

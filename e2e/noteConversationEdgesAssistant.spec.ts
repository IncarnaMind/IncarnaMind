import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  nameMind,
  newMind,
  pointAndClick,
  removeDataFolder,
  saveProvider,
  setWindowSize,
} from "./app";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

async function expectNoPointerFocusRing(window: Page, menu: Locator) {
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute("data-pointer-open", "");
  const checked = menu.locator('[aria-checked="true"]').first();
  await expect(checked).toBeVisible();
  expect(await checked.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
  await checked.hover();
  expect(await checked.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
}

test("pointer-opened assistant Move submenu with checked item draws no focus ring while an input has keyboard focus (#3815)", async () => {
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  try {
    await dismissChatSetup(window);
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    await nameMind(window, "Focus ring check");
    await window.keyboard.type("The harbour wall was rebuilt in 1924.");

    const assistantMore = window.getByTestId("assistant-more");
    await expect(assistantMore.or(window.getByTestId("assistant-fold")).first()).toBeVisible();
    if (!(await assistantMore.isVisible())) {
      await pointAndClick(window, window.getByTestId("assistant-fold"));
    }
    await expect(assistantMore).toBeVisible();
    await pointAndClick(window, frontMind(window).locator(".ProseMirror"));
    await window.keyboard.type(" ");
    await window.keyboard.press("Backspace");
    await pointAndClick(window, assistantMore);
    const moveTrigger = window.getByTestId("assistant-menu-move");
    await expect(moveTrigger).toBeVisible();
    await moveTrigger.hover();
    await expectNoPointerFocusRing(window, window.getByTestId("assistant-menu-docks"));
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
  } finally {
    await app.close();
  }
});

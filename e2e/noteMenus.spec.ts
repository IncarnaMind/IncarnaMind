import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  motionSettled,
  newMind,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";

async function fits(menu: Locator) {
  return menu.evaluate((list) => {
    const box = list.getBoundingClientRect();
    const row = list.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
    return (
      box.top >= 0 &&
      box.bottom <= innerHeight &&
      box.left >= 0 &&
      box.right <= innerWidth &&
      !!row &&
      row.top >= box.top &&
      row.bottom <= box.bottom
    );
  });
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=the last command and Document stay visible beside the cursor; fails_when=the list scrolls a selected row below the window or loses it on resize.
  test(`/ and @ keep the chosen row on screen in a short Note window (${language})`, async () => {
    const data = await createDataFolder();
    const sources = await createDataFolder();
    const { app, window } = await launchApp(data);
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 900, 560);
      const files = Array.from({ length: 14 }, (_, i) => join(sources, `Report ${i}.txt`));
      for (const [index, path] of files.entries()) await writeFile(path, `Survey number ${index}`);
      await addDocuments(window, files);
      await expectReadyDocuments(window, files.length);
      await newMind(window, { title: true });
      for (const line of ["Survey", "First visit", "Next steps"]) {
        await window.keyboard.insertText(line);
        await window.keyboard.press("Enter");
      }
      for (const [key, id] of [
        ["/", "slash-menu"],
        ["@", "scope-picker"],
      ] as const) {
        await window.keyboard.type(key);
        const menu = window.getByTestId(id);
        await expect(menu).toBeVisible();
        const options = menu.getByRole("option");
        await expect(options.first()).toHaveAttribute("aria-selected", "true");
        await window.keyboard.press("ArrowUp");
        await expect(options.last()).toHaveAttribute("aria-selected", "true");
        await motionSettled(window);
        const folder = process.env.INCARNAMIND_SCREENSHOTS;
        if (folder) await window.screenshot({ path: join(folder, `${language}-${id}.png`) });
        expect.soft(await fits(menu), key).toBe(true);
        await setWindowSize(app, window, 900, 800);
        await expect.poll(() => fits(menu)).toBe(true);
        await setWindowSize(app, window, 900, 560);
        await motionSettled(window);
        expect.soft(await fits(menu), key).toBe(true);
        await window.keyboard.press("ArrowDown");
        await expect(options.first()).toHaveAttribute("aria-selected", "true");
        await window.keyboard.press("Escape");
        await expect(menu).toBeHidden();
        await window.keyboard.press("Backspace");
      }
    } finally {
      await app.close();
      await removeDataFolder(data);
      await removeDataFolder(sources);
    }
  });

  // protects=the paragraph type and Format can be read at a glance; fails_when=Format has only a symbol or one label crowds out the other.
  test(`the selected words have a named Format control alongside the paragraph type (${language})`, async () => {
    const data = await createDataFolder();
    const { app, window } = await launchApp(data);
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 900, 560);
      await newMind(window);
      const words = language === "en" ? "Survey findings" : "调研结果";
      await window.keyboard.insertText(words);
      await slideSelect(window, window.getByTestId("mind-editor").locator("p").first(), words);
      const menu = window.getByTestId("selection-menu");
      await expect(menu).toBeVisible();
      const format = menu.getByTestId("format-aa");
      await expect(format).toContainText(language === "en" ? "Format" : "格式");
      const type = menu.getByTestId("selection-turn-into");
      await motionSettled(window);
      const top = (item: Locator) => item.evaluate((el) => el.getBoundingClientRect().top);
      expect(Math.abs((await top(type)) - (await top(format)))).toBeLessThan(1);
      await format.hover();
      await format.click();
      await expect(window.getByTestId("format-menu")).toBeVisible();
    } finally {
      await app.close();
      await removeDataFolder(data);
    }
  });
}

import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createDataFolder, dismissChatSetup, launchApp, removeDataFolder } from "./app";

test("the app stops at level four and brings a larger saved zoom back when the window loads", async () => {
  const data = await createDataFolder();
  const { app, window } = await launchApp(data);
  try {
    await dismissChatSetup(window);
    await window.getByTestId("sidebar-home").click();
    await expect(window.getByTestId("home")).toBeVisible();
    const browserWindow = await app.browserWindow(window);
    await browserWindow.evaluate((win) => win.setContentSize(1280, 800));
    await expect.poll(() => window.evaluate(() => innerWidth)).toBe(1280);
    const id = await browserWindow.evaluate((win) => win.id);
    await app.evaluate(({ BrowserWindow, Menu }, windowId) => {
      const win = BrowserWindow.fromId(windowId);
      const increase = Menu.getApplicationMenu()?.getMenuItemById("view.zoomIn");
      if (!win || !increase) throw new Error("The app's zoom menu is unavailable.");
      for (let step = 0; step < 18; step++) increase.click(undefined, win, win.webContents);
    }, id);
    await expect
      .poll(() => browserWindow.evaluate((win) => win.webContents.getZoomLevel()))
      .toBe(4);
    await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThan(620);
    await window.waitForTimeout(500);
    const picture = await browserWindow.evaluate(async (win) => [
      ...(await win.webContents.capturePage()).toPNG(),
    ]);
    await writeFile(test.info().outputPath("zoom-limited.png"), Buffer.from(picture));
    await browserWindow.evaluate((win) => win.webContents.setZoomLevel(8));
    await window.reload();
    await expect
      .poll(() => browserWindow.evaluate((win) => win.webContents.getZoomLevel()))
      .toBe(4);
    await browserWindow.evaluate((win) => win.setContentSize(900, 640));
    await expect.poll(() => window.evaluate(() => innerWidth)).toBeGreaterThan(0);
    await app.evaluate(({ BrowserWindow, Menu }, windowId) => {
      const win = BrowserWindow.fromId(windowId);
      const decrease = Menu.getApplicationMenu()?.getMenuItemById("view.zoomOut");
      if (!win || !decrease) throw new Error("The app's zoom menu is unavailable.");
      decrease.click(undefined, win, win.webContents);
    }, id);
    await expect
      .poll(() => browserWindow.evaluate((win) => win.webContents.getZoomLevel()))
      .toBe(3.5);
  } finally {
    await app.close();
    await removeDataFolder(data);
  }
});

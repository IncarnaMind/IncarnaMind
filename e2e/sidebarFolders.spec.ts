import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import { allItem, fromAllItemMenu, openAll, openFromAll, sidebarFolder } from "./all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  linkFolderFromSidebar,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * The sidebar's Folders (#4169): one flat level under All, the Folder used last first, a Linked
 * folder marked. Pressing one shows All filtered to it, its line in the header with × to show
 * everything; its ⋯ renames it, shows a Linked folder in Finder, and deletes or unlinks it. New
 * Folder is the last row, and Move to… ends with New Folder too. By keyboard, in both languages.
 */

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

const rowNames = (window: Page) =>
  window.getByTestId("sidebar-folders").getByTestId("sidebar-folder-open");
const folderLine = (window: Page) => window.getByTestId("all-folder-line");

async function menuItemsOf(window: Page, row: Locator, menuId: string): Promise<string[]> {
  await row.hover();
  await row.locator('[data-testid$="-menu"]').click();
  const menu = window.getByTestId(menuId).filter({ visible: true });
  await expect(menu).toBeVisible();
  const ids = await menu
    .getByRole("menuitem")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-testid") ?? ""));
  await window.keyboard.press("Escape");
  return ids;
}

test("the Folders list under All, the one used last first; pressing one shows All filtered to it, × shows everything, and its ⋯ renames or deletes it", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate(async (core: CoreBridge) => {
      const clients = await core.createLibraryGroup({ name: "Clients", description: "" });
      await core.createMind({ title: "Harbour plan", folderId: clients.id });
      await core.createLibraryGroup({ name: "Research", description: "" });
    });
    await openAll(window);
    const section = window.getByTestId("sidebar-folders");
    await expect(section.getByRole("heading")).toHaveText("Folders");
    await expect(rowNames(window)).toHaveText(["Research", "Clients"], { timeout: 10_000 });
    await expect(section.getByTestId("sidebar-folder-new")).toHaveText("New Folder");

    // A Note opened from Clients makes Clients the Folder used last.
    await openFromAll(window, "Harbour plan");
    await expect(rowNames(window)).toHaveText(["Clients", "Research"]);

    const clients = sidebarFolder(window, "Clients");
    await clients.getByTestId("sidebar-folder-open").click();
    await expect(folderLine(window)).toContainText("Clients");
    await expect(allItem(window, "Harbour plan")).toBeVisible();
    await expect(clients.getByTestId("sidebar-folder-open")).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(window.getByTestId("sidebar-all")).not.toHaveAttribute("aria-current", "page");
    await folderLine(window).getByTestId("all-folder-clear").click();
    await expect(folderLine(window)).toHaveCount(0);
    await expect(window.getByTestId("sidebar-all")).toHaveAttribute("aria-current", "page");

    expect(await menuItemsOf(window, clients, "folder-actions")).toEqual([
      "folder.rename",
      "folder.delete",
    ]);

    // Right-clicking a sidebar Folder opens the same menu.
    await clients.click({ button: "right" });
    await expect(clients.getByTestId("folder-actions")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(clients.getByTestId("folder-actions")).toBeHidden();

    // All's Filter and sort lists every Folder.
    await window.getByTestId("all-filter-button").click();
    await expect(window.getByTestId("all-filter-folder")).toHaveText(["Clients", "Research"]);
    await window.keyboard.press("Escape");

    // By keyboard: ↓ from All reaches the Folders, Enter shows one, F2 renames it.
    await window.getByTestId("sidebar-all").focus();
    await window.keyboard.press("ArrowDown");
    await expect(clients.getByTestId("sidebar-folder-open")).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(folderLine(window)).toContainText("Clients");
    await clients.getByTestId("sidebar-folder-open").focus();
    await window.keyboard.press("F2");
    await window.keyboard.press("ControlOrMeta+a");
    await window.keyboard.type("Clients 2026");
    await window.keyboard.press("Enter");
    await expect(rowNames(window)).toHaveText(["Clients 2026", "Research"]);
    await expect(folderLine(window)).toContainText("Clients 2026");

    // Delete, from its ⋯, takes it from the list.
    const research = sidebarFolder(window, "Research");
    await research.hover();
    await research.locator('[data-testid$="-menu"]').click();
    await window
      .getByTestId("folder-actions")
      .filter({ visible: true })
      .getByTestId("folder.delete")
      .click();
    await expect(rowNames(window)).toHaveText(["Clients 2026"]);
  } finally {
    await app.close();
  }
});

test("New Folder, the last row, shows the new Folder in All with its name to type, and the list takes it", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await openAll(window);
    await window.getByTestId("sidebar-folder-new").click();
    const field = window.getByTestId("folder-rename-field");
    await expect(field).toBeFocused();
    await window.keyboard.press("ControlOrMeta+a");
    await window.keyboard.type("Carriers");
    await window.keyboard.press("Enter");
    await expect(folderLine(window)).toContainText("Carriers");
    await expect(rowNames(window)).toContainText(["Carriers"]);
    await expect(
      sidebarFolder(window, "Carriers").getByTestId("sidebar-folder-open"),
    ).toHaveAttribute("aria-current", "page");
  } finally {
    await app.close();
  }
});

test("a Linked folder is listed and marked; its ⋯ renames it, shows it in Finder and unlinks it, and never deletes it", async () => {
  const folder = join(sources, "Rates");
  await mkdir(folder);
  await writeFile(join(folder, "Tariffs.txt"), "Cold-chain rates for the harbour.\n");
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await linkFolderFromSidebar(app, window, folder);
    await openAll(window);
    const row = sidebarFolder(window, "Rates");
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row.getByTestId("folder-bound")).toBeVisible();
    const ids = await menuItemsOf(window, row, "folder-actions");
    expect(ids).toContain("folder.rename");
    expect(ids).toContain("linkedFolder.reveal");
    expect(ids).toContain("linkedFolder.unlink");
    expect(ids).not.toContain("folder.delete");
    await row.getByTestId("sidebar-folder-open").click();
    await expect(folderLine(window)).toContainText("Rates");
    await expect(allItem(window, /Tariffs/, false)).toBeVisible({ timeout: 15_000 });
  } finally {
    await app.close();
  }
});

test("in Chinese the Folders are 文件夹, and Move to… ends with 新建文件夹, which makes a Folder, moves the Note in and asks its name", async () => {
  const t = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await setLanguage(window, "zh-CN");
    await (await coreOf(window)).evaluate(async (core: CoreBridge) => {
      await core.createLibraryGroup({ name: "财务", description: "" });
      await core.createMind({ title: "港口计划" });
    });
    await openAll(window);
    const section = window.getByTestId("sidebar-folders");
    await expect(section.getByRole("heading")).toHaveText("文件夹");
    await expect(section.getByTestId("sidebar-folder-new")).toHaveText(t("menu.newFolder"));
    await expect(rowNames(window)).toHaveText(["财务"], { timeout: 10_000 });

    await fromAllItemMenu(window, allItem(window, "港口计划"), "mind.moveTo");
    const options = window.getByTestId("move-to-picker").getByTestId("move-to-option");
    await expect(options.last()).toHaveText(t("menu.newFolder"));
    await options.last().click();
    const field = window.getByTestId("folder-rename-field");
    await expect(field).toBeFocused();
    await window.keyboard.press("ControlOrMeta+a");
    await window.keyboard.type("港口");
    await window.keyboard.press("Enter");
    await expect(folderLine(window)).toContainText("港口");
    await expect(allItem(window, "港口计划")).toBeVisible();
    await expect(rowNames(window)).toContainText(["港口"]);
  } finally {
    await app.close();
  }
});

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { documentInAll } from "./all";
import {
  addDocuments,
  confirmLink,
  createDataFolder,
  dismissChatSetup,
  interceptOpenDialog,
  launchApp,
  linkedFolderRow,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/**
 * After linking a folder, the window shows where it is (#763): linking makes its Folder (#3613),
 * and All shows that Folder, its files in it, sub-folders' too.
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

const WORDS = {
  en: { name: "contracts" },
  "zh-CN": { name: "contracts" },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`a folder just linked reveals the sidebar, and All shows its Folder with its files (${language})`, async () => {
    test.setTimeout(120_000);
    const words = WORDS[language];
    const linked = join(sources, words.name);
    await mkdir(join(linked, "2026"), { recursive: true });
    await writeFile(join(linked, "Lease.txt"), "The lease term is five years.\n");
    await writeFile(join(linked, "2026", "Renewal.txt"), "The renewal term is two years.\n");
    await writeFile(join(sources, "Own.txt"), "A file of my own.\n");
    const { app, window } = await launchApp(dataDir, { home: sources });
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await addDocuments(window, [join(sources, "Own.txt")]);
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.createLibraryGroup({ name: "Mine", description: "" });
    });
    await expect(window.locator("[data-linked-folder-id]")).toHaveCount(0);
    await window.getByTestId("sidebar-toggle").click();
    const panel = window.getByTestId("sidebar-panel");
    await expect(panel).toHaveAttribute("data-hidden", "true");

    await interceptOpenDialog(app, linked);
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type(language === "en" ? "Link a folder" : "关联文件夹");
    await window.keyboard.press("Enter");
    const dialog = window.getByTestId("link-folder-dialog");
    await expect(dialog.getByTestId("link-folder-files")).toBeVisible();
    await confirmLink(dialog);

    await expect(panel).not.toHaveAttribute("data-hidden", "true");
    // All shows its Folder, its files in it, from its top and its sub-folder, and none of the rest.
    const line = linkedFolderRow(window, words.name);
    await expect(line).toBeVisible();
    await expect(documentInAll(window, /^(Lease|Renewal)/)).toHaveCount(2);
    await expect(documentInAll(window, "Own")).toHaveCount(0);
    await app.close();
  });
}

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  confirmLink,
  createDataFolder,
  interceptOpenDialog,
  launchApp,
  openExample,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/**
 * A folder linked on the first open shows where it is at once (#763): linking one makes its
 * Folder (#3613), and All shows it, empty or still being read. A folder with nothing IncarnaMind
 * can read says so at its line's end, and where its items would be says why; a file added to it
 * later is read, and both go.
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
  en: {
    empty: "Nothing to read yet",
    notice: "No files IncarnaMind can read in “contracts” yet. New ones are read as they arrive.",
    scanNotice: "No files IncarnaMind can read in “scans” yet. New ones are read as they arrive.",
  },
  "zh-CN": {
    empty: "还没有可读取的文件",
    notice: "“contracts”里还没有 IncarnaMind 能读取的文件。之后放进去的文件会自动读取。",
    scanNotice: "“scans”里还没有 IncarnaMind 能读取的文件。之后放进去的文件会自动读取。",
  },
} as const;

/** The names of every Document the core has, through the bridge. */
const documentNames = (window: Page) =>
  window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await core.listDocuments()).map((each) => each.name);
  });

/** All's line for the Linked folder's Folder, once All shows it. */
const folderLine = (window: Page, name: string) =>
  window.getByTestId("all-folder-line").filter({ hasText: name });

/** Links `folder` from the example's own line, Add your own files; All then shows its Folder. */
async function linkFromExample(app: ElectronApplication, window: Page, folder: string) {
  const line = window.getByTestId("example-line");
  await expect(line).toBeVisible();
  await interceptOpenDialog(app, folder);
  await line.getByTestId("example-add-own").click();
  await window.getByTestId("example-add-link-folder").click();
  const dialog = window.getByTestId("link-folder-dialog");
  await expect(dialog.getByTestId("link-folder-files")).toBeVisible({ timeout: 15_000 });
  await confirmLink(dialog);
  await expect(window.getByTestId("all-page")).toBeVisible();
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a folder with nothing to read, linked on the first open, shows its Folder in All and says why (${language})`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const folder = join(sources, "contracts");
    await mkdir(folder, { recursive: true });
    const { app, window } = await launchApp(dataDir, { examples: true });
    await openExample(window);
    await setWindowSize(app, window, 900, 700);
    await setLanguage(window, language);
    await linkFromExample(app, window, folder);

    // All shows its Folder, and only its own: the example's stays with the example's Note.
    const line = folderLine(window, "contracts");
    await expect(line).toBeVisible();
    await expect(window.getByTestId("all-folder-line")).toHaveCount(1);

    // Its end says its state, its tooltip names the kinds it reads, and where its items would be
    // says why.
    const status = line.getByTestId("folder-status");
    await expect(status).toHaveAttribute("data-state", "empty", { timeout: 15_000 });
    await expect(status).toHaveText(new RegExp(`^${words.empty}`));
    await expect(status).toHaveAttribute("title", /PDF/);
    const notice = window.getByTestId("linked-folder-nothing-to-read");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText(words.notice);

    // A file added there later is read: the notice and the state go.
    await writeFile(join(folder, "Lease.txt"), "The lease term is five years.\n");
    await expect(notice).toHaveCount(0, { timeout: 30_000 });
    await expect(status).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => documentNames(window)).toContain("Lease");
    await expect(line).toBeVisible();
    await app.close();
  });
}

test("a folder holding only files IncarnaMind can't read says so in All, in English and Chinese", async () => {
  test.setTimeout(180_000);
  const folder = join(sources, "scans");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "Old scan.wps"), "Not a format IncarnaMind reads.\n");
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await setWindowSize(app, window, 900, 700);
  await setLanguage(window, "en");
  await linkFromExample(app, window, folder);

  const line = folderLine(window, "scans");
  await expect(line).toBeVisible();
  const status = line.getByTestId("folder-status");
  await expect(status).toHaveAttribute("data-state", "empty", { timeout: 15_000 });
  await expect(status).toHaveText(new RegExp(`^${WORDS.en.empty}`));
  const notice = window.getByTestId("linked-folder-nothing-to-read");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveText(WORDS.en.scanNotice);

  await setLanguage(window, "zh-CN");
  await expect(status).toHaveText(new RegExp(`^${WORDS["zh-CN"].empty}`));
  await expect(notice).toHaveText(WORDS["zh-CN"].scanNotice);
  await expect(line).toBeVisible();
  await app.close();
});

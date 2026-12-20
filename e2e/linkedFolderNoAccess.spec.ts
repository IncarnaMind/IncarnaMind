import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { allPage, documentsInAll, openAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  interceptShowItemInFolder,
  launchApp,
  linkedFolderRow,
  linkFolderFromSidebar,
  motionSettled,
  openLinkedFolder,
  pathsShown,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * A Linked folder IncarnaMind isn't allowed to read (its own permissions here: the system's own
 * privacy rule can't be set up on a test machine) says so on its page, with Show in Finder, and on
 * All while All has nothing else; folders inside it it may not read get one quiet line. Each clears
 * as the app comes back to the front once it may read them, and nothing it read is lost.
 */

test.skip(process.platform === "win32", "Folder permissions are set with chmod.");

let dataDir: string;
let sources: string;
const locked: string[] = [];
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  for (const folder of locked.splice(0)) await chmod(folder, 0o755).catch(() => undefined);
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function writeTree(root: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

const lock = async (folder: string) => {
  locked.push(folder);
  await chmod(folder, 0o000);
};

/** As the User coming back from Settings or Finder: the app comes to the front again. */
const backToTheApp = (app: ElectronApplication) => app.evaluate(({ app }) => app.emit("activate"));

async function still(window: Page, name: string) {
  await motionSettled(window);
  await test.info().attach(name, { body: await window.screenshot(), contentType: "image/png" });
}

/** Stills at 1440 and 900, in English and Chinese, after `zh` checks the Chinese words. */
async function stills(
  app: ElectronApplication,
  window: Page,
  name: string,
  zh: () => Promise<void>,
) {
  await still(window, `${name}-1440-en`);
  await setWindowSize(app, window, 900, 760);
  await still(window, `${name}-900-en`);
  await setLanguage(window, "zh-CN");
  await zh();
  await still(window, `${name}-900-zh-CN`);
  await setWindowSize(app, window, 1440, 900);
  await still(window, `${name}-1440-zh-CN`);
  await setLanguage(window, "en");
}

test("a Linked folder IncarnaMind may not read says so on its page with Show in Finder, folders inside it it may not read get one quiet line, and each clears once it may, its Documents kept", async () => {
  const ledgers = join(sources, "Ledgers");
  await writeTree(ledgers, {
    "Summary.md": "# Summary\n\nThe year closed with a surplus.\n",
    "Bank/Statement.md": "# Statement\n\nThe March balance.\n",
    "Payroll/Salaries.md": "# Salaries\n\nPaid monthly.\n",
  });
  const { app, window } = await launchApp(dataDir);
  try {
    await interceptShowItemInFolder(app);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await linkFolderFromSidebar(app, window, ledgers);
    await openLinkedFolder(window, "Ledgers");
    const page = allPage(window);
    await expect(documentsInAll(window)).toHaveCount(3, { timeout: 30_000 });
    // Read before a folder closes: one closed while its file is being read stays to be read, and
    // the folder's line says so.
    await expectReadyDocuments(window, 3);

    // Two folders inside it closed: one quiet line, the first named, nothing else changes.
    const inside = page.getByTestId("linked-folder-unreadable-folders");
    await lock(join(ledgers, "Payroll"));
    await lock(join(ledgers, "Bank"));
    await backToTheApp(app);
    await expect(inside).toHaveText(
      "IncarnaMind isn’t allowed to read 2 folders in this folder, “Bank” among them.",
      { timeout: 15_000 },
    );
    await expect(linkedFolderRow(window, "Ledgers").getByTestId("folder-status")).toHaveCount(0);
    await expect(documentsInAll(window)).toHaveCount(3);
    await stills(app, window, "subfolders", async () => {
      await expect(inside).toHaveText("IncarnaMind 无权读取其中的 2 个文件夹，包括“Bank”。");
    });
    await chmod(join(ledgers, "Bank"), 0o755);
    await chmod(join(ledgers, "Payroll"), 0o755);
    await writeFile(join(ledgers, "Bank", "April.md"), "# April\n\nThe April balance.\n");
    await writeFile(join(ledgers, "Payroll", "Bonus.md"), "# Bonus\n\nPaid in May.\n");
    await backToTheApp(app);
    await expect(inside).toHaveCount(0, { timeout: 15_000 });
    await expect(documentsInAll(window)).toHaveCount(5, { timeout: 15_000 });
    await expectReadyDocuments(window, 5);

    // The folder itself closed: No access on its line, why on its page with Show in Finder, its
    // Documents kept.
    await lock(ledgers);
    await backToTheApp(app);
    const status = linkedFolderRow(window, "Ledgers").getByTestId("folder-status");
    await expect(status).toHaveText("No access", { timeout: 15_000 });
    const notice = page.getByTestId("linked-folder-no-access");
    const show = page.getByTestId("linked-folder-no-access-show");
    await expect(notice).toContainText("IncarnaMind isn’t allowed to read “Ledgers”.");
    await expect(show).toHaveText(
      process.platform === "darwin" ? "Show in Finder" : "Show in folder",
    );
    await expect(page.getByTestId("linked-folder-no-access-settings")).toHaveCount(0);
    await expect(documentsInAll(window)).toHaveCount(5);
    await stills(app, window, "folder-no-access", async () => {
      await expect(status).toHaveText("无权访问");
      await expect(notice).toContainText("IncarnaMind 无权读取“Ledgers”。");
    });
    await pointAndClick(window, show);
    await expect.poll(() => pathsShown(app)).toEqual([ledgers]);

    // Readable again: it clears as the app comes back to the front, nothing re-read lost.
    await chmod(ledgers, 0o755);
    await backToTheApp(app);
    await expect(notice).toHaveCount(0, { timeout: 15_000 });
    await expect(status).toHaveCount(0, { timeout: 15_000 });
    await expect(documentsInAll(window)).toHaveCount(5);
  } finally {
    await app.close();
  }
});

test("All with nothing else in it says which Linked folder IncarnaMind may not read, and clears once it may", async () => {
  const notes = join(sources, "Field notes");
  await writeTree(notes, { "notes.xyz": "not a kind IncarnaMind reads\n" });
  const { app, window } = await launchApp(dataDir);
  try {
    await interceptShowItemInFolder(app);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await linkFolderFromSidebar(app, window, notes);
    await lock(notes);
    await backToTheApp(app);
    const page = await openAll(window);
    const clear = page.getByTestId("all-folder-clear");
    if (await clear.isVisible()) await clear.click();
    const notice = page.getByTestId("linked-folder-no-access");
    await expect(notice).toContainText("IncarnaMind isn’t allowed to read “Field notes”.", {
      timeout: 15_000,
    });
    await expect(page.getByTestId("all-empty")).toHaveCount(0);
    await stills(app, window, "all-no-access", async () => {
      await expect(notice).toContainText("IncarnaMind 无权读取“Field notes”。");
    });

    await chmod(notes, 0o755);
    await backToTheApp(app);
    await expect(notice).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId("all-empty")).toBeVisible();
  } finally {
    await app.close();
  }
});

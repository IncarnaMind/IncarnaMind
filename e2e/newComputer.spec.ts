import { cp, mkdir, realpath, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { expectDocumentCount, expectDocumentFileStatus, openDocumentFromAll } from "./all";
import {
  addDocuments,
  confirmLink,
  createDataFolder,
  dismissChatSetup,
  interceptOpenDialog,
  launchApp,
  linkFolderFromSidebar,
  openLinkedFolder,
  pointAndClick,
  previewLink,
  removeDataFolder,
} from "./app";

/*
 * The app opened on another computer, or while a drive isn't connected (#5078): a file added on its
 * own and a Linked folder are found again as what they were, and a folder that is suddenly empty
 * counts as out of reach until the User says otherwise.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await Promise.all([dataDir, sources].map(removeDataFolder));
});

const PAPERS = {
  "Tides.md": "Spring tides come twice a month.\n",
  "Silt.md": "The river builds a fan of silt.\n",
};

async function writeFiles(folder: string, files: Record<string, string>): Promise<void> {
  await mkdir(folder, { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
}

const documentIds = (window: Page) =>
  window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listDocuments()).map((each) => each.id).sort();
  });

// protects=on a new computer a file added on its own is located from its page, and Link a folder… knows a Linked folder that moved, each the Document it was (#5078); fails_when=the viewer offers nothing, or the dialog links a second copy.
test("on a new computer, Locate file… and Link a folder… find what was there as what it was", async () => {
  const old = join(sources, "Old computer");
  await writeFiles(old, { "Lease.md": "Rent is due monthly.\n" });
  await writeFiles(join(old, "Papers"), PAPERS);
  const first = await launchApp(dataDir);
  await dismissChatSetup(first.window);
  await addDocuments(first.window, [join(old, "Lease.md")]);
  await linkFolderFromSidebar(first.app, first.window, join(old, "Papers"));
  await expectDocumentCount(first.window, 3);
  const before = await documentIds(first.window);
  await first.app.close();

  const now = join(sources, "New computer");
  await rename(old, now);
  const { app, window } = await launchApp(dataDir);
  await expectDocumentFileStatus(window, "Lease", "unavailable", { timeout: 15_000 });
  await openDocumentFromAll(window, "Lease");
  await interceptOpenDialog(app, join(now, "Lease.md"));
  await window.getByTestId("viewer-locate-file").click();
  await expect(window.getByTestId("viewer-text")).toContainText("Rent is due monthly.");

  const dialog = await previewLink(app, window, join(now, "Papers"));
  await expect(dialog.getByRole("heading")).toHaveText("This is your Linked folder “Papers”");
  await expect(dialog.getByTestId("link-folder-confirm")).toHaveText("Locate folder");
  await screenshot(window, "link-dialog-moved");
  await confirmLink(dialog);
  await expectDocumentFileStatus(window, "Tides", "available", { timeout: 15_000 });
  expect(await documentIds(window)).toEqual(before);
  await app.close();
});

// protects=a drive that isn't connected but leaves its empty folder is said to be out of reach, with the User's word that it is really empty (#5078); fails_when=its files are shown as missing at once, or the User can't say so.
test("a Linked folder that is suddenly empty asks whether its drive is connected", async () => {
  const drive = join(sources, "Drive");
  await writeFiles(drive, PAPERS);
  const first = await launchApp(dataDir);
  await dismissChatSetup(first.window);
  await linkFolderFromSidebar(first.app, first.window, drive);
  await expectDocumentCount(first.window, 2);
  await first.app.close();

  await rename(drive, join(sources, "Drive, unplugged"));
  await mkdir(drive);
  const { app, window } = await launchApp(dataDir);
  await openLinkedFolder(window, "Drive");
  const line = window.getByTestId("linked-folder-emptied");
  await expect(line).toContainText("“Drive” has nothing in it now. Is its drive connected?");
  await expectDocumentFileStatus(window, "Tides", "unavailable");
  await screenshot(window, "linked-folder-emptied");

  await line.getByTestId("linked-folder-emptied-confirm").click();
  await expect(line).toHaveCount(0);
  await expectDocumentFileStatus(window, "Tides", "missing", { timeout: 15_000 });
  // Its files are back after all: they are what they were.
  await cp(join(sources, "Drive, unplugged"), drive, { recursive: true });
  await expectDocumentFileStatus(window, "Tides", "available", { timeout: 15_000 });
  await expectDocumentCount(window, 2);
  const kept = await documentIds(window);
  await app.close();

  // Moved somewhere else: Locate folder… on the same line finds the files, each the one it was.
  await rename(drive, join(sources, "Drive, moved"));
  await mkdir(drive);
  const again = await launchApp(dataDir);
  await openLinkedFolder(again.window, "Drive");
  await interceptOpenDialog(again.app, join(sources, "Drive, moved"));
  await pointAndClick(again.window, again.window.getByTestId("linked-folder-emptied-locate"));
  await expect(again.window.getByTestId("linked-folder-emptied")).toHaveCount(0);
  await expectDocumentFileStatus(again.window, "Tides", "available", { timeout: 15_000 });
  expect(await documentIds(again.window)).toEqual(kept);

  // Moved while IncarnaMind is open: a Document's own page offers the same.
  await rename(join(sources, "Drive, moved"), join(sources, "Drive, moved again"));
  await expectDocumentFileStatus(again.window, "Tides", "unavailable", { timeout: 15_000 });
  await openDocumentFromAll(again.window, "Tides");
  await interceptOpenDialog(again.app, join(sources, "Drive, moved again"));
  await pointAndClick(again.window, again.window.getByTestId("viewer-locate-folder"));
  await expect(again.window.getByTestId("viewer-text")).toContainText("Spring tides");
  expect(await documentIds(again.window)).toEqual(kept);
  await again.app.close();
});

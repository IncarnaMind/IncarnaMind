import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openFolderInAll, searchAll } from "./all";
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

async function watchNoMatchesDuringLink(window: Page): Promise<void> {
  await window.evaluate(() => {
    const bag = { sawNoMatches: false, sawReading: false };
    (globalThis as unknown as { __walkWatch?: typeof bag }).__walkWatch = bag;
    const sample = () => {
      if (document.querySelector('[data-testid="all-no-matches"]')) bag.sawNoMatches = true;
      if (document.querySelector('[data-testid="linked-folder-reading"]')) bag.sawReading = true;
    };
    sample();
    const observer = new MutationObserver(sample);
    observer.observe(document.body, { childList: true, subtree: true });
    (globalThis as unknown as { __walkWatchStop?: () => void }).__walkWatchStop = () =>
      observer.disconnect();
  });
}

async function readNoMatchesWatch(
  window: Page,
): Promise<{ sawNoMatches: boolean; sawReading: boolean }> {
  return window.evaluate(() => {
    const g = globalThis as unknown as {
      __walkWatch?: { sawNoMatches: boolean; sawReading: boolean };
      __walkWatchStop?: () => void;
    };
    g.__walkWatchStop?.();
    return g.__walkWatch ?? { sawNoMatches: false, sawReading: false };
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`linking a folder never flashes "No matching items" while reading, handles pause, search during reading, and empty folders (${language})`, async () => {
    test.setTimeout(180_000);
    const folder = join(sources, "Harbour Notes");
    await mkdir(folder, { recursive: true });
    for (let i = 1; i <= 4; i++) {
      await writeFile(
        join(folder, `Report ${i}.md`),
        `# Report ${i}\n\n${`Harbour tide readings for station ${i} were verified in autumn. `.repeat(60)}\n`,
      );
    }
    const emptyFolder = join(sources, "Empty Folder");
    await mkdir(emptyFolder, { recursive: true });

    const { app, window } = await launchApp(dataDir, { examples: true });
    await openExample(window);
    await setWindowSize(app, window, 1280, 800);
    await setLanguage(window, language);

    // Link a folder from the example line and record every DOM mutation while All opens and reads.
    const line = window.getByTestId("example-line");
    await expect(line).toBeVisible();
    await interceptOpenDialog(app, folder);
    await line.getByTestId("example-add-own").click();
    await window.getByTestId("example-add-link-folder").click();
    const dialog = window.getByTestId("link-folder-dialog");
    await expect(dialog.getByTestId("link-folder-files")).toBeVisible({ timeout: 15_000 });

    await watchNoMatchesDuringLink(window);
    await confirmLink(dialog);
    await expect(window.getByTestId("all-page")).toBeVisible();
    await expect(window.getByTestId("all-folder-line")).toContainText("Harbour Notes", {
      timeout: 15_000,
    });
    await expect
      .poll(
        async () =>
          window.evaluate(async () => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await bridge.listDocuments()).filter(
              (each) => each.name.startsWith("Report ") && each.status === "ready",
            ).length;
          }),
        { timeout: 45_000 },
      )
      .toBe(4);
    await expect(window.getByTestId("all-folder-line").getByTestId("folder-status")).toHaveCount(
      0,
      { timeout: 15_000 },
    );

    const watched = await readNoMatchesWatch(window);
    expect(watched.sawNoMatches, "all-no-matches must never appear while reading").toBe(false);

    // Paused folder with 0 files shown displays the paused notice instead of "No matching items".
    const emptyLinkedId = await window.evaluate(async (path) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const linked = await bridge.addLinkedFolder(path);
      await bridge.setLinkedFolderPaused(linked.id, true);
      return linked.id;
    }, emptyFolder);
    await openFolderInAll(window, "Empty Folder");
    await expect(window.getByTestId("linked-folder-paused")).toBeVisible({ timeout: 15_000 });
    await expect(window.getByTestId("all-no-matches")).toHaveCount(0);

    // A search typed while paused (matching nothing) still shows "No matching items" with Clear filter.
    await searchAll(window, "zzznomatch999");
    await expect(window.getByTestId("all-no-matches")).toBeVisible({ timeout: 10_000 });
    await window.getByTestId("all-clear-all").click();

    // Resuming an empty folder with 0 supported files keeps NothingToRead.
    await openFolderInAll(window, "Empty Folder");
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setLinkedFolderPaused(id, false);
    }, emptyLinkedId);
    await expect(window.getByTestId("linked-folder-nothing-to-read")).toBeVisible({
      timeout: 15_000,
    });
    await expect(window.getByTestId("all-no-matches")).toHaveCount(0);

    await app.close();
  });
}

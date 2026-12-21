import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { allItem, expectDocumentFileStatus, openAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

let dataDir: string;
let home: string;
let sources: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  sources = await createDataFolder();
});

test.afterEach(async () => {
  for (const folder of [dataDir, home, sources]) await removeDataFolder(folder);
});

test("files deleted or moved before they are read leave no Reading line", async () => {
  test.setTimeout(120_000);
  const going = join(sources, "Going away.md");
  const moving = join(sources, "Moved away.md");
  await writeFile(going, "# Going away\n\nThis file is deleted while it waits to be read.\n");
  await writeFile(moving, "# Moved away\n\nThis file is moved while it waits to be read.\n");
  const { app, window } = await launchApp(dataDir, { home, holdReading: true });
  try {
    await setWindowSize(app, window, 1100, 800);
    await dismissChatSetup(window);
    await window.evaluate(
      (files) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addDocuments(files),
      [going, moving],
    );
    const line = window.getByTestId("processing-status");
    await expect(line).toHaveAttribute(
      "title",
      translate("en", "status.processing.other", { count: 2 }),
    );

    await rm(going);
    await mkdir(join(sources, "elsewhere"));
    await rename(moving, join(sources, "elsewhere", "Moved away.md"));
    await app.evaluate(() => {
      (globalThis as { incarnamindReading?: { release(): void } }).incarnamindReading?.release();
    });
    await expectDocumentFileStatus(window, "Going away", "missing", { timeout: 30_000 });
    await expectDocumentFileStatus(window, "Moved away", "missing", { timeout: 30_000 });

    await openAll(window);
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const name of ["Going away", "Moved away"]) {
        await expect(allItem(window, name)).toContainText(
          translate(language, "documents.fileShort.missing"),
        );
      }
      await expect(line).toBeHidden();
    }
  } finally {
    await app.close();
  }
});

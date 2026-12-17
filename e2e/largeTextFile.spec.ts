import { truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { documentInAll, openAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  linkFolderFromSidebar,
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

test("a text file over 150 MB in a Linked folder fails with its limit and a way on, and the rest is read", async () => {
  test.setTimeout(180_000);
  // Sparse after its first line: 150 MB and a byte on disk, with little written.
  const huge = join(sources, "Export.txt");
  await writeFile(huge, "Tide gauges were read hourly.\n");
  await truncate(huge, 150 * 1024 * 1024 + 1);
  await writeFile(join(sources, "Plan.md"), "# Plan\n\nTide gauges are read hourly.\n");
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await linkFolderFromSidebar(app, window, sources);

    await openAll(window);
    const refused = documentInAll(window, "Export");
    await expect(refused).toHaveAttribute("data-status", "failed", { timeout: 60_000 });
    await expect(documentInAll(window, "Plan")).toHaveAttribute("data-status", "ready", {
      timeout: 60_000,
    });
    const viewer = window.getByTestId("viewer");
    const status = refused.getByTestId("document-status");
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      await openAll(window);
      const limit = translate(language, "units.mb", { size: 150 });
      await expect(status.locator(".sr-only")).toHaveText(
        translate(language, "documents.status.failed", {
          reason: translate(language, "documents.failure.tooLargeLimit", { limit }),
        }),
      );
      await refused.getByTestId("all-open").click();
      await expect(viewer.getByRole("alert")).toContainText(
        translate(language, "library.fix.tooLargeLimit", { limit }),
        { timeout: 30_000 },
      );
      await expect(viewer.getByTestId("viewer-fix-open")).toHaveText(
        translate(language, "library.fix.open"),
      );
      await test.info().attach(`too-large-text-${language}`, {
        body: await window.screenshot(),
        contentType: "image/png",
      });
    }
  } finally {
    await app.close();
  }
});

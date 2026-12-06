import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { allPage, documentsInAll, openAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  removeDataFolder,
  setWindowSize,
} from "./app";

/*
 * Twenty Documents renamed in a row in the Library, each by F2, all land and are still there
 * when the app opens again: on Node 26, every write from about the eighth rename failed (#1289).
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

const COUNT = 20;

const rowNamed = (window: Page, name: string) =>
  documentsInAll(window).filter({
    has: window.getByTestId("all-open").getByText(name, { exact: true }),
  });

test("renaming 20 Documents in a row: each lands, and they keep their names", async () => {
  test.setTimeout(120_000);
  const paths = await Promise.all(
    Array.from({ length: COUNT }, async (_, index) => {
      const path = join(sources, `report-${index + 1}.txt`);
      await writeFile(path, `Report ${index + 1}. The harbour handled ${index * 7} tonnes.\n`);
      return path;
    }),
  );
  const first = await launchApp(dataDir);
  await setWindowSize(first.app, first.window, 1440, 900);
  await dismissChatSetup(first.window);
  await addDocuments(first.window, paths);
  await openAll(first.window);
  await expect(documentsInAll(first.window)).toHaveCount(COUNT);

  for (let index = 1; index <= COUNT; index++) {
    const row = rowNamed(first.window, `report-${index}`);
    await row.getByTestId("all-open").focus();
    await first.window.keyboard.press("F2");
    await allPage(first.window)
      .getByRole("textbox", { name: `New name for report-${index}`, exact: true })
      .fill(`Harbour report ${index}`);
    await first.window.keyboard.press("Enter");
    await expect(rowNamed(first.window, `Harbour report ${index}`)).toHaveCount(1);
  }
  await expect(first.window.getByTestId("error-notice")).toHaveCount(0);
  await first.app.close();

  const again = await launchApp(dataDir);
  try {
    await setWindowSize(again.app, again.window, 1440, 900);
    await openAll(again.window);
    const names = documentsInAll(again.window).getByTestId("all-open");
    await expect(names).toHaveCount(COUNT);
    expect((await names.allInnerTexts()).sort()).toEqual(
      Array.from({ length: COUNT }, (_, index) => `Harbour report ${index + 1}`).sort(),
    );
  } finally {
    await again.app.close();
  }
});

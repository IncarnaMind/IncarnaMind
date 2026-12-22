import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { documentsInAll, openAll, showAllAs } from "./all";
import {
  controlReads,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

/*
 * A change made from an item in All shows at once (#231) and lands a round trip after the key, and
 * the focus goes on from the row only if the User hasn't put it somewhere else meanwhile (#1741):
 * ⌘⌫ hands it to the next item, and Move to… leaves it on the item, now in its Folder. Each core
 * call is held, so the User clicks the search before it lands, at a person's pace; then, held
 * again with nothing else focused, the focus goes on as before.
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

const NAMES = ["Budget", "Ledger", "Survey", "Minutes"];

/** Four loose Documents and an empty Folder, Archive, in All's list. */
async function openSeededAll(app: ElectronApplication, window: Page): Promise<void> {
  await setWindowSize(app, window, 1200, 800);
  await dismissChatSetup(window);
  const paths = NAMES.map((name) => join(sources, `${name}.txt`));
  for (const [at, name] of NAMES.entries()) {
    await writeFile(paths[at] as string, `${name}: the harbour project's figures.\n`);
  }
  await (await coreOf(window)).evaluate(async (core: CoreBridge, input) => {
    await core.createLibraryGroup({ name: "Archive", description: "" });
    await core.addDocuments(input);
  }, paths);
  await openAll(window);
  await showAllAs(window, "list");
  await expect(documentsInAll(window)).toHaveCount(NAMES.length);
}

const rowNamed = (window: Page, name: string): Locator =>
  documentsInAll(window).filter({
    has: window.getByTestId("all-open").getByText(name, { exact: true }),
  });

/** Clicks All's Search, as a person moves on while a change lands; returns its field. */
async function clickSearch(window: Page): Promise<Locator> {
  await pointAndClick(window, window.getByTestId("all-search-button"));
  const field = window.getByTestId("all-search");
  await expect(field).toBeFocused();
  return field;
}

/** The names of the Documents, top to bottom, as the page shows them: two at least. */
async function looseNames(window: Page): Promise<[string, string, ...string[]]> {
  const [first, second, ...rest] = await documentsInAll(window)
    .getByTestId("all-open")
    .allTextContents();
  if (first === undefined || second === undefined) {
    throw new Error("Fewer than two loose Documents show.");
  }
  return [first, second, ...rest];
}

test("⌘⌫ on an item in All leaves the focus where the User put it while the delete landed, and otherwise hands it to the next item", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await openSeededAll(app, window);
    const undoLine = window.getByTestId("undo-line");

    const [first] = await looseNames(window);
    await controlReads(app, "core:deleteDocuments", { hold: 1 });
    await rowNamed(window, first).getByTestId("all-open").focus();
    await window.keyboard.press("ControlOrMeta+Backspace");
    const search = await clickSearch(window);
    // Held, the delete hasn't landed, and the row is gone already (#231).
    await expect(rowNamed(window, first)).toHaveCount(0);
    await expect(search).toBeFocused();
    await controlReads(app, "core:deleteDocuments", { settle: "resolve" });
    await expect(undoLine).toContainText(`Moved “${first}” to Recently deleted`);
    await expect(rowNamed(window, first)).toHaveCount(0);
    await expect(search).toBeFocused();

    const [next, after] = await looseNames(window);
    await controlReads(app, "core:deleteDocuments", { hold: 1 });
    await rowNamed(window, next).getByTestId("all-open").focus();
    await window.keyboard.press("ControlOrMeta+Backspace");
    await expect(rowNamed(window, next)).toHaveCount(0);
    await expect(rowNamed(window, after).getByTestId("all-open")).toBeFocused();
    await controlReads(app, "core:deleteDocuments", { settle: "resolve" });
    await expect(undoLine).toContainText(`Moved “${next}” to Recently deleted`);
    await expect(rowNamed(window, next)).toHaveCount(0);
    await expect(rowNamed(window, after).getByTestId("all-open")).toBeFocused();
  } finally {
    await app.close();
  }
});

test("Move to… from an item in All leaves the focus where the User put it while the move landed, and otherwise keeps it on the item, now in its Folder", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await openSeededAll(app, window);
    const undoLine = window.getByTestId("undo-line");
    const picker = window.getByTestId("move-to-picker");
    const folderOf = (name: string) => rowNamed(window, name).getByTestId("all-folder");
    const moveToArchive = async (name: string) => {
      await rowNamed(window, name).getByTestId("all-open").focus();
      await window.keyboard.press("ControlOrMeta+Shift+M");
      await expect(picker.getByTestId("move-to-search")).toBeFocused();
      await window.keyboard.type("Archive");
      await expect(
        picker.locator('[data-testid="move-to-option"][aria-selected="true"]'),
      ).toContainText("Archive");
      await window.keyboard.press("Enter");
    };

    const [first, second] = await looseNames(window);
    await controlReads(app, "core:moveToFolder", { hold: 1 });
    await moveToArchive(first);
    const search = await clickSearch(window);
    await controlReads(app, "core:moveToFolder", { settle: "resolve" });
    await expect(undoLine).toContainText(`Moved “${first}” to Archive`);
    await expect(folderOf(first)).toHaveText("Archive");
    await expect(search).toBeFocused();

    await controlReads(app, "core:moveToFolder", { hold: 1 });
    await moveToArchive(second);
    await controlReads(app, "core:moveToFolder", { settle: "resolve" });
    await expect(undoLine).toContainText(`Moved “${second}” to Archive`);
    await expect(folderOf(second)).toHaveText("Archive");
    await expect(rowNamed(window, second).getByTestId("all-open")).toBeFocused();
  } finally {
    await app.close();
  }
});

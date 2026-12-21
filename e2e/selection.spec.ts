import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { allItem, allPage, expectDocumentCount, openAll, showAllAs } from "./all";
import {
  addDocuments,
  clickEditItem,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  nameMind,
  newMind,
  pointAndClick,
  pointAt,
  removeDataFolder,
  setWindowSize,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
} from "./ownAiStandIn";

/*
 * One way to select (docs/agents/interaction.md, rule 6), in All (#4169): a click opens the item,
 * ⌘-click or Ctrl-click adds or removes, Shift-click extends from the anchor, ⌘A selects
 * everything in view, Esc clears, and Shift+↑ and Shift+↓ extend, with the mouse slid onto each
 * item. The bar at All's foot says how many while two or more are selected.
 */

let dataDir: string;
let sources: string;
let bin: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  home = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(bin);
  await removeDataFolder(home);
});

/** By name, as All sorts them by name. */
const NAMES = ["Currents", "Estuaries", "Reefs", "Tides", "Waves"];

async function addFiveDocuments(window: Page): Promise<void> {
  const paths = [];
  for (const name of NAMES) {
    const path = join(sources, `${name}.txt`);
    await writeFile(path, `${name} are a part of the sea.\n`);
    paths.push(path);
  }
  await addDocuments(window, paths);
}

const setLanguage = (window: Page, language: "en" | "zh-CN") =>
  window.evaluate(
    (value) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: value },
      }),
    language,
  );

/** All as a list sorted by name, its rows in the order of NAMES. */
async function listByName(window: Page): Promise<Locator> {
  await openAll(window);
  await showAllAs(window, "list");
  await window.getByTestId("all-filter-button").click();
  await window.locator('[data-testid="all-sort"][data-value="name"]').click();
  await window.keyboard.press("Escape");
  const rows = allPage(window).getByTestId("all-row");
  await expect(rows.getByTestId("all-open")).toHaveText(NAMES);
  return rows;
}

const opener = (row: Locator) => row.getByTestId("all-open");
const bar = (window: Page) => window.getByTestId("all-selection");
const said = (window: Page) => bar(window).getByRole("status");
const selectedRows = (window: Page) =>
  allPage(window).locator('[data-testid="all-row"][aria-selected="true"]');

async function expectSelected(rows: Locator, selected: number[]): Promise<void> {
  const count = await rows.count();
  for (let index = 0; index < count; index++) {
    await expect(rows.nth(index), `row ${index}`).toHaveAttribute(
      "aria-selected",
      selected.includes(index) ? "true" : "false",
    );
  }
}

const withKey = { modifiers: ["ControlOrMeta"] } as const;
const withShift = { modifiers: ["Shift"] } as const;

for (const language of ["en", "zh-CN"] as const) {
  const t = (count: number) => translate(language, "all.selected", { count: String(count) });
  test(`in All, ⌘-click and Shift-click select, ⌘A selects all, Esc clears, Shift+↓ extends and a click opens (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1400, 800);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await addFiveDocuments(window);
      await setLanguage(window, language);
      const rows = await listByName(window);
      const tabs = window.getByTestId("tab-title");
      const opened = await tabs.count();
      await expectSelected(rows, []);

      // ⌘-click adds a row, and opens nothing.
      await pointAndClick(window, opener(rows.nth(1)), withKey);
      await pointAndClick(window, opener(rows.nth(3)), withKey);
      await expectSelected(rows, [1, 3]);
      await expect(tabs).toHaveCount(opened);
      await expect(said(window)).toHaveText(t(2));

      // ⌘-click on a selected row takes it out.
      await pointAndClick(window, opener(rows.nth(1)), withKey);
      await expectSelected(rows, [3]);
      await expect(bar(window)).toHaveCount(0);

      // Shift-click extends from the last one clicked, and opens nothing.
      await pointAndClick(window, opener(rows.nth(3)), withKey);
      await pointAndClick(window, opener(rows.nth(3)), withKey);
      await expectSelected(rows, [3]);
      await pointAndClick(window, opener(rows.nth(0)), withShift);
      await expectSelected(rows, [0, 1, 2, 3]);
      await expect(tabs).toHaveCount(opened);
      await expect(said(window)).toHaveText(t(4));

      // ⌘A, with the focus in the list, selects everything in view.
      await window.keyboard.press("ControlOrMeta+a");
      await expectSelected(rows, [0, 1, 2, 3, 4]);
      await expect(said(window)).toHaveText(t(5));

      // Esc clears.
      await window.keyboard.press("Escape");
      await expectSelected(rows, []);

      // From a row in focus, Shift+↓ and Shift+↑ extend, with the focus following.
      await opener(rows.nth(1)).focus();
      await window.keyboard.press("Shift+ArrowDown");
      await expectSelected(rows, [1, 2]);
      await expect(opener(rows.nth(2))).toBeFocused();
      await window.keyboard.press("Shift+ArrowDown");
      await expectSelected(rows, [1, 2, 3]);
      await expect(said(window)).toHaveText(t(3));
      await window.keyboard.press("Shift+ArrowUp");
      await expectSelected(rows, [1, 2]);

      // A plain arrow moves the focus and leaves the selection.
      await window.keyboard.press("ArrowDown");
      await expect(opener(rows.nth(3))).toBeFocused();
      await expectSelected(rows, [1, 2]);

      // A click opens the row, in All's place.
      await pointAndClick(window, opener(rows.nth(4)));
      await expect(window.getByTestId("viewer-title")).toHaveText("Waves");
    } finally {
      await app.close();
    }
  });
}

/** Holds the system's open dialog open, as the User would, until `answerDialog` picks `path`. */
const holdOpenDialog = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, picked) => {
    const held: { asked: number; answer: () => void } = { asked: 0, answer: () => undefined };
    (globalThis as { heldDialog?: typeof held }).heldDialog = held;
    dialog.showOpenDialog = (() =>
      new Promise((resolve) => {
        held.asked += 1;
        held.answer = () => resolve({ canceled: false, filePaths: [picked] });
      })) as unknown as typeof dialog.showOpenDialog;
  }, path);

const dialogsAsked = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as { heldDialog?: { asked: number } }).heldDialog?.asked ?? 0);

const answerDialog = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as { heldDialog?: { answer(): void } }).heldDialog?.answer());

/**
 * Stands in for the first responder a system dialog takes on macOS: records the actions the menu
 * sends it, and carries none of them out.
 */
const holdFirstResponder = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    const sent: string[] = [];
    (globalThis as { firstResponderActions?: string[] }).firstResponderActions = sent;
    Menu.sendActionToFirstResponder = ((action: string) => {
      sent.push(action);
    }) as typeof Menu.sendActionToFirstResponder;
  });

const responderActions = (app: ElectronApplication) =>
  app.evaluate(
    () => (globalThis as { firstResponderActions?: string[] }).firstResponderActions ?? [],
  );

// The system keeps a key from the window behind its dialog (Playwright's keys go round it), but
// macOS still runs the menu's items: there ⌘A is the Edit menu's Select All (#1515).
test("while a system file dialog is open, the menu's Select All doesn't reach the window behind it", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1400, 800);
    await dismissChatSetup(window);
    await addFiveDocuments(window);
    const rows = await listByName(window);
    await pointAndClick(window, opener(rows.nth(1)), withKey);
    const selected = selectedRows(window).getByTestId("all-open");
    await expect(selected).toHaveText([NAMES[1] ?? ""]);
    const picked = join(sources, "Lagoons.txt");
    await writeFile(picked, "Lagoons are a part of the sea.\n");
    await holdOpenDialog(app, picked);
    await holdFirstResponder(app);

    await window.keyboard.press("ControlOrMeta+o");
    await expect.poll(() => dialogsAsked(app)).toBe(1);
    await clickEditItem(app, "edit.selectAll");
    // Answered after the menu, so the Document it adds shows once the window would have had it.
    await answerDialog(app);
    await expectDocumentCount(window, NAMES.length + 1);
    await expect(selected).toHaveText([NAMES[1] ?? ""]);
    await expect(bar(window)).toHaveCount(0);

    // Once the dialog has closed, the menu reaches the window again.
    await clickEditItem(app, "edit.selectAll");
    await expect(selected).toHaveCount(await rows.count());
    await expect(said(window)).toHaveText(`${await rows.count()} selected`);
  } finally {
    await app.close();
  }
});

// macOS sends ⌘A in an Open sheet to the sheet's own file list, as any Mac app does. The held
// dialog stands in for the sheet: the action is recorded, and the window behind stays as it was (#1707).
test("on macOS, Select All while a system file dialog is open goes to the first responder", async () => {
  test.skip(
    process.platform !== "darwin",
    "Only macOS sends the menu's Select All to the first responder.",
  );
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1400, 800);
    await dismissChatSetup(window);
    await addFiveDocuments(window);
    const rows = await listByName(window);
    await pointAndClick(window, opener(rows.nth(1)), withKey);
    const selected = selectedRows(window).getByTestId("all-open");
    await expect(selected).toHaveText([NAMES[1] ?? ""]);

    const picked = join(sources, "Lagoons.txt");
    await writeFile(picked, "Lagoons are a part of the sea.\n");
    await holdOpenDialog(app, picked);
    await holdFirstResponder(app);
    await window.keyboard.press("ControlOrMeta+o");
    await expect.poll(() => dialogsAsked(app)).toBe(1);

    await clickEditItem(app, "edit.selectAll");
    await expect.poll(() => responderActions(app)).toEqual(["selectAll:"]);
    // The window behind the sheet keeps its selection and says nothing.
    await answerDialog(app);
    await expectDocumentCount(window, NAMES.length + 1);
    await expect(selected).toHaveText([NAMES[1] ?? ""]);
    await expect(bar(window)).toHaveCount(0);

    // Once the sheet is gone, Select All is the window's own again.
    await clickEditItem(app, "edit.selectAll");
    await expect(selected).toHaveCount(await rows.count());
    await expect(said(window)).toHaveText(`${await rows.count()} selected`);
  } finally {
    await app.close();
  }
});

test("the right-click menu on a selected row and the bar act on the whole selection, each with its count", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1400, 800);
    await dismissChatSetup(window);
    await addFiveDocuments(window);
    const rows = await listByName(window);
    await pointAndClick(window, opener(rows.nth(0)), withKey);
    await pointAndClick(window, opener(rows.nth(1)), withKey);
    await pointAndClick(window, opener(rows.nth(3)), withKey);
    await expect(said(window)).toHaveText("3 selected");

    // The bar names the commands for all three.
    await expect(bar(window).getByTestId("all-selection-move")).toHaveText("Move 3 items to…");
    await expect(bar(window).getByTestId("all-selection-delete")).toHaveText("Delete 3 items");

    // The right-click menu on a selected row has commands for the three, and not what opens or
    // renames one.
    await pointAndClick(window, opener(rows.nth(1)), { button: "right" });
    const menu = window.getByTestId("document-file-actions").filter({ visible: true });
    await expect(menu.getByTestId("document.ask")).toHaveText("Ask about these 3 Documents");
    await expect(menu.getByTestId("document.startMind")).toHaveText(
      "Start a note from these 3 Documents",
    );
    await expect(menu.getByTestId("document.open")).toHaveCount(0);
    await expect(menu.getByTestId("document.rename")).toHaveCount(0);
    await window.keyboard.press("Escape");

    // A row that isn't selected has its own menu, for itself alone.
    await pointAndClick(window, opener(rows.nth(4)), { button: "right" });
    const own = window.getByTestId("document-file-actions").filter({ visible: true });
    await expect(own.getByTestId("document.ask")).toHaveText("Ask about this Document");
    await expect(own.getByTestId("document.open")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("a Note and a Document select together in All, and ⌘A takes every item of every kind", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1400, 800);
    await dismissChatSetup(window);
    await addFiveDocuments(window);
    await newMind(window);
    await nameMind(window, "Shortlist");
    await openAll(window);
    await showAllAs(window, "list");
    const note = allItem(window, "Shortlist");
    const document = allItem(window, "Reefs");
    await pointAndClick(window, opener(note), withKey);
    await pointAndClick(window, opener(document), withKey);
    await expect(note).toHaveAttribute("aria-selected", "true");
    await expect(document).toHaveAttribute("aria-selected", "true");
    await expect(said(window)).toHaveText("2 selected");

    await window.keyboard.press("ControlOrMeta+a");
    await expect(said(window)).toHaveText("6 selected");
    await window.keyboard.press("Escape");
    await expect(bar(window)).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("with the focus in the note or the note's AI input, ⌘A selects text and not All's items", async () => {
  const claudeBin = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, { home, ownAi: claudeBin });
  try {
    await setWindowSize(app, window, 1400, 800);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await addFiveDocuments(window);
    const rows = await listByName(window);
    await pointAndClick(window, opener(rows.nth(0)), withKey);
    await pointAndClick(window, opener(rows.nth(1)), withKey);
    await expectSelected(rows, [0, 1]);
    await newMind(window);
    await nameMind(window, "Shortlist");

    // In the note.
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type("Tides and currents");
    await window.keyboard.press("ControlOrMeta+a");
    expect(await window.evaluate(() => globalThis.getSelection()?.toString())).toContain(
      "Tides and currents",
    );

    // In the Note's own-AI input.
    const input = window.getByTestId("note-ask-input");
    await expect(input).toBeVisible();
    await input.click();
    await window.keyboard.type("What are tides?");
    await window.keyboard.press("ControlOrMeta+a");
    expect(
      await input.evaluate((field) => {
        const text = field as HTMLTextAreaElement;
        return text.value.slice(text.selectionStart ?? 0, text.selectionEnd ?? 0);
      }),
    ).toBe("What are tides?");

    // And Esc in the input leaves All's selection alone too.
    await window.keyboard.press("Escape");
    await openAll(window);
    await expect(said(window)).toHaveText("2 selected");
    await expect(selectedRows(window).getByTestId("all-open")).toHaveText(NAMES.slice(0, 2));
  } finally {
    await app.close();
  }
});

test("in All, a ⌘-click or Shift-click, however quick the second, never renames or opens", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1400, 800);
    await dismissChatSetup(window);
    await addFiveDocuments(window);
    const rows = await listByName(window);
    const field = window.getByTestId("all-rename");
    const tabs = window.getByTestId("tab-title");
    const opened = await tabs.count();

    // Two ⌘-clicks, however close, add the row and take it out again: no field, nothing opened.
    await pointAt(window, opener(rows.nth(2)));
    await opener(rows.nth(2)).dblclick({ modifiers: ["ControlOrMeta"] });
    await expectSelected(rows, []);
    await expect(field).toHaveCount(0);
    await expect(tabs).toHaveCount(opened);

    // Two Shift-clicks the same.
    await pointAndClick(window, opener(rows.nth(0)), withKey);
    await expectSelected(rows, [0]);
    await opener(rows.nth(2)).dblclick({ modifiers: ["Shift"] });
    await expectSelected(rows, [0, 1, 2]);
    await expect(field).toHaveCount(0);
    await expect(tabs).toHaveCount(opened);
    await expect(window.getByTestId("all-page")).toBeVisible();
  } finally {
    await app.close();
  }
});

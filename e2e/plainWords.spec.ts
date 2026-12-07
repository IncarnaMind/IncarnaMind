import { copyFile, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { documentsInAll, expectDocumentAdded, expectDocumentCount, openAll } from "./all";
import {
  addFilesLabel,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  expectReadyDocuments,
  interceptOpenDialog,
  interceptOpenPath,
  launchApp,
  newMind,
  openDocumentAt,
  pathsOpened,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
} from "./app";

const FIXTURES = join(__dirname, "..", "tests", "fixtures", "formats");

/**
 * All's empty state (#763, item 26): it names what is missing and offers the two ways to add
 * files, in place, in English and Chinese and at both window widths the issue asks for.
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

/** Keeps a screenshot of the window, once it has settled, when INCARNAMIND_SCREENSHOTS names a folder. */
async function screenshot(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await window.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== "running"),
  );
  await mkdir(folder, { recursive: true });
  await window.screenshot({ path: join(folder, `${name}.png`) });
}

for (const [language, width] of [
  ["en", 900],
  ["en", 1600],
  ["zh-CN", 900],
  ["zh-CN", 1600],
] as const) {
  test(`the empty All offers both ways in (${language}, ${width}px)`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, width, 900);
      await setLanguage(window, language);
      await dismissChatSetup(window);

      const none = translate(language, "all.empty");
      const add = addFilesLabel(language);
      const link = translate(language, "startGuide.documents.linkFolder");

      // It says it on one or two lines, with both buttons there to press, at either width.
      const fits = async (line: Locator, add: Locator, link: Locator) => {
        for (const button of [add, link]) {
          await expect(button).toBeVisible();
          const box = await button.boundingBox();
          expect(box?.width ?? 0).toBeGreaterThan(40);
        }
        await expect
          .poll(() => line.evaluate((element) => element.scrollWidth <= element.clientWidth + 1))
          .toBe(true);
      };

      const library = window.getByTestId("all-empty");
      await openAll(window);
      await expect(library.getByText(none, { exact: true })).toBeVisible();
      await fits(
        library,
        library.getByTestId("all-empty-add-files"),
        library.getByTestId("all-empty-link-folder"),
      );
      await expect(library.getByTestId("all-empty-add-files")).toHaveText(add);
      await expect(library.getByTestId("all-empty-link-folder")).toHaveText(link);
      await screenshot(window, `all-empty-${language}-${width}`);
    } finally {
      await app.close();
    }
  });
}

type Pick = { canceled: boolean; filePaths: string[] };

for (const language of ["en", "zh-CN"] as const) {
  test(`each of the five new buttons opens its own door (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setLanguage(window, language);
      await dismissChatSetup(window);
      await interceptOpenPath(app);
      // What each picker was asked for, and what it answers: a test can't drive the system's own.
      await app.evaluate(({ dialog }) => {
        const asked: string[] = [];
        (globalThis as { picksAsked?: unknown }).picksAsked = asked;
        (globalThis as { nextPick?: unknown }).nextPick = { canceled: true, filePaths: [] };
        dialog.showOpenDialog = ((
          ...args: unknown[]
        ): Promise<{ canceled: boolean; filePaths: string[] }> => {
          const options = args.at(-1) as { properties?: string[] } | undefined;
          asked.push((options?.properties ?? []).join(","));
          return Promise.resolve((globalThis as unknown as { nextPick: Pick }).nextPick);
        }) as unknown as typeof dialog.showOpenDialog;
      });
      const asked = () =>
        app.evaluate(() => (globalThis as { picksAsked?: string[] }).picksAsked ?? []);
      const answer = (pick: Pick) =>
        app.evaluate((_electron, chosen) => {
          (globalThis as { nextPick?: unknown }).nextPick = chosen;
        }, pick);
      const folder = join(sources, "Reading");
      await mkdir(folder, { recursive: true });
      const none = translate(language, "all.empty");
      const link = translate(language, "startGuide.documents.linkFolder");
      const dialog = window.getByTestId("link-folder-dialog");

      // The sidebar's way to link: ⌘K's Link a folder asks the system for a folder and opens its
      // dialog, which Esc closes with nothing linked, the focus back where it was.
      await answer({ canceled: false, filePaths: [folder] });
      await window.getByTestId("plus-menu").focus();
      await runCommand(window, "linkedFolder.add", link);
      await expect(window.getByTestId("palette")).toBeHidden();
      await expect.poll(async () => (await asked()).length).toBe(1);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId("link-folder-files")).toBeVisible();
      expect((await asked()).at(-1)).toBe("openDirectory");
      await window.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(window.getByTestId("plus-menu")).toBeFocused();

      // The sidebar's + menu adds files, and the file the sheet answers is added: All lists it.
      const orders = join(sources, "Harbour orders.csv");
      await copyFile(join(FIXTURES, "Orders.csv"), orders);
      await answer({ canceled: false, filePaths: [orders] });
      await pointAndClick(window, window.getByTestId("plus-menu"));
      await pointAndClick(window, window.getByTestId("plus-add-documents"));
      await expect.poll(async () => (await asked()).length).toBe(2);
      await expectDocumentCount(window, 1);
      await openAll(window);
      const row = documentsInAll(window);
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("Harbour orders");
      await expectReadyDocuments(window, 1);

      // All's Add door needs All empty again, so take the Document back through the core: its own
      // pass then starts from nothing too.
      const ordersId = await documentIdOf(window, "Harbour orders");
      await (await coreOf(window)).evaluate((core, id) => core.deleteDocument(id), ordersId);
      await expect(row).toHaveCount(0);

      // All's two: the same doors, where All is empty.
      const library = window.getByTestId("all-empty");
      await expect(library.getByText(none, { exact: true })).toBeVisible();
      await answer({ canceled: false, filePaths: [folder] });
      await library.getByTestId("all-empty-link-folder").click();
      await expect.poll(async () => (await asked()).length).toBe(3);
      await expect(dialog).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      // The dialog closed with nothing linked, so All still has nothing.
      await expectDocumentCount(window, 0);
      await expect(library).toBeVisible();

      // Add files here adds a real workbook too: All lists it.
      const workbook = join(sources, "Regional Revenue.xlsx");
      await copyFile(join(FIXTURES, "Regional Revenue.xlsx"), workbook);
      await answer({ canceled: false, filePaths: [workbook] });
      await library.getByTestId("all-empty-add-files").click();
      await expect.poll(async () => (await asked()).length).toBe(4);
      await expectDocumentCount(window, 1);
      await expect(library).toHaveCount(0);
      await expect(documentsInAll(window).getByTestId("all-open")).toHaveText("Regional Revenue");
      await expectReadyDocuments(window, 1);

      // The empty sheet's one: its file's own app is asked to open the file.
      await openDocumentAt(window, { documentId: await documentIdOf(window, "Regional Revenue") });
      const sheet = window.getByTestId("viewer-sheet");
      await sheet.getByRole("tab", { name: "Empty" }).click();
      const empty = sheet.getByTestId("viewer-sheet-empty");
      await expect(empty).toBeVisible();
      await empty.getByTestId("viewer-sheet-open").click();
      await expect.poll(() => pathsOpened(app)).toEqual([await realpath(workbook)]);
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`the + menu keeps a way in with a Note open, and an empty All has both (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setLanguage(window, language);
      await dismissChatSetup(window);
      await newMind(window);

      // The + menu's way in adds the file the system's dialog answers.
      const orders = join(sources, "Harbour orders.csv");
      await copyFile(join(FIXTURES, "Orders.csv"), orders);
      await interceptOpenDialog(app, orders);
      await pointAndClick(window, window.getByTestId("plus-menu"));
      const add = window.getByTestId("plus-add-documents");
      await expect(add).toContainText(addFilesLabel(language));
      await pointAndClick(window, add);
      await expectDocumentAdded(window, "Harbour orders");
      await expectReadyDocuments(window, 1);

      // Back to nothing at all, as deleting the Document and the Note through the core leaves it.
      const ordersId = await documentIdOf(window, "Harbour orders");
      await (await coreOf(window)).evaluate(async (core, id) => {
        await core.deleteDocument(id);
        for (const mind of await core.listMinds()) await core.deleteMind(mind.id);
      }, ordersId);

      // All's empty state: both ways in, and its Add files adds the file it answers.
      await openAll(window);
      const library = window.getByTestId("all-empty");
      await expect(library.getByTestId("all-empty-add-files")).toHaveText(addFilesLabel(language));
      await expect(library.getByTestId("all-empty-link-folder")).toHaveText(
        translate(language, "startGuide.documents.linkFolder"),
      );
      const plan = join(sources, "Plan.txt");
      await writeFile(plan, "Read the tide tables.\n");
      await interceptOpenDialog(app, plan);
      await pointAndClick(window, library.getByTestId("all-empty-add-files"));
      await expectDocumentCount(window, 1);
      await expect(library).toHaveCount(0);
      await expect(documentsInAll(window).getByTestId("all-open")).toHaveText("Plan");
      await expectReadyDocuments(window, 1);
    } finally {
      await app.close();
    }
  });
}

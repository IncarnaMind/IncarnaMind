import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { allItem, fromFolderMenu, openFolderInAll } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  leaveText,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * Folders inside Folders (#246): a Folder holds Folders, each searching those
 * inside it; a Folder nests by Move to… (⇧⌘M) with the Folder tree, from its
 * line in All; New Folder inside makes one in it; All showing a Folder lists
 * what its sub-Folders hold; deleting it takes the sub-Folders as one Recently
 * deleted item and Restore brings them all back. In English and Chinese. Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save screenshots there.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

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

async function screenshot(window: Page, name: string): Promise<void> {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const undoMessage = (window: Page) => window.getByTestId("undo-line").getByTestId("undo-message");
const folderLine = (window: Page) => window.getByTestId("all-folder-line");

/** Each Folder's name and the Folder it is in, by name, as the core has it. */
async function folders(window: Page): Promise<Record<string, string | null>> {
  return (await coreOf(window)).evaluate(async (core: CoreBridge) => {
    const groups = (await core.getLibrary()).groups;
    const nameOf = (id: string | null) => groups.find((each) => each.id === id)?.name ?? null;
    return Object.fromEntries(groups.map((group) => [group.name, nameOf(group.parentId)]));
  });
}

/** Types a new Folder's name in its line in All, where it opens to be named. */
async function nameNewFolder(window: Page, name: string): Promise<void> {
  const field = folderLine(window).getByRole("textbox");
  await expect(field).toBeFocused();
  await window.keyboard.type(name);
  await window.keyboard.press("Enter");
  await expect(field).toHaveCount(0);
  await expect(folderLine(window)).toContainText(name);
}

/** Makes a Folder at the top level (⇧⌘N with nothing focused), and names it. */
async function newFolder(window: Page, name: string): Promise<void> {
  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+Shift+n");
  await nameNewFolder(window, name);
}

/** Makes a Folder inside another from its line's New Folder Inside, and names it. */
async function newFolderInside(window: Page, outer: string, name: string): Promise<void> {
  await openFolderInAll(window, outer);
  await fromFolderMenu(window, "folder.newInside");
  await nameNewFolder(window, name);
}

/** Opens Move to… for a Folder with ⇧⌘M, the focus on its line's ⋯. */
async function moveFolder(window: Page, name: string): Promise<Locator> {
  const line = await openFolderInAll(window, name);
  await line.getByTestId("folder-menu").focus();
  await window.keyboard.press("ControlOrMeta+Shift+m");
  const picker = window.getByTestId("move-to-picker");
  await expect(picker).toBeVisible();
  return picker;
}

/** Files a Document in a Folder through the bridge, as a drop would. */
async function fileIn(window: Page, documentId: string, folderId: string): Promise<void> {
  await (await coreOf(window)).evaluate(
    async (core, ids) => core.assignDocumentGroup(ids.documentId, ids.folderId),
    { documentId, folderId },
  );
}

for (const [language, width] of [
  ["en", 1440],
  ["en", 1100],
  ["zh-CN", 1440],
  ["zh-CN", 1100],
] as const) {
  test(`Folders nest by ⇧⌘M from their line in All, refuse themselves, show what is inside them, and come back whole from Recently deleted (${language}, ${width}px)`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir, {
      examples: false,
    });
    try {
      await setWindowSize(app, window, width, 800);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      if (language !== "en") await setLanguage(window, language);
      const sensor = join(sources, "Sensor readings.txt");
      await writeFile(sensor, "Sensor 14 in Hyde Park was moved 20 m east on 17 July.\n");
      await addDocuments(window, [sensor]);

      const thesis = language === "en" ? "Thesis: urban heat" : "论文：城市热岛";
      const field = language === "en" ? "Field data" : "实地数据";
      const chapter = language === "en" ? "Chapter 2" : "第二章";
      const archive = language === "en" ? "Archive" : "档案";
      // A Folder, Folders at the top level beside it, and one made inside it.
      await newFolder(window, thesis);
      await newFolder(window, field);
      await newFolder(window, archive);
      await newFolderInside(window, thesis, chapter);
      await expect.poll(() => folders(window)).toMatchObject({ [chapter]: thesis });

      // Move to… (⇧⌘M) nests Field data in Thesis, the tree filtered by name; one ⌘Z undoes it.
      let picker = await moveFolder(window, field);
      const optionNamed = (name: string) =>
        picker.getByTestId("move-to-option").filter({
          has: window.getByTestId("move-to-option-label").getByText(name, { exact: true }),
        });
      // The tree indents each Folder a level, and filtering keeps its parent's name beside it.
      const [parentLabel, childLabel] = await Promise.all([
        optionNamed(thesis).getByTestId("move-to-option-label").boundingBox(),
        optionNamed(chapter).getByTestId("move-to-option-label").boundingBox(),
      ]);
      expect(parentLabel).not.toBeNull();
      expect(childLabel).not.toBeNull();
      expect((childLabel?.x ?? 0) - (parentLabel?.x ?? 0)).toBeCloseTo(16, 0);
      await motionSettled(window);
      await screenshot(window, `subfolders-${language}-${width}-move-to`);
      await picker.getByTestId("move-to-search").fill(language === "en" ? "Chapter" : "第二");
      if (language === "en") {
        await expect(optionNamed(chapter).getByTestId("move-to-option-detail")).toHaveText(
          "in Thesis: urban heat",
        );
      }
      await picker.getByTestId("move-to-search").fill(language === "en" ? "Thes" : "论文");
      await optionNamed(thesis).click();
      await expect.poll(() => folders(window)).toMatchObject({ [field]: thesis });
      await expect(undoMessage(window)).toHaveText(
        language === "en"
          ? `Moved the Folder “Field data” into “Thesis: urban heat”`
          : `已将文件夹“实地数据”移入“论文：城市热岛”`,
      );
      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => folders(window)).toMatchObject({ [field]: null });
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(() => folders(window)).toMatchObject({ [field]: thesis });

      // A Folder can't go inside itself or its own sub-Folders: the picker doesn't offer them.
      picker = await moveFolder(window, thesis);
      await expect(optionNamed(chapter)).toHaveCount(0);
      await expect(optionNamed(field)).toHaveCount(0);
      await window.keyboard.press("Escape");

      // Out to the top level, and back with ⌘Z.
      picker = await moveFolder(window, field);
      await picker
        .getByTestId("move-to-option")
        .filter({ hasText: language === "en" ? "Top level" : "顶层" })
        .click();
      await expect.poll(() => folders(window)).toMatchObject({ [field]: null });
      await expect(undoMessage(window)).toHaveText(
        language === "en"
          ? `Moved the Folder “Field data” out of “Thesis: urban heat”`
          : `已将文件夹“实地数据”移出“论文：城市热岛”`,
      );
      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => folders(window)).toMatchObject({ [field]: thesis });

      // All showing Thesis lists what its sub-Folders hold; a Note made in Chapter 2 searches there.
      const ids = await (await coreOf(window)).evaluate(async (core: CoreBridge) => {
        const groups = (await core.getLibrary()).groups;
        return Object.fromEntries(groups.map((group) => [group.name, group.id]));
      });
      const thesisId = ids[thesis] ?? "";
      const chapterId = ids[chapter] ?? "";
      const documentId = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.listDocuments())[0]?.id ?? "";
      });
      await fileIn(window, documentId, chapterId);
      const counted = await (await coreOf(window)).evaluate(
        async (core: CoreBridge, id: string) =>
          core.countScopeDocuments({ folderIds: [id], tagIds: [], documentIds: [] }),
        thesisId,
      );
      expect(counted).toBe(1);
      await openFolderInAll(window, thesis);
      await expect(allItem(window, "Sensor readings")).toBeVisible();
      await screenshot(window, `subfolders-${language}-${width}-all`);

      await openFolderInAll(window, chapter);
      await fromFolderMenu(window, "folder.newMind");
      await expect(window.getByTestId("mind-editor")).toBeVisible();
      const createdInChapter = await (await coreOf(window)).evaluate(async (core: CoreBridge) => {
        const minds = await core.listMinds();
        return minds.map((each) => ({ id: each.id, folderId: each.folderId }));
      });
      expect(createdInChapter.some((each) => each.folderId === chapterId)).toBe(true);
      const chapterCount = await (await coreOf(window)).evaluate(
        async (core: CoreBridge, id: string) =>
          core.countScopeDocuments({ folderIds: [id], tagIds: [], documentIds: [] }),
        chapterId,
      );
      expect(chapterCount).toBe(1);

      // Deleting the outer Folder takes the two sub-Folders as one Recently deleted item.
      await openFolderInAll(window, thesis);
      await fromFolderMenu(window, "folder.delete");
      await expect(folderLine(window)).toHaveCount(0);
      const deleted = await (await coreOf(window)).evaluate(async (core: CoreBridge) =>
        core.listDeleted(),
      );
      expect(deleted.filter((item) => item.kind === "folder").map((item) => item.name)).toEqual([
        thesis,
      ]);
      expect(Object.keys(await folders(window))).toEqual([archive]);
      const head = window.getByTestId("deleted-heading");
      await expect(head).toBeVisible();
      if ((await head.getAttribute("aria-expanded")) === "false") await pointAndClick(window, head);
      const deletedRow = window
        .getByTestId("deleted-item")
        .filter({ has: window.getByTestId("deleted-name").getByText(thesis, { exact: true }) });
      await expect(deletedRow).toHaveCount(1);
      await screenshot(window, `subfolders-${language}-${width}-deleted`);

      // Restore brings both back where they were, with the Document in the one it was in.
      await deletedRow.getByTestId("deleted-restore").click();
      await expect
        .poll(() => folders(window))
        .toMatchObject({
          [thesis]: null,
          [chapter]: thesis,
          [field]: thesis,
        });
      const assignments = await (await coreOf(window)).evaluate(async (core: CoreBridge) =>
        core.getLibrary(),
      );
      expect(assignments.assignments.find((each) => each.documentId === documentId)?.groupId).toBe(
        chapterId,
      );
    } finally {
      await app.close();
    }
  });
}

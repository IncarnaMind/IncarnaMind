import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { documentsInAll, expectDocumentCount, openAll, openFolderInAll, showAllAs } from "./all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  leaveText,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Filing Documents in All with the shared building blocks (#212, #4169): Move
 * to… by ⇧⌘M, several selected moved together from the selection's bar, one
 * taken out of its Folder, and a file from Finder dropped on the Folder line
 * All is filtered to, each with one ⌘Z that puts every Document back. English
 * and Simplified Chinese, at 900 and 1,600 pixels.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function screenshot(target: Page, name: string): Promise<void> {
  if (SCREENSHOTS) await target.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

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

const WORDS = {
  en: {
    folders: { finance: "Finance", research: "Research", archive: "Archive" },
    documents: ["Budget", "Ledger", "Survey", "Minutes"],
    notInFolder: "Not in a Folder",
    movedOne: (name: string, folder: string) => `Moved “${name}” to ${folder}`,
    movedMany: (count: number, folder: string) => `Moved ${count} Documents to ${folder}`,
    moveLabel: (folder: string) => `Move to ${folder}`,
    moveLabelMany: (count: number, folder: string) => `Move ${count} Documents to ${folder}`,
    dropFiles: (folder: string) => `Add to ${folder}`,
    addToLibrary: "Add to Library",
    cardDrop: "Drop files to add them, or a folder to link it",
    addedOne: "Added 1 Document",
    folderRenamed: (name: string) => `Renamed to “${name}”`,
    folderDeleted: (name: string) => `Moved “${name}” to Recently deleted`,
    newNoteHere: "New note here",
    addDocumentsHere: "Add Documents here…",
    rename: "Rename",
    delete: "Delete",
    folderPageButtons: /^(new folder|starter folders|edit folder|delete folder)$/i,
  },
  "zh-CN": {
    folders: { finance: "财务", research: "调研", archive: "归档" },
    documents: ["预算", "明细", "问卷", "记录"],
    notInFolder: "不在文件夹中",
    movedOne: (name: string, folder: string) => `已将“${name}”移动到“${folder}”`,
    movedMany: (count: number, folder: string) => `已将 ${count} 个文档移动到“${folder}”`,
    moveLabel: (folder: string) => `移动到“${folder}”`,
    moveLabelMany: (count: number, folder: string) => `将 ${count} 个文档移动到“${folder}”`,
    dropFiles: (folder: string) => `添加到“${folder}”`,
    addToLibrary: "加入资料库",
    cardDrop: "松开即可添加文件；松开文件夹则添加为关联文件夹",
    addedOne: "已添加 1 个文档",
    folderRenamed: (name: string) => `已重命名为“${name}”`,
    folderDeleted: (name: string) => `已将“${name}”移到回收站`,
    newNoteHere: "在此新建笔记",
    addDocumentsHere: "在此添加文档…",
    rename: "重命名",
    delete: "删除",
    folderPageButtons: /^(新建文件夹|预设文件夹|编辑文件夹|删除文件夹)$/,
  },
} as const;

type Language = keyof typeof WORDS;
type Words = (typeof WORDS)[Language];

interface Seeded {
  finance: string;
  research: string;
  archive: string;
}

async function seed(window: Page, words: Words): Promise<Seeded> {
  const paths = words.documents.map((name) => join(sources, `${name}.txt`));
  for (const [at, name] of words.documents.entries()) {
    await writeFile(paths[at] as string, `${name} ${at}: the harbour project's figures.`);
  }
  const seeded = await (await coreOf(window)).evaluate(
    async (core: CoreBridge, input) => {
      const finance = await core.createLibraryGroup({
        name: input.folders.finance,
        description: "",
      });
      const research = await core.createLibraryGroup({
        name: input.folders.research,
        description: "",
      });
      const archive = await core.createLibraryGroup({
        name: input.folders.archive,
        description: "",
      });
      await core.addDocuments(input.paths);
      return { finance: finance.id, research: research.id, archive: archive.id };
    },
    { paths, folders: words.folders },
  );
  await expectDocumentCount(window, words.documents.length);
  return seeded;
}

/** The Folder a Document is filed in, by its name, from the core. */
const folderOfDocument = async (window: Page, name: string): Promise<string | null> =>
  (await coreOf(window)).evaluate(async (core: CoreBridge, documentName: string) => {
    const document = (await core.listDocuments()).find((each) => each.name === documentName);
    if (!document) return null;
    const library = await core.getLibrary();
    return library.assignments.find((each) => each.documentId === document.id)?.groupId ?? null;
  }, name);

async function undo(window: Page): Promise<void> {
  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+z");
}

const undoMessage = (window: Page) => window.getByTestId("undo-message");

/**
 * Types a Folder's name in Move to…, and waits until the filtered list has it as the row Enter
 * chooses: a typed name reaches the list a render after the field, and Enter before that takes
 * the first row, "Not in a Folder".
 */
async function typeFolderInto(window: Page, picker: Locator, name: string): Promise<void> {
  await window.keyboard.type(name);
  await expect(
    picker.locator('[data-testid="move-to-option"][aria-selected="true"]'),
  ).toContainText(name);
}

/** Writes one file for a drop from Finder, and gives its path. */
async function droppedFile(name: string): Promise<string> {
  const path = join(sources, `${name}.txt`);
  await writeFile(path, `${name}: dropped from Finder onto a Folder.\n`);
  return path;
}

/**
 * Drops files from outside the window onto `target`, as Finder does: the
 * browser's own drag events, carrying real paths, at the target's middle.
 * Given `way`, the drag visits each place first, and each `check` looks at
 * what the window shows there before it moves on.
 */
async function dropFromFinder(
  window: Page,
  target: Locator,
  paths: readonly string[],
  whileOver?: () => Promise<void>,
  way: readonly {
    at: Locator;
    check: (point: { x: number; y: number }) => Promise<void>;
  }[] = [],
): Promise<void> {
  const middleOf = async (locator: Locator) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw new Error("The drop target isn't showing.");
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  };
  const data = {
    items: [{ mimeType: "text/plain", data: "" }],
    files: [...paths],
    dragOperationsMask: 1,
  };
  const session = await window.context().newCDPSession(window);
  try {
    const [first] = way;
    const start = await middleOf(first?.at ?? target);
    await session.send("Input.dispatchDragEvent", { type: "dragEnter", ...start, data });
    await session.send("Input.dispatchDragEvent", { type: "dragOver", ...start, data });
    await first?.check(start);
    for (const step of way.slice(1)) {
      const point = await middleOf(step.at);
      await session.send("Input.dispatchDragEvent", { type: "dragOver", ...point, data });
      await step.check(point);
    }
    const point = await middleOf(target);
    await session.send("Input.dispatchDragEvent", { type: "dragOver", ...point, data });
    await whileOver?.();
    await session.send("Input.dispatchDragEvent", { type: "drop", ...point, data });
  } finally {
    await session.detach();
  }
}

/** An item in All by its name. */
const itemNamed = (window: Page, name: string): Locator =>
  documentsInAll(window).filter({
    has: window.getByTestId("all-open").getByText(name, { exact: true }),
  });

/** Move to… from the item with the focus, by ⇧⌘M, to the Folder named. */
async function moveByKeys(window: Page, folder: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+Shift+M");
  const picker = window.getByTestId("move-to-picker");
  await expect(picker.getByTestId("move-to-search")).toBeFocused();
  await typeFolderInto(window, picker, folder);
  await window.keyboard.press("Enter");
  await expect(picker).toBeHidden();
}

for (const [language, width] of [
  ["en", 1600],
  ["zh-CN", 900],
] as const) {
  test(`filing Documents in All: Move to… by ⇧⌘M, three from the selection's bar, one out of its Folder, and a file dropped on the Folder line, each with one ⌘Z (${language}, ${width}px)`, async () => {
    test.setTimeout(240_000);
    const words = WORDS[language];
    const [budget, ledger, survey, minutes] = words.documents;
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, width, 900);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const seeded = await seed(window, words);
      await openAll(window);
      await showAllAs(window, "list");

      // One Document, by ⇧⌘M on its item.
      await itemNamed(window, budget).getByTestId("all-open").focus();
      await moveByKeys(window, words.folders.finance);
      await expect(undoMessage(window)).toHaveText(words.movedOne(budget, words.folders.finance));
      await expect.poll(() => folderOfDocument(window, budget)).toBe(seeded.finance);
      await expect(itemNamed(window, budget).getByTestId("all-folder")).toHaveText(
        words.folders.finance,
      );
      await screenshot(window, `filing-one-${language}-${width}`);
      await undo(window);
      await expect.poll(() => folderOfDocument(window, budget)).toBeNull();

      // Three selected, moved from the selection's bar: one ⌘Z puts each back.
      await pointAndClick(window, itemNamed(window, ledger).getByTestId("all-open"), {
        modifiers: ["ControlOrMeta"],
      });
      for (const name of [survey, minutes]) {
        await pointAndClick(window, itemNamed(window, name).getByTestId("all-open"), {
          modifiers: ["ControlOrMeta"],
        });
      }
      const bar = window.getByTestId("all-selection");
      await expect(bar).toContainText("3");
      await pointAndClick(window, bar.getByTestId("all-selection-move"));
      const picker = window.getByTestId("move-to-picker");
      await expect(picker.getByTestId("move-to-search")).toBeFocused();
      await typeFolderInto(window, picker, words.folders.research);
      await window.keyboard.press("Enter");
      await expect(undoMessage(window)).toHaveText(words.movedMany(3, words.folders.research));
      for (const name of [ledger, survey, minutes]) {
        await expect.poll(() => folderOfDocument(window, name as string)).toBe(seeded.research);
      }
      await screenshot(window, `filing-three-${language}-${width}`);
      await undo(window);
      for (const name of [ledger, survey, minutes]) {
        await expect.poll(() => folderOfDocument(window, name as string)).toBeNull();
      }
      await window.keyboard.press("Escape");

      // Out of its Folder: Move to… Not in a Folder, and ⌘Z files it again.
      await (await coreOf(window)).evaluate(
        async (core: CoreBridge, input) => {
          const document = (await core.listDocuments()).find((each) => each.name === input.name);
          if (document)
            await core.moveToFolder({ documentIds: [document.id], folderId: input.folderId });
        },
        { name: budget, folderId: seeded.archive },
      );
      await expect(itemNamed(window, budget).getByTestId("all-folder")).toHaveText(
        words.folders.archive,
      );
      await itemNamed(window, budget).getByTestId("all-open").focus();
      await moveByKeys(window, words.notInFolder);
      await expect.poll(() => folderOfDocument(window, budget)).toBeNull();
      await undo(window);
      await expect.poll(() => folderOfDocument(window, budget)).toBe(seeded.archive);

      // A file from Finder dropped on the Folder line All is filtered to: the line lights, the
      // file is added into the Folder, and ⌘Z takes it out again.
      const line = await openFolderInAll(window, words.folders.finance);
      const dropped = await droppedFile("Harbour minutes");
      await dropFromFinder(window, line, [dropped], async () => {
        await expect(line).toHaveAttribute("data-drop-target", "true");
      });
      await expect(undoMessage(window)).toHaveText(words.addedOne);
      await expect
        .poll(() => folderOfDocument(window, "Harbour minutes"), { timeout: 30_000 })
        .toBe(seeded.finance);
      await expect(itemNamed(window, "Harbour minutes")).toHaveCount(1);
      await undo(window);
      await expectDocumentCount(window, words.documents.length);
    } finally {
      await app.close();
    }
  });
}

test("a Folder takes a second Document of the same name dropped on its line, and three Documents from three Folders move with one ⌘Z", async () => {
  test.setTimeout(240_000);
  const firstDir = join(sources, "first copy");
  const secondDir = join(sources, "second copy");
  await mkdir(firstDir);
  await mkdir(secondDir);
  await writeFile(join(firstDir, "Field notes.txt"), "Field notes, the first copy.\n");
  await writeFile(join(secondDir, "Field notes.txt"), "Field notes, the second copy.\n");
  for (const name of ["Alpha", "Beta", "Gamma"]) {
    await writeFile(join(sources, `${name}.txt`), `${name}: the harbour project's figures.\n`);
  }
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);
    const seeded = await (await coreOf(window)).evaluate(
      async (core: CoreBridge, input) => {
        const finance = await core.createLibraryGroup({ name: "Finance", description: "" });
        const research = await core.createLibraryGroup({ name: "Research", description: "" });
        const archive = await core.createLibraryGroup({ name: "Archive", description: "" });
        const filed = await core.createLibraryGroup({ name: "Filed", description: "" });
        await core.addDocuments([...input.paths, input.first]);
        const documents = await core.listDocuments();
        const idOf = (name: string) => documents.find((each) => each.name === name)?.id;
        for (const [name, folderId] of [
          ["Field notes", finance.id],
          ["Alpha", finance.id],
          ["Beta", research.id],
          ["Gamma", archive.id],
        ] as const) {
          const id = idOf(name);
          if (!id) throw new Error(`${name} wasn't added.`);
          await core.moveToFolder({ documentIds: [id], folderId });
        }
        return { finance: finance.id, research: research.id, archive: archive.id, filed: filed.id };
      },
      {
        paths: ["Alpha", "Beta", "Gamma"].map((name) => join(sources, `${name}.txt`)),
        first: join(firstDir, "Field notes.txt"),
      },
    );
    await openAll(window);
    await expect(documentsInAll(window)).toHaveCount(4, { timeout: 15_000 });

    // A second file with the name the Folder already holds is added beside it; one ⌘Z takes the
    // new one out and leaves the first.
    const fieldNotesInCore = async () =>
      (await coreOf(window)).evaluate(async (core: CoreBridge, finance: string) => {
        const documents = (await core.listDocuments()).filter(
          (each) => each.name === "Field notes",
        );
        const library = await core.getLibrary();
        const folderOf = (documentId: string) =>
          library.assignments.find((each) => each.documentId === documentId)?.groupId ?? null;
        return {
          count: documents.length,
          allInFinance: documents.every((each) => folderOf(each.id) === finance),
        };
      }, seeded.finance);
    const line = await openFolderInAll(window, "Finance");
    await dropFromFinder(window, line, [join(secondDir, "Field notes.txt")]);
    await expect(undoMessage(window)).toHaveText("Added 1 Document");
    await expect.poll(fieldNotesInCore, { timeout: 30_000 }).toEqual({
      count: 2,
      allInFinance: true,
    });
    await undo(window);
    await expect.poll(fieldNotesInCore).toEqual({ count: 1, allInFinance: true });
    await line.getByTestId("all-folder-clear").click();

    // Three Documents from three different Folders, moved together: one ⌘Z puts each back in its own.
    for (const name of ["Alpha", "Beta", "Gamma"]) {
      await pointAndClick(window, itemNamed(window, name).getByTestId("all-open"), {
        modifiers: ["ControlOrMeta"],
      });
    }
    await expect(window.getByTestId("all-selection")).toContainText("3");
    await moveByKeys(window, "Filed");
    await expect(undoMessage(window)).toHaveText("Moved 3 Documents to Filed");
    for (const name of ["Alpha", "Beta", "Gamma"]) {
      await expect.poll(() => folderOfDocument(window, name)).toBe(seeded.filed);
    }
    await undo(window);
    await expect.poll(() => folderOfDocument(window, "Alpha")).toBe(seeded.finance);
    await expect.poll(() => folderOfDocument(window, "Beta")).toBe(seeded.research);
    await expect.poll(() => folderOfDocument(window, "Gamma")).toBe(seeded.archive);
  } finally {
    await app.close();
  }
});

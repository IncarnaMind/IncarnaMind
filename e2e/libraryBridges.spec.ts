import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  allItem,
  allPage,
  expectNoteCount,
  openAll,
  openFolderInAll,
  searchAll,
  showAllAs,
} from "./all";
import {
  assistantAnswers,
  useLocalChatModel as connectLocalChatModel,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  expectReadyDocuments,
  frontMindName,
  launchApp,
  linkFolderFromSidebar,
  newMind,
  pointAndClick,
  removeDataFolder,
  saveProvider,
  setWindowSize,
  sizeAssistant,
} from "./app";

/*
 * From All into writing (#59, #240, #4169): the selection's "Ask about these N Documents" scopes
 * the composer's next Question to exactly the Documents chosen, a Folder's "Ask about this Folder"
 * to the Folder, and its "New note here" starts a Mind that searches it. Only one test asks, with
 * the scripted model. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots there.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

/** Each file's year is the latest year written in its first Unit (#53). */
const FIXTURES = {
  "Tide report.txt": "Field report, 2021: spring tides along the coast.\n",
  "Harbour notes.md": "# Harbour notes\n\nObserved at the harbour in 2023.\n",
  "Estuary survey.txt": "Estuary survey, summer 2023. Salt water reaches the bridge.\n",
  "Undated memo.txt": "A memo about the quay, with no date in it.\n",
  "Tide table.csv": "day,height\nMonday,2.1\nTuesday,2.4\n",
} as const;

const FOLDER = "Coastal research";

let dataDir: string;
/** The folder linked: outside the data folder. */
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  for (const [name, text] of Object.entries(FIXTURES)) await writeFile(join(sources, name), text);
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/**
 * Links the fixtures from the sidebar, makes the Folder and files every Document but the CSV in
 * it, as the User did before, then shows All as a list.
 */
async function libraryWithFolder(app: Parameters<typeof linkFolderFromSidebar>[0], window: Page) {
  await linkFolderFromSidebar(app, window, sources);
  await expectReadyDocuments(window, 5);
  await (await coreOf(window)).evaluate(async (core, name) => {
    // Its filing as one Folder off: the CSV is the one in no Folder (#3613).
    const bound = (await core.getLibrary()).groups.find((each) => each.boundFolderId);
    if (bound) await core.unbindFolder(bound.id, []);
    const folder = await core.createLibraryGroup({
      name,
      description: "Tides, harbours and estuaries",
    });
    const documentIds = (await core.listDocuments())
      .filter((doc) => doc.kind !== "csv")
      .map((doc) => doc.id);
    await core.moveToFolder({ documentIds, folderId: folder.id });
  }, FOLDER);
  await openAll(window);
  await showAllAs(window, "list");
}

/** Chooses Documents in All by ⌘-click, then asks about them from the right-click menu of one. */
async function askAboutChosen(window: Page, names: readonly string[], label: string) {
  for (const name of names) {
    await pointAndClick(window, allItem(window, name).getByTestId("all-open"), {
      modifiers: ["ControlOrMeta"],
    });
  }
  await pointAndClick(window, allItem(window, names[0] ?? "").getByTestId("all-open"), {
    button: "right",
  });
  const ask = window
    .getByTestId("document-file-actions")
    .filter({ visible: true })
    .getByTestId("document.ask");
  await expect(ask).toHaveText(label);
  await ask.click();
}

const folderMenu = async (window: Page) => {
  const line = await openFolderInAll(window, FOLDER);
  await line.getByTestId("folder-menu").click();
  return window.getByTestId("folder-actions").filter({ visible: true });
};

/** The open Mind's composer, where the Question is written, its Search scope as chips. */
const composerOf = (window: Page) => window.getByTestId("composer");

test("asks about the Documents chosen in All, or about a Folder from its ⋯", async () => {
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  try {
    await dismissChatSetup(window);
    // With no model and no AI there is no assistant (#3767).
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    // Room for a chip for each Document chosen; a narrower panel folds them into a count.
    await sizeAssistant(window, 480);
    // A Mind written in already: the most recent one, where the Questions go.
    await newMind(window);
    await window.keyboard.type("Tide notes");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Notes on the tides.");
    await libraryWithFolder(app, window);
    await openFolderInAll(window, FOLDER);
    const documents = allPage(window).locator('[data-testid="all-row"][data-item^="document:"]');
    await expect(documents).toHaveCount(4);

    // Chosen, the Question searches exactly those Documents.
    const chosen = ["Harbour notes", "Estuary survey"];
    const shownIds = await Promise.all(
      chosen.map(async (name) =>
        ((await allItem(window, name).getAttribute("data-item")) ?? "").slice("document:".length),
      ),
    );
    await askAboutChosen(window, chosen, "Ask about these 2 Documents");

    await expect(frontMindName(window)).toHaveText("Tide notes");
    const editor = window.getByTestId("mind-editor");
    await expect(editor).toContainText("Notes on the tides.");
    // The composer takes the focus, its Search scope the Documents chosen.
    const composer = composerOf(window);
    const input = composer.getByTestId("composer-input");
    const chips = composer.getByTestId("scope-chip");
    await expect(chips).toHaveCount(2);
    expect(
      (
        await chips.evaluateAll((items) => items.map((item) => item.getAttribute("data-id")))
      ).sort(),
    ).toEqual([...shownIds].sort());
    await expect(chips.first()).toHaveAttribute("data-kind", "document");
    await expect(input).toBeFocused();
    await window.keyboard.type("What was observed in 2023?");
    await expect(input).toHaveValue("What was observed in 2023?");
    await screenshot(window, "library-ask-documents");

    // The Folder's own ⋯ asks about the Folder, in the same Mind, after the first.
    await pointAndClick(window, (await folderMenu(window)).getByTestId("folder.ask"));
    await expect(frontMindName(window)).toHaveText("Tide notes");
    await expect(chips).toHaveCount(1);
    await expect(chips).toHaveText(FOLDER);
    await expect(chips).toHaveAttribute("data-kind", "folder");
    await expect(input).toBeFocused();
    await window.keyboard.type(" Which harbour?");
    await expect(input).toHaveValue("What was observed in 2023? Which harbour?");
    // Only the one Mind: nothing new was made.
    await expectNoteCount(window, 1);
  } finally {
    await app.close();
  }
});

test("a Folder's New note here starts a Mind that searches the Folder, and the Question asked goes to the assistant, in English and Chinese", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  try {
    await dismissChatSetup(window);
    await libraryWithFolder(app, window);

    // The Folder's menu reads in Chinese too.
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: "zh-CN" },
      }),
    );
    let menu = await folderMenu(window);
    await expect(menu.getByTestId("folder.ask")).toHaveText("就此文件夹提问");
    await expect(menu.getByTestId("folder.newMind")).toHaveText("在此新建笔记");
    await window.keyboard.press("Escape");
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: "en" },
      }),
    );

    menu = await folderMenu(window);
    await pointAndClick(window, menu.getByTestId("folder.newMind"));
    await expect(allPage(window)).toBeHidden();
    await enterContent(window);
    await window.keyboard.type("Tides");
    const editor = window.getByTestId("mind-editor");
    await screenshot(window, "library-new-mind");

    // Asked, in the assistant, which searches the Folder; the new Mind stays empty.
    await connectLocalChatModel(window);
    await window.keyboard.press("ControlOrMeta+j");
    await window.keyboard.type("What do these say about tides?");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("assistant-question")).toContainText(
      "What do these say about tides?",
    );
    const answer = assistantAnswers(window).first();
    await expect(answer).toHaveAttribute("data-status", "done", { timeout: 15_000 });
    await expect(answer.getByTestId("answer-steps")).toContainText(`Searched “${FOLDER}” ·`);
    await expect(editor.getByTestId("question")).toHaveCount(0);
    await expect(editor.getByTestId("answer")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("with no Mind yet, asking about many Documents chosen makes one, and their chips fold", async () => {
  for (let index = 1; index <= 10; index++) {
    await writeFile(
      join(sources, `Sounding ${index}.txt`),
      `Tide sounding number ${index}, 2020.\n`,
    );
  }
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  try {
    await dismissChatSetup(window);
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    // Room for two chips beside "+8 more", with the model's name in the row; a narrower panel folds
    // further (`composerPlus.spec.ts`).
    await setWindowSize(app, window, 1700, 660);
    await sizeAssistant(window, 600);
    await linkFolderFromSidebar(app, window, sources);
    await expectReadyDocuments(window, 15);
    await openAll(window);
    await showAllAs(window, "list");
    await searchAll(window, "Sounding");
    const rows = allPage(window).getByTestId("all-row");
    await expect(rows).toHaveCount(10);
    await rows.first().getByTestId("all-open").focus();
    await window.keyboard.press("ControlOrMeta+a");
    await expect(window.getByTestId("all-selection").getByRole("status")).toHaveText("10 selected");
    await pointAndClick(window, rows.first().getByTestId("all-open"), { button: "right" });
    await pointAndClick(
      window,
      window
        .getByTestId("document-file-actions")
        .filter({ visible: true })
        .getByRole("menuitem", { name: "Ask about these 10 Documents" }),
    );

    await expect(frontMindName(window)).toHaveText("Untitled");
    // The composer's Search scope: its first chips, then "+N more".
    const composer = composerOf(window);
    const input = composer.getByTestId("composer-input");
    const chips = composer.getByTestId("scope-chip");
    const more = composer.getByTestId("scope-chips-more");
    await expect(chips).toHaveCount(2);
    await expect(more).toHaveText("+8 more");
    await expect(input).toBeFocused();
    await more.click();
    await expect(chips).toHaveCount(10);
    await expect(more).toHaveText("Show fewer");
    // Unfolding keeps the focus where the Question is written.
    await expect(input).toBeFocused();
    await window.keyboard.type("How high were the tides?");
    await expect(input).toHaveValue("How high were the tides?");
    await expectNoteCount(window, 1);
  } finally {
    await app.close();
  }
});

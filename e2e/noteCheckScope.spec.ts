import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import type { CoreBridge, SearchScope } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { setMindScope } from "../src/shared/mindScope";
import { wordFile, paragraph as wordParagraph } from "../tests/helpers/word";
import { expectDocumentStatus, expectNoDocument, openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  exportFromMenu,
  frontMind,
  importWordFile,
  markShownFor,
  motionSettled,
  openCardMenu,
  pointAndClick,
  removeDataFolder,
  runCommand,
  savedLine,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
  writeNote,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/*
 * A Note's chosen Search scope narrows its check on the User's own AI (#4670, replacing
 * checkScope):
 * - A check looks in the Note's chosen scope, its card names that scope under About this check,
 *   Search all Documents widens one sentence, and removing the scope chip marks only the narrowed
 *   check for a re-check.
 * - Clearing a narrowed Document scope chip returns to the Note's Folder or All Documents, by
 *   mouse or keyboard (Enter and Space), in English and Simplified Chinese.
 * - When the Note's chosen scope holds nothing (its Document was deleted), the check card says so
 *   and offers Check against all Documents (keeping the Note's scope) and Change the Search scope,
 *   while an empty Library asks to add Documents.
 * - A Note imported from a Word file is not supported by its own copy, and the claim card says so.
 */

const OWN = "Harbours publish the times of high water every week.";
const ELSEWHERE = "Penguins nest on the harbour cliffs every spring.";

let dataDir: string;
let sources: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  scenarioDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(scenarioDir);
});

async function launched() {
  const { app, window } = await launchWithOwnAi(dataDir, {
    home: sources,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await setWindowSize(app, window, 900, 800);
  await dismissChatSetup(window);
  await acceptPlainTextKeys(window);
  await connectOwnAiStandIn(window);
  return { app, window };
}

async function saveNoteScope(
  window: Page,
  mindId: string,
  scope: SearchScope | null,
): Promise<void> {
  const state = await window.evaluate(
    async (id) =>
      Array.from(
        (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.openMind(id))
          .state,
      ),
    mindId,
  );
  const current = new Y.Doc();
  Y.applyUpdate(current, new Uint8Array(state));
  const vector = Y.encodeStateVector(current);
  setMindScope(current, scope);
  const update = Array.from(Y.encodeStateAsUpdate(current, vector));
  await window.evaluate(
    async ({ id, bytes }) => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
        id,
        new Uint8Array(bytes),
      );
    },
    { id: mindId, bytes: update },
  );
}

async function twoDocumentsAndScopedNote(window: Page) {
  await writeFile(join(sources, "Harbour times.txt"), `${OWN}\n`);
  await writeFile(join(sources, "Seabirds.txt"), `${ELSEWHERE}\n`);
  await addDocuments(window, [join(sources, "Harbour times.txt"), join(sources, "Seabirds.txt")]);
  const harbourId = await documentIdOf(window, "Harbour times");
  const mindId = await (await coreOf(window)).evaluate(async (core, docId) => {
    const mind = await core.createMind({
      title: "Scoped note",
      scope: { folderIds: [], tagIds: [], documentIds: [docId] },
    });
    return mind.id;
  }, harbourId);
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(`${OWN} ${ELSEWHERE}`);
  await expect(editor).toContainText(ELSEWHERE);
  return { editor, mindId, harbourId };
}

function focusedScopeChip(window: Page) {
  return window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask"]')
    .getByTestId("note-ask-scope-chip");
}

function focusedScopeRemove(window: Page) {
  return window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask"]')
    .getByTestId("note-ask-scope-remove");
}

test("a check looks in the Note's chosen scope, its card says where, and removing the scope marks only the narrowed check for a re-check", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launched();
  try {
    await twoDocumentsAndScopedNote(window);
    await expect(focusedScopeChip(window)).toContainText("Harbour times");

    await checkNote(window);
    const marks = window.getByTestId("claim-mark");
    await expect(marks).toHaveCount(2, { timeout: 60_000 });
    await expect(marks.first()).toHaveAttribute("data-check", "supported", { timeout: 60_000 });
    await expect(marks.nth(1)).toHaveAttribute("data-check", "unsupported", { timeout: 60_000 });
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
    await motionSettled(window);
    const card = window.getByTestId("claim-card");

    const checkedIn = async () =>
      (await openCardMenu(window, card)).getByTestId("claim-about").getByTestId("claim-checked-in");
    const closeMenu = async () => {
      await window.keyboard.press("Escape");
      await expect(card.getByTestId("check-actions")).toBeHidden();
    };

    // Where it looked is under the card's ⋯, in About this check.
    await markShownFor(window, marks.first());
    await pointAndClick(window, marks.first());
    await expect(card.getByTestId("claim-checked-in")).toHaveCount(0);
    await expect(await checkedIn()).toHaveText("Checked against “Harbour times”");
    await closeMenu();
    await window.keyboard.press("Escape");

    // Not found where it looked: the card names the scope, and Search all Documents widens it.
    await pointAndClick(window, marks.nth(1));
    await expect(card.getByTestId("claim-nothing")).toContainText(
      "No passage found in “Harbour times”",
    );
    await expect(await checkedIn()).toHaveCount(0);
    await closeMenu();
    await pointAndClick(window, card.getByTestId("claim-search-all"));
    await expect(marks.nth(1)).toHaveAttribute("data-check", "supported", { timeout: 60_000 });
    await window.keyboard.press("Escape");
    await markShownFor(window, marks.nth(1));
    await pointAndClick(window, marks.nth(1));
    await expect(await checkedIn()).toHaveText("Checked against “All Documents”");
    await closeMenu();
    await window.keyboard.press("Escape");

    // In Chinese, the same scope lines show under About this check.
    await setLanguage(window, "zh-CN");
    await markShownFor(window, marks.first());
    await pointAndClick(window, marks.first());
    await expect(await checkedIn()).toHaveText("已对照“Harbour times”核对");
    await closeMenu();
    await window.keyboard.press("Escape");
    await markShownFor(window, marks.nth(1));
    await pointAndClick(window, marks.nth(1));
    await expect(await checkedIn()).toHaveText("已对照“全部文档”核对");
    await closeMenu();
    await window.keyboard.press("Escape");

    // Removing the Note's scope chip widens the Note: the check made in the one Document needs a
    // re-check, while the check already made against All Documents stays supported.
    await pointAndClick(window, focusedScopeRemove(window));
    await expect(marks.first()).toHaveAttribute("data-check", "needs-recheck", { timeout: 30_000 });
    await expect(marks.nth(1)).toHaveAttribute("data-check", "supported");
    await pointAndClick(window, marks.first());
    await expect(card.getByTestId("claim-reason")).toHaveText("这篇笔记的搜索范围已更改。");
  } finally {
    await app.close();
  }
});

test("clearing a Note's narrowed Document scope returns to its Folder or All Documents, by mouse or keyboard, in English and Chinese", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launched();
  try {
    const { mindId, harbourId } = await twoDocumentsAndScopedNote(window);
    const chip = focusedScopeChip(window);
    const remove = focusedScopeRemove(window);
    const narrowToHarbour = async () => {
      await saveNoteScope(window, mindId, {
        folderIds: [],
        tagIds: [],
        documentIds: [harbourId],
      });
      await expect(chip).toContainText("Harbour times");
      await expect(remove).toBeVisible();
    };
    const fileMind = async (folderId: string | null) =>
      (await coreOf(window)).evaluate(
        (core, place) => core.moveToFolder({ mindIds: [place.mindId], folderId: place.folderId }),
        { mindId, folderId },
      );

    // Unfiled Note: removing the Document chip clears it back to All Documents (mouse and Enter).
    await expect(chip).toContainText("Harbour times");
    await expect(remove).toHaveAccessibleName(
      translate("en", "scope.chip.remove", { name: "Harbour times" }),
    );
    await pointAndClick(window, remove);
    await expect(remove).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-scope-kind", "all");

    await narrowToHarbour();
    await remove.focus();
    await window.keyboard.press("Enter");
    await expect(remove).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-scope-kind", "all");

    // Filed in a Folder that holds a Document: removing a narrowed Document chip widens to All
    // Documents by mouse or keyboard, and in Chinese Space clears both a Folder chip and a Document chip.
    const folderId = await (await coreOf(window)).evaluate(
      async (core, documentId) => {
        const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
        await core.moveToFolder({ documentIds: [documentId], folderId: folder.id });
        return folder.id;
      },
      await documentIdOf(window, "Seabirds"),
    );
    await fileMind(folderId);

    await narrowToHarbour();
    await pointAndClick(window, remove);
    await expect(remove).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-scope-kind", "all");

    await narrowToHarbour();
    await remove.focus();
    await window.keyboard.press("Enter");
    await expect(remove).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-scope-kind", "all");

    await setLanguage(window, "zh-CN");
    await fileMind(null);
    await saveNoteScope(window, mindId, {
      folderIds: [folderId],
      tagIds: [],
      documentIds: [],
    });
    await expect(chip).toContainText("Harbours");
    await expect(remove).toHaveAccessibleName(
      translate("zh-CN", "scope.chip.remove", { name: "Harbours" }),
    );
    await remove.focus();
    await window.keyboard.press("Space");
    await expect(remove).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-scope-kind", "all");

    await narrowToHarbour();
    await expect(remove).toHaveAccessibleName(
      translate("zh-CN", "scope.chip.remove", { name: "Harbour times" }),
    );
    await remove.focus();
    await window.keyboard.press("Space");
    await expect(remove).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-scope-kind", "all");
  } finally {
    await app.close();
  }
});

test("when the Note's own scope holds nothing, the check says so and offers all Documents or changing the scope, in English and Chinese, and an empty Library asks to add Documents", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launched();
  try {
    await twoDocumentsAndScopedNote(window);
    const removeDoc = async (name: string) => {
      const id = await documentIdOf(window, name);
      await (await coreOf(window)).evaluate(
        (core, documentId) => core.deleteDocument(documentId),
        id,
      );
      await expectNoDocument(window, name);
    };
    await removeDoc("Harbour times");

    const marks = window.getByTestId("claim-mark");
    await checkNote(window);
    const card = window.getByTestId("check-card");
    await expect(card).toBeVisible({ timeout: 30_000 });
    const problem = card.getByTestId("checks-problem");
    await expect(problem).toContainText(
      "Nothing to check against: the Document this note’s Search scope names was deleted.",
    );
    await expect(problem.getByTestId("checks-change-scope")).toHaveText("Change the Search scope…");
    await expect(marks).toHaveCount(0);

    // Check against all Documents checks this once while keeping the Note's chosen scope chip.
    await pointAndClick(window, problem.getByTestId("checks-check-all"));
    await expect(marks).toHaveCount(2, { timeout: 60_000 });
    await expect(marks.nth(1)).toHaveAttribute("data-check", "supported", { timeout: 60_000 });
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
    await expect(focusedScopeChip(window)).toHaveAttribute("data-deleted", "");

    // In Chinese, adding an unchecked sentence and checking again via ⌘K hits the Note's deleted
    // scope again; Change the Search scope moves focus to the Note's scope-chip remove control.
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await setLanguage(window, "zh-CN");
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.press("End");
    await window.keyboard.type(" Fog settles in the bay by dusk.");
    await expect(editor).toContainText("Fog settles in the bay by dusk.");
    await runCommand(window, "mind.checkEverySentence", translate("zh-CN", "mindCheck.every"));
    await expect(card).toBeVisible({ timeout: 30_000 });
    const zhProblem = card.getByTestId("checks-problem");
    await expect(zhProblem).toContainText("没有可核对的文档：这篇笔记的搜索范围中的文档已删除。");
    await pointAndClick(window, zhProblem.getByTestId("checks-change-scope"));
    await expect(card).toHaveCount(0);
    await expect(focusedScopeRemove(window)).toBeFocused();

    // Clearing the scope chip and deleting the last remaining Document: Check asks to add Documents.
    await window.keyboard.press("Enter");
    await expect(focusedScopeRemove(window)).toHaveCount(0);
    await removeDoc("Seabirds");
    await runCommand(window, "mind.check", translate("zh-CN", "mindCheck.command"));
    await expect(card).toBeVisible({ timeout: 30_000 });
    const empty = card.getByTestId("checks-problem");
    await expect(empty).toContainText("没有可核对的文档：请先添加文档。");
    await expect(empty.getByTestId("checks-add-files")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("a Note imported from a Word file isn't supported by its own file, and the card says the copy was left out, in English and Chinese", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launched();
  try {
    await writeFile(join(sources, "Seabirds.txt"), `${ELSEWHERE}\n`);
    await addDocuments(window, [join(sources, "Seabirds.txt")]);
    await importWordFile(
      app,
      window,
      sources,
      "Draft memo.docx",
      wordFile({ body: wordParagraph(OWN) }),
    );
    await expectDocumentStatus(window, "Draft memo");

    await checkNote(window);
    const mark = window.getByTestId("claim-mark");
    await expect(mark).toHaveAttribute("data-check", "unsupported", { timeout: 60_000 });
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
    await motionSettled(window);
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await expect(card.getByTestId("claim-left-out")).toHaveText(
      "Also in “Draft memo”, the file this note was imported from: not counted",
    );
    await window.keyboard.press("Escape");

    await setLanguage(window, "zh-CN");
    await pointAndClick(window, mark);
    await expect(card.getByTestId("claim-left-out")).toHaveText(
      "也出现在“Draft memo”（导入这篇笔记的文件）中，未计为依据",
    );
  } finally {
    await app.close();
  }
});

// protects=an export of a Note is no evidence for another Note until Count it, and Check again then checks the sentence against it; fails_when=Count it leaves the old result with no way on, or the sentence can't be supported by the file the User counted
test("a sentence only an exported Note's file says is checked again once the User counts that file", async () => {
  test.setTimeout(120_000);
  const papers = join(sources, "Papers");
  await mkdir(papers);
  await writeFile(join(papers, "Seabirds.txt"), `${ELSEWHERE}\n`);
  const { app, window } = await launched();
  try {
    await window.evaluate(async (path) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const linked = await core.addLinkedFolder(path);
      await core.setLinkedFolderWriting(linked.id, true);
    }, papers);
    await setOutputLocation(window, papers);
    const written = await writeNote(window, "Harbour times", [{ text: OWN }]);
    await openFromAllByKey(window, `mind:${written}`);
    await exportFromMenu(window);
    await expect(window.getByTestId("export-done")).toContainText(
      savedLine("Harbour times.docx", papers),
    );
    await expect
      .poll(
        async () => (await (await coreOf(window)).evaluate((core) => core.listDocuments())).length,
      )
      .toBe(2);
    await expectDocumentStatus(window, "Harbour times");

    const mindId = await writeNote(window, "Harbour memo", [{ text: OWN }, { text: ELSEWHERE }]);
    await openFromAllByKey(window, `mind:${mindId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
    await checkNote(window);
    const mark = window.getByTestId("claim-mark").first();
    await expect(mark).toHaveAttribute("data-check", "unsupported", { timeout: 60_000 });
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
    await window.keyboard.press("Escape");
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await expect(card.getByTestId("claim-left-out")).toContainText(
      translate("en", "evidence.excluded.ownFile", { name: "Harbour times" }),
    );
    await pointAndClick(window, card.getByTestId("count-it"));
    await expect(card.getByTestId("claim-counted")).toContainText(
      translate("en", "evidence.counted", { name: "Harbour times" }),
    );
    await pointAndClick(window, card.getByTestId("claim-counted-again"));
    await expect(mark).toHaveAttribute("data-check", "supported", { timeout: 60_000 });
  } finally {
    await app.close();
  }
});

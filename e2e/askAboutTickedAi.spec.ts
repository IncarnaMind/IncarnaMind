import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge, NOT_IN_A_FOLDER_ID } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  allItem,
  fromFolderMenu,
  openAll,
  openFolderInAll,
  openFromAllByKey,
  showAllAs,
} from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  createDataFolder,
  expectHomeInFront,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

const STILLS_DIR = process.env.INCARNAMIND_STILLS_DIR;

async function setTheme(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(
    (theme) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance: theme },
      }),
    appearance,
  );
  await expect
    .poll(() =>
      window.evaluate(() => document.documentElement.getAttribute("data-theme") ?? "light"),
    )
    .toBe(appearance);
}

async function captureStill(
  app: ElectronApplication,
  window: Page,
  name: string,
  width = 900,
): Promise<void> {
  if (!STILLS_DIR) return;
  await mkdir(STILLS_DIR, { recursive: true });
  for (const lang of ["en", "zh-CN"] as const) {
    await setLanguage(window, lang);
    for (const theme of ["light", "dark"] as const) {
      await setTheme(window, theme);
      await setWindowSize(app, window, width, 760);
      await window.waitForTimeout(150);
      await window.screenshot({
        path: join(STILLS_DIR, `${name}-${lang}-${theme}-${width}.png`),
        animations: "disabled",
      });
    }
  }
  await setLanguage(window, "en");
  await setTheme(window, "light");
  await setWindowSize(app, window, 1280, 820);
}

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

let dataDir: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
});

test("ticked-only AI handles scoped Folder and 2-Document asks, follow-ups, Check, scope removal, beyond-reach Check, and paused Connect AI agents (#4275)", async () => {
  test.setTimeout(180_000);
  const sources = await mkdtemp(join(tmpdir(), "incarnamind-4275-e2e-"));
  const bin = await realpath(await createDataFolder());
  const modeFile = join(bin, "mode");
  try {
    await writeFile(
      join(bin, "claude"),
      `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
    );
    await chmod(join(bin, "claude"), 0o755);
    await writeFile(modeFile, "summary");

    const harbourFile = join(sources, "Harbour.txt");
    const estuaryFile = join(sources, "Estuary.txt");
    const desertFile = join(sources, "Desert.txt");
    await writeFile(
      harbourFile,
      "The 07:40 crossing from Kestrel Bay passes the harbour beacon and leaves late most weeks because freight vans load first.\n",
    );
    await writeFile(estuaryFile, "Commuters miss the 08:15 train when the ferry is delayed.\n");
    await writeFile(desertFile, "The desert beacon runs on solar panels year round.\n");

    const launched = await launchApp(dataDir, {
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
    });
    app = launched.app;
    const window = launched.window;
    await setWindowSize(launched.app, window, 1280, 820);
    await acceptPlainTextKeys(window);
    await addDocuments(window, [harbourFile, estuaryFile, desertFile]);

    const seeded = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const harbour = await bridge.createLibraryGroup({ name: "Harbour pack", description: "" });
      const other = await bridge.createLibraryGroup({ name: "Other pack", description: "" });
      const docs = await bridge.listDocuments();
      const harbourDoc = docs.find((each) => each.name === "Harbour");
      const estuaryDoc = docs.find((each) => each.name === "Estuary");
      const desertDoc = docs.find((each) => each.name === "Desert");
      if (!harbourDoc || !estuaryDoc || !desertDoc) throw new Error("Seeded documents missing.");
      await bridge.moveToFolder({
        documentIds: [harbourDoc.id, estuaryDoc.id],
        mindIds: [],
        folderId: harbour.id,
      });
      await bridge.moveToFolder({
        documentIds: [desertDoc.id],
        mindIds: [],
        folderId: other.id,
      });
      const after = await bridge.setOwnAiProgram("claude-code", true);
      const claudeCode = after.pairings.find((each) => each.client === "claude-code");
      if (!claudeCode) throw new Error("Claude Code pairing missing.");
      return {
        harbourId: harbour.id,
        otherId: other.id,
        harbourDocId: harbourDoc.id,
        estuaryDocId: estuaryDoc.id,
        desertDocId: desertDoc.id,
        claudeCodeId: claudeCode.id,
      };
    });

    const readRequests = async (): Promise<string[]> => {
      try {
        const raw = await readFile(`${modeFile}.prompts`, "utf8");
        return raw
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => JSON.parse(line) as string);
      } catch {
        return [];
      }
    };

    const promptContaining = async (needle: string): Promise<string> => {
      let found = "";
      await expect
        .poll(
          async () => {
            found = (await readRequests()).find((each) => each.includes(needle)) ?? "";
            return found;
          },
          { timeout: 20_000 },
        )
        .not.toBe("");
      return found;
    };

    // Flow A: Ask about 2 Documents -> Home with 2 chips -> Send -> Scoped Note -> Follow-up -> Check -> Remove chip to widen.
    await openAll(window);
    await showAllAs(window, "list");
    await openFolderInAll(window, "Harbour pack");
    for (const name of ["Harbour", "Estuary"]) {
      await pointAndClick(window, allItem(window, name).getByTestId("all-open"), {
        modifiers: ["ControlOrMeta"],
      });
    }
    await pointAndClick(window, allItem(window, "Harbour").getByTestId("all-open"), {
      button: "right",
    });
    const manyAsk = window
      .getByTestId("document-file-actions")
      .filter({ visible: true })
      .getByTestId("document.ask");
    await expect(manyAsk).toHaveText("Ask about these 2 Documents");
    await manyAsk.click();

    await expect(window.getByTestId("home")).toBeVisible();
    await expect(window.getByTestId("home-ask-input")).toBeFocused();
    await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(2);

    await window.getByTestId("home-ask-input").fill("Summarize these ferry logs");
    await window.keyboard.press("Enter");

    const notePane = window.locator('[data-testid="tab-group"][data-focused]');
    await expect(frontMind(window)).toBeVisible({ timeout: 20_000 });
    const scopeChip = notePane.getByTestId("note-ask-scope-chip");
    await expect(scopeChip).toHaveCount(1);
    await expect(scopeChip).toContainText("2 Documents");
    await expect(scopeChip).toHaveAttribute("title", /Harbour.*Estuary|Estuary.*Harbour/);
    await expect(notePane).toContainText("The 07:40 crossing from Kestrel Bay", {
      timeout: 30_000,
    });
    const req1 = await promptContaining("Summarize these ferry logs");
    expect(req1).toContain("This note's Search scope is narrowed to:");
    expect(req1).toContain("Harbour");
    expect(req1).toContain("Estuary");
    expect(req1).not.toContain("Desert");

    // Follow-up in the same Note keeps the Note's scope.
    await writeFile(modeFile, "explain");
    const noteInput = notePane.getByTestId("note-ask-input");
    await noteInput.click();
    await noteInput.fill("What else do these say?");
    await window.keyboard.press("Enter");
    const req2 = await promptContaining("What else do these say?");
    expect(req2).toContain("This note's Search scope is narrowed to:");
    expect(req2).toContain("Harbour");
    expect(req2).toContain("Estuary");

    // Check on the scoped Note succeeds when the AI's reach covers its scope.
    await writeFile(modeFile, "check");
    await checkNote(window, notePane);
    await expect(notePane.getByTestId("claim-mark").first()).toBeVisible({ timeout: 30_000 });

    // Removing the scope chip on the Note's foot widens subsequent turns at once.
    await notePane.getByTestId("note-ask-scope-remove").click();
    await expect(notePane.getByTestId("note-ask-scope-remove")).toHaveCount(0);
    await expect(scopeChip).toHaveAttribute("data-scope-kind", "all");
    await writeFile(modeFile, "explain");
    await noteInput.click();
    await noteInput.fill("Now look across everything.");
    await window.keyboard.press("Enter");
    const req3 = await promptContaining("Now look across everything.");
    expect(req3).not.toContain("This note's Search scope is narrowed to:");

    // Flow B: Ask about a Folder -> Home with 1 Folder chip -> Send -> Note filed in Harbour pack with Folder chip.
    // The AI calls `search` with no `folderIds` ("search-default"): default search stays inside Harbour pack
    // (returns Harbour, never Desert) until the scope chip is removed, after which both Harbour and Desert return.
    await writeFile(modeFile, "search-default");
    await openAll(window);
    await openFolderInAll(window, "Harbour pack");
    await fromFolderMenu(window, "folder.ask");
    await expect(window.getByTestId("home")).toBeVisible();
    await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(1);
    await expect(window.getByTestId("home-ask-scope-chip").first()).toContainText("Harbour pack");
    await window.getByTestId("home-ask-input").fill("Search beacons in Harbour pack");
    await window.keyboard.press("Enter");
    await expect(frontMind(window)).toBeVisible({ timeout: 20_000 });
    const folderNoteId = await frontMind(window).getAttribute("data-mind-id");
    expect(folderNoteId).toBeTruthy();
    await expect(notePane.getByTestId("note-ask-scope-chip")).toContainText("Harbour pack");
    const folderNoteFolder = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.listMinds()).find((each) => each.id === id)?.folderId ?? null;
    }, folderNoteId);
    expect(folderNoteFolder).toBe(seeded.harbourId);
    const req4 = await promptContaining("Search beacons in Harbour pack");
    expect(req4).toContain("Folder “Harbour pack”");
    await pointAndClick(window, notePane.getByTestId("note-ask-handle-toggle"));
    const searchReplies = notePane.getByTestId("note-column-reply");
    await expect(searchReplies.last()).toContainText("SEARCH_DEFAULT_DOCS: Harbour", {
      timeout: 20_000,
    });
    await expect(searchReplies.last()).not.toContainText("Desert");

    // Removing the Folder chip widens default search to include Desert too.
    await notePane.getByTestId("note-ask-scope-remove").click();
    await expect(notePane.getByTestId("note-ask-scope-remove")).toHaveCount(0);
    await expect(notePane.getByTestId("note-ask-scope-chip")).toHaveAttribute(
      "data-scope-kind",
      "all",
    );
    await notePane.getByTestId("note-ask-input").click();
    await notePane.getByTestId("note-ask-input").fill("Search beacons everywhere now");
    await window.keyboard.press("Enter");
    await expect(searchReplies.last()).toContainText("Desert", { timeout: 20_000 });
    await expect(searchReplies.last()).toContainText("Harbour");

    // Flow C (#4292 item 1): Partial-Folder ticked AI on a scoped Note containing a Document outside reach:
    // shows a quiet standing line by the scope chip (never the generic error toast), does not cover
    // the scope chip or Send at 900 px, and clears as soon as its cause goes.
    await writeFile(modeFile, "explain");
    const beyondMindId = await window.evaluate(
      async ({ claudeCodeId, harbourId, harbourDocId, desertDocId }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateAgent(claudeCodeId, { folderIds: [harbourId] });
        const created = await bridge.createMind({
          title: "Cross-folder scoped note",
          folderId: harbourId,
          scope: { folderIds: [], tagIds: [], documentIds: [harbourDocId, desertDocId] },
        });
        return created.id;
      },
      seeded,
    );
    await openFromAllByKey(window, `mind:${beyondMindId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", beyondMindId);
    const scopeOutside = notePane.getByTestId("note-ask-scope-outside");
    await expect(scopeOutside).toBeVisible({ timeout: 20_000 });
    await expect(scopeOutside).toContainText("Claude Code wasn’t given this Document");
    await expect(scopeOutside.getByTestId("note-ask-scope-settings")).toHaveText("Settings › AI");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // At 900 px the quiet line sits cleanly under the scope chip and Send with zero overlap.
    await setWindowSize(launched.app, window, 900, 760);
    const overlapAt900 = await window.evaluate(() => {
      const pane = document.querySelector('[data-testid="tab-group"][data-focused]');
      const line = pane
        ?.querySelector('[data-testid="note-ask-scope-outside"]')
        ?.getBoundingClientRect();
      const chip = pane
        ?.querySelector('[data-testid="note-ask-scope-chip"]')
        ?.getBoundingClientRect();
      const send = pane?.querySelector('[data-testid="note-ask-send"]')?.getBoundingClientRect();
      if (!line || !chip || !send) return true;
      return line.top < chip.bottom - 1 || line.top < send.bottom - 1;
    });
    expect(overlapAt900).toBe(false);
    await setLanguage(window, "zh-CN");
    await expect(scopeOutside).toContainText("Claude Code 无权读取这个文档");
    await setLanguage(window, "en");
    await captureStill(launched.app, window, "item1-note-scope-outside", 900);

    // Sending a turn still raises no error toast.
    await notePane.getByTestId("note-ask-input").click();
    await notePane.getByTestId("note-ask-input").fill("Ask about both documents");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await expect(scopeOutside).toBeVisible();

    await writeFile(modeFile, "check");
    await notePane.locator(".ProseMirror").click();
    await window.keyboard.type("The desert beacon runs on solar panels year round.");
    await checkNote(window, notePane);
    await expect(
      notePane.getByTestId("checks-asked").or(notePane.getByTestId("checks-problem")).first(),
    ).toContainText("Claude Code", { timeout: 20_000 });
    await expect(notePane.getByTestId("claim-mark")).toHaveCount(0);

    // Clearing the scope chip removes the standing line immediately.
    await notePane.getByTestId("note-ask-scope-remove").click();
    await expect(scopeOutside).toHaveCount(0);

    // Flow D: Outside-only AI with "Connect AI agents" switched off -> distinct paused notice + Settings › AI.
    await window.evaluate(async ({ claudeCodeId, harbourId }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.disconnectAgent(claudeCodeId);
      await bridge.setAgentsEnabled(true);
      await bridge.connectAgent({ name: "Claude", folderIds: [harbourId], propose: true });
      await bridge.setAgentsEnabled(false);
    }, seeded);
    await openAll(window);
    await openFolderInAll(window, "Harbour pack");
    await fromFolderMenu(window, "folder.ask");
    const offNotice = window.getByTestId("error-notice").last();
    await expect(offNotice).toBeVisible();
    await expect(offNotice.getByTestId("error-notice-message")).toContainText(
      "Your AI is paused: “Connect AI agents” is off.",
    );
    await expect(offNotice.getByTestId("error-notice-action")).toHaveText("Settings › AI");
    await pointAndClick(window, offNotice.getByTestId("error-notice-dismiss"));
  } finally {
    await rm(sources, { recursive: true, force: true });
    await removeDataFolder(bin);
  }
});

test("deleted scope chips, unfiled-only AI cant-read before typing, and paused Note/Home foot lines in en and zh-CN (#4292)", async () => {
  test.setTimeout(180_000);
  const sources = await mkdtemp(join(tmpdir(), "incarnamind-4292-e2e-"));
  const bin = await realpath(await createDataFolder());
  const modeFile = join(bin, "mode");
  try {
    await writeFile(
      join(bin, "claude"),
      `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
    );
    await chmod(join(bin, "claude"), 0o755);
    await writeFile(modeFile, "explain");

    const harbourFile = join(sources, "Harbour.txt");
    const estuaryFile = join(sources, "Estuary.txt");
    const looseFile = join(sources, "Loose.txt");
    await writeFile(harbourFile, "The harbour beacon flashes every six seconds.\n");
    await writeFile(estuaryFile, "Estuary tides peak at noon.\n");
    await writeFile(looseFile, "Loose unfiled memo about quay repairs.\n");

    const launched = await launchApp(dataDir, {
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
    });
    app = launched.app;
    const window = launched.window;
    await setWindowSize(launched.app, window, 1280, 820);
    await acceptPlainTextKeys(window);
    await addDocuments(window, [harbourFile, estuaryFile, looseFile]);

    const seeded = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const harbour = await bridge.createLibraryGroup({ name: "Harbour pack", description: "" });
      const doomed = await bridge.createLibraryGroup({ name: "Doomed pack", description: "" });
      const docs = await bridge.listDocuments();
      const harbourDoc = docs.find((each) => each.name === "Harbour");
      const estuaryDoc = docs.find((each) => each.name === "Estuary");
      const looseDoc = docs.find((each) => each.name === "Loose");
      if (!harbourDoc || !estuaryDoc || !looseDoc) throw new Error("Seeded documents missing.");
      await bridge.moveToFolder({
        documentIds: [harbourDoc.id, estuaryDoc.id],
        mindIds: [],
        folderId: harbour.id,
      });
      const after = await bridge.setOwnAiProgram("claude-code", true);
      const claudeCode = after.pairings.find((each) => each.client === "claude-code");
      if (!claudeCode) throw new Error("Claude Code pairing missing.");
      const partialDeletedNote = await bridge.createMind({
        title: "Partially deleted scope note",
        folderId: harbour.id,
        scope: { folderIds: [], tagIds: [], documentIds: [harbourDoc.id, estuaryDoc.id] },
      });
      const deletedFolderNote = await bridge.createMind({
        title: "Deleted folder scope note",
        folderId: harbour.id,
        scope: { folderIds: [doomed.id], tagIds: [], documentIds: [] },
      });
      await bridge.deleteDocument(estuaryDoc.id);
      await bridge.deleteLibraryGroup(doomed.id);
      return {
        harbourId: harbour.id,
        looseDocId: looseDoc.id,
        claudeCodeId: claudeCode.id,
        partialDeletedNoteId: partialDeletedNote.id,
        deletedFolderNoteId: deletedFolderNote.id,
      };
    });

    const notePane = window.locator('[data-testid="tab-group"][data-focused]');

    // Item 2: Deleted Document in multi-Document scope AND deleted Folder show clearly on the chip.
    await openFromAllByKey(window, `mind:${seeded.partialDeletedNoteId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", seeded.partialDeletedNoteId);
    const partialChip = notePane.getByTestId("note-ask-scope-chip");
    await expect(partialChip).toBeVisible();
    await expect(partialChip).toHaveAttribute("data-has-deleted", "");
    await expect(partialChip).toContainText("2 Documents · 1 deleted");
    await setLanguage(window, "zh-CN");
    await expect(partialChip).toContainText("2 个文档 · 1 项已删除");
    await setLanguage(window, "en");
    await captureStill(launched.app, window, "item2-deleted-scope-chip", 900);

    await openFromAllByKey(window, `mind:${seeded.deletedFolderNoteId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", seeded.deletedFolderNoteId);
    const deletedFolderChip = notePane.getByTestId("note-ask-scope-chip");
    await expect(deletedFolderChip).toHaveAttribute("data-deleted", "");
    await expect(deletedFolderChip).toContainText("Deleted Folder");
    await setLanguage(window, "zh-CN");
    await expect(deletedFolderChip).toContainText("已删除的文件夹");
    await setLanguage(window, "en");

    // Item 3: AI given only "Not in a Folder", ticked, asked about an unfiled Document:
    // Home opens with the chip, NO input box, and says Claude Code reads the Document but not new
    // notes BEFORE typing (#4292).
    await window.evaluate(
      async ({ claudeCodeId, notInFolder }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateAgent(claudeCodeId, { folderIds: [notInFolder] });
      },
      { claudeCodeId: seeded.claudeCodeId, notInFolder: NOT_IN_A_FOLDER_ID },
    );
    await openAll(window);
    await showAllAs(window, "list");
    const looseRow = allItem(window, "Loose").getByTestId("all-open");
    await pointAndClick(window, looseRow, { button: "right" });
    await window
      .getByTestId("document-file-actions")
      .filter({ visible: true })
      .getByTestId("document.ask")
      .click();
    await expectHomeInFront(window);
    await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(1);
    await expect(window.getByTestId("home-ask-scope-chip").first()).toContainText("Loose");
    await expect(window.getByTestId("home-ask-input")).toHaveCount(0);
    await expect(window.getByTestId("home-ask-cant-read")).toContainText(
      "Claude Code can read this Document, not new notes",
    );
    await setLanguage(window, "zh-CN");
    await expect(window.getByTestId("home-ask-cant-read")).toContainText(
      "Claude Code 能读取这个文档，但无法读取新笔记",
    );
    await setLanguage(window, "en");
    await captureStill(launched.app, window, "item3-unfiled-cant-read-home", 900);

    // Item 6 & 7: Connected AI under Local mode and consent taken back shows its own paused line
    // (never "Asking needs your AI · Connect your AI") at both Home's foot and a Note's foot.
    await window.evaluate(
      async ({ claudeCodeId, allShared }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateAgent(claudeCodeId, { folderIds: [allShared] });
        await bridge.setLocalOnly(true);
      },
      { claudeCodeId: seeded.claudeCodeId, allShared: ALL_SHARED_ID },
    );
    await expect(window.getByTestId("home-foot-no-ai")).toContainText(
      "Your AI is paused: “Keep everything on this computer” is on.",
    );
    await expect(window.getByTestId("home-foot-no-ai")).not.toContainText("Asking needs your AI");
    await expect(window.getByTestId("home-foot-settings")).toHaveText("Settings › Privacy");

    await openFromAllByKey(window, `mind:${seeded.partialDeletedNoteId}`);
    await expect(notePane.getByTestId("note-ask-no-ai")).toContainText(
      "Your AI is paused: “Keep everything on this computer” is on.",
    );
    await expect(notePane.getByTestId("note-ask-no-ai")).not.toContainText("Asking needs your AI");
    await setLanguage(window, "zh-CN");
    await expect(notePane.getByTestId("note-ask-no-ai")).toContainText(
      "你的 AI 已暂停：已开启“所有内容都留在这台电脑上”。",
    );
    await setLanguage(window, "en");
    await captureStill(launched.app, window, "item6-paused-local-mode-note", 900);

    // Consent taken back in Privacy shows the updated Privacy-matching wording (never Connect your AI).
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setLocalOnly(false);
      await bridge.revokeConsent("hosted-agents", `agent:${id}`);
    }, seeded.claudeCodeId);
    await expect(notePane.getByTestId("note-ask-no-ai")).toContainText("Claude Code is paused");
    await expect(notePane.getByTestId("note-ask-settings")).toHaveText("Allow it in Privacy");
    await setLanguage(window, "zh-CN");
    await expect(notePane.getByTestId("note-ask-no-ai")).toContainText("Claude Code 已暂停");
    await expect(notePane.getByTestId("note-ask-settings")).toHaveText("在“隐私”中允许");
    await setLanguage(window, "en");
    await captureStill(launched.app, window, "item6-paused-consent-note", 900);

    // Missing program (re-allow consent, remove binary, relaunch): shows the missing-program line
    // (never "Asking needs your AI · Connect your AI" and never the listener-unreachable line).
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setOwnAiProgram("claude-code", true);
    });
    await launched.app.close();
    app = null;
    await rm(join(bin, "claude"), { force: true });
    const relaunched = await launchApp(dataDir, {
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
    });
    app = relaunched.app;
    const win2 = relaunched.window;
    await setWindowSize(relaunched.app, win2, 1280, 820);
    const notePane2 = win2.locator('[data-testid="tab-group"][data-focused]');
    await openFromAllByKey(win2, `mind:${seeded.partialDeletedNoteId}`);
    await expect(notePane2.getByTestId("note-ask-no-ai")).toContainText(
      "Claude Code wasn’t found on this computer",
    );
    await expect(notePane2.getByTestId("note-ask-no-ai")).not.toContainText("Asking needs your AI");
    await expect(notePane2.getByTestId("note-ask-no-ai")).not.toContainText("can’t be reached");
    await expect(notePane2.getByTestId("note-ask-settings")).toHaveText("Settings › AI");
    await setLanguage(win2, "zh-CN");
    await expect(notePane2.getByTestId("note-ask-no-ai")).toContainText(
      "此电脑上未找到 Claude Code",
    );
    await expect(notePane2.getByTestId("note-ask-no-ai")).not.toContainText("暂时无法连接");
    await expect(notePane2.getByTestId("note-ask-settings")).toHaveText("设置 › AI");
    await setLanguage(win2, "en");
    await captureStill(relaunched.app, win2, "item6-paused-missing-note", 900);
  } finally {
    await rm(sources, { recursive: true, force: true });
    await removeDataFolder(bin);
  }
});

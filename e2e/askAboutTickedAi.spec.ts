import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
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
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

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
    await expect(scopeChip).toHaveCount(0);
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
    await expect(notePane.getByTestId("note-ask-scope-chip")).toHaveCount(0);
    await notePane.getByTestId("note-ask-input").click();
    await notePane.getByTestId("note-ask-input").fill("Search beacons everywhere now");
    await window.keyboard.press("Enter");
    await expect(searchReplies.last()).toContainText("Desert", { timeout: 20_000 });
    await expect(searchReplies.last()).toContainText("Harbour");

    // Flow C: Partial-Folder ticked AI on a scoped Note containing a Document outside reach:
    // starting a turn shows the not-given notice naming Claude Code, and Check refuses beyond-reach.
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
    await notePane.getByTestId("note-ask-input").click();
    await notePane.getByTestId("note-ask-input").fill("Ask about both documents");
    await window.keyboard.press("Enter");
    const partialNotice = window.getByTestId("error-notice").last();
    await expect(partialNotice).toBeVisible({ timeout: 20_000 });
    await expect(partialNotice.getByTestId("error-notice-message")).toContainText(
      "Claude Code wasn’t given this Document",
    );
    await expect(partialNotice.getByTestId("error-notice-action")).toHaveText("Settings › AI");
    await pointAndClick(window, partialNotice.getByTestId("error-notice-dismiss"));
    await writeFile(modeFile, "check");
    await notePane.locator(".ProseMirror").click();
    await window.keyboard.type("The desert beacon runs on solar panels year round.");
    await checkNote(window, notePane);
    await expect(
      notePane.getByTestId("checks-asked").or(notePane.getByTestId("checks-problem")).first(),
    ).toContainText("Claude Code", { timeout: 20_000 });
    await expect(notePane.getByTestId("claim-mark")).toHaveCount(0);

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
  } finally {
    await rm(sources, { recursive: true, force: true });
    await removeDataFolder(bin);
  }
});

/**
 * End-to-end tests through Core's public interface for the automated review boxes on #4394
 * (Part 2 of #4392):
 * - Box 1: Other named Note (`INDEX.txt` lists `mindId`, instructions preserve the other-Note rule)
 * - Box 2: Effective Search scope (Note's own Folder default when readable; fallback when empty; saved All; explicit turn scope)
 * - Box 3: Non-`library` fallback folder name threaded into Check rules, Tool schemas, and server instructions
 * - Box 4: `sentMeanwhile` with a different Search scope runs next after its own layout (not handed to running program)
 * - Box 5: `sentMeanwhile` whose layout fails clears old files before delivery and reports `files-unavailable`
 * - Box 6: Other Note's mirrored copy refreshes immediately after edits even while `updatedAt` stands still
 * - Box 7: Program read event counts as a Document only when under our mirrored folder
 * - Box 9: Layout mismatch between planned and actual folder retries once, or fails cleanly if persistent
 * - Box 11: Clearing side always wired even when `--conversation-files` is OFF in a later launch
 * - Box 12: Local mode stops cloud Answers before any wait on disk; failed clear is reported and retryable
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_REL,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import {
  ALL_SHARED_ID,
  type NoteRequestStart,
  type NoteTurnEvent,
  type SearchScope,
} from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { setMindScope } from "../../src/shared/mindScope";
import { agentsAdapter, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, question, readMind, writeMind } from "../helpers/minds";
import { controlledModel, scriptedModels } from "../helpers/models";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  listTools(): Promise<{ tools: { name: string; description?: string; inputSchema?: unknown }[] }>;
  getInstructions?(): string | undefined;
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error("Expected started or sent turn");
  }
  const { turnId } = start;
  const done = () =>
    events.find(
      (each) =>
        each.turnId === turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
  const existing = done();
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${turnId} did not end in time`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

async function addDocToFolder(core: Core, filePath: string, folderId: string) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to process ${filePath}`);
  await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  options: {
    client?: OwnAiClient;
    conversationFiles?: boolean;
    storeOverride?: (base: ConversationFilesAdapter) => ConversationFilesAdapter;
    conversationsDir?: string;
    stateFile?: string;
    dataDir?: string;
  } = {},
) {
  const conversationsDir = options.conversationsDir ?? (await createTempDataFolder());
  const stateFile =
    options.stateFile ?? join(await createTempDataFolder(), "conversation-files-dirs.json");
  const runs: RunRequest[] = [];
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      runs.push(request);
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        const dir = request.conversation
          ? await folderFor(request.conversation.key)
          : conversationsDir;
        return await act(agent, request, dir);
      } finally {
        await agent.close?.();
      }
    },
  };
  const enabled = options.conversationFiles !== false;
  const baseStore = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
    stateFile,
  });
  const store = options.storeOverride ? options.storeOverride(baseStore) : baseStore;
  const started = await startAgentsCore(
    checkingModel({}),
    {
      ownAi: adapter,
      ...(enabled && { conversationFiles: true }),
      conversationFilesStore: store,
    },
    { modelSetUp: false },
  );
  const { core, dataDir } = started;
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  await core.setAgentsEnabled(true);
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const client: OwnAiClient = options.client ?? "claude-code";
  const connected = await core.connectAgent({
    name: `Agent-${client}`,
    client,
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  return { core, dataDir, conversationsDir, stateFile, runs, events, pairing: connected.pairing };
}

describe("conversationFiles automated review boxes (#4392)", () => {
  it("lists other Notes' mindIds and rules, follows effective Search scope, refreshes Note copies on stale updatedAt, and counts only mirrored-folder reads (Boxes 1, 2, 6, 7)", async () => {
    let seenInstructions = "";
    let turnIndex = 0;
    const seenIndexByTurn: string[] = [];
    const seenOtherNoteByTurn: string[] = [];
    let otherNoteId = "";

    const env = await setupEnv(async (agent, request, folder) => {
      turnIndex += 1;
      seenInstructions = request.instructions;
      const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      seenIndexByTurn.push(indexText);

      // Box 1: on turn 1, take the other Note's mindId from INDEX.txt and write to it via propose_changes.
      if (turnIndex === 1) {
        const match = indexText.match(/Other Target \| note \| mindId: ([^\s|]+)/);
        const targetId = match?.[1] ?? "";
        expect(targetId).toBe(otherNoteId);
        const noteRel = indexText.match(/^- (library\/[^\s|]+Other Target[^\s|]*)/m)?.[1] ?? "";
        seenOtherNoteByTurn.push(await readFile(join(folder, noteRel), "utf8"));
        const readOut = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
        );
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetId,
            version: readOut.version,
            changes: [{ paragraph: "¶end+", text: "Added from another conversation." }],
          },
        });
      }

      // Box 6 & Box 7: on turn 2, read updated Other Note copy AND emit a read event for a program's own file
      // with the same relative path outside `library/` (must NOT count as reading a Library Document).
      if (turnIndex === 2) {
        const noteRel = indexText.match(/^- (library\/[^\s|]+Other Target[^\s|]*)/m)?.[1] ?? "";
        seenOtherNoteByTurn.push(await readFile(join(folder, noteRel), "utf8"));
        // Program's own file with the same relative name (`FolderA/DocA.txt`, NOT `library/FolderA/DocA.txt`).
        request.progress?.({
          kind: "own",
          id: "fake-doc-read",
          action: { kind: "read", value: "FolderA/DocA.txt", inFolder: true },
          state: "going",
        });
        request.progress?.({
          kind: "own",
          id: "fake-doc-read",
          action: { kind: "read", value: "FolderA/DocA.txt", inFolder: true },
          state: "done",
        });
      }
      if (turnIndex === 3) {
        request.progress?.({
          kind: "own",
          id: "real-doc-read",
          action: {
            kind: "read",
            value: `${CONVERSATION_LIBRARY_DIR}/FolderB/DocB.txt`,
            inFolder: true,
          },
          state: "going",
        });
        request.progress?.({
          kind: "own",
          id: "real-doc-read",
          action: {
            kind: "read",
            value: `${CONVERSATION_LIBRARY_DIR}/FolderB/DocB.txt`,
            inFolder: true,
          },
          state: "done",
        });
      }
      return { kind: "finished", reply: `Turn ${turnIndex} done.` };
    });

    try {
      const folderA = await env.core.createLibraryGroup({ name: "FolderA", description: "" });
      const folderB = await env.core.createLibraryGroup({ name: "FolderB", description: "" });
      const emptyFolder = await env.core.createLibraryGroup({ name: "EmptyF", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "DocA.md", "Alpha content."),
        folderA.id,
      );
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "DocB.md", "Beta content."),
        folderB.id,
      );

      const otherNote = await env.core.createMind({ title: "Other Target", folderId: folderA.id });
      otherNoteId = otherNote.id;
      const otherClient = await connectToMind(env.core, otherNote.id);
      writeMind(otherClient, [note("Initial other note words.")]);
      await otherClient.settled();

      const mainNote = await env.core.createMind({ title: "Current Note", folderId: folderA.id });
      const mainClient = await connectToMind(env.core, mainNote.id);
      writeMind(mainClient, [note("Current note stays untouched.")]);
      await mainClient.settled();

      // Turn 1: no saved Search scope on mainNote in FolderA (which has DocA) -> effective scope is FolderA only!
      const s1 = await env.core.askInNote({
        mindId: mainNote.id,
        pairingId: env.pairing.id,
        words: "Write a line into Other Target.",
      });
      const e1 = await waitTurnEnded(env.core, s1, env.events);
      expect(e1.state).toBe("landed");
      // Box 1 checks: instructions keep the other-Note rule, Other Target changed, Current Note untouched.
      expect(seenInstructions).toContain("write into another Note by name");
      expect(seenInstructions).toContain("take its mindId from `library/INDEX.txt`");
      expect(seenIndexByTurn[0]).toContain(`Other Target | note | mindId: ${otherNote.id}`);
      expect(readMind(mainClient).textContent).toBe("Current note stays untouched.");
      // Box 2 check: DocA is in INDEX.txt, DocB (another Folder) is NOT.
      expect(seenIndexByTurn[0]).toContain("FolderA/DocA.txt");
      expect(seenIndexByTurn[0]).not.toContain("FolderB/DocB.txt");

      // Box 6: edit Other Target while forcing its DB updated_at to stand still -> Turn 2 MUST mirror fresh text.
      const db = openDatabase(join(env.dataDir, DATABASE_FILE));
      const frozenUpdatedAt =
        db.get<{ updated_at: string }>("SELECT updated_at FROM minds WHERE id = ?", [otherNote.id])
          ?.updated_at ?? "";
      writeMind(otherClient, [note("Edited immediately without moving updatedAt.")]);
      await otherClient.settled();
      db.run("UPDATE minds SET updated_at = ? WHERE id = ?", [frozenUpdatedAt, otherNote.id]);
      db.close();

      const convId = s1.kind === "started" ? s1.conversationId : "";
      const s2 = await env.core.askInNote({
        mindId: mainNote.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Check updated Other Target.",
      });
      const e2 = await waitTurnEnded(env.core, s2, env.events);
      expect(e2.state).toBe("landed");
      expect(seenOtherNoteByTurn[0]).toContain("Initial other note words.");
      expect(seenOtherNoteByTurn[1]).toContain("Edited immediately without moving updatedAt.");
      // Box 7 check: reading `FolderA/DocA.txt` (outside `library/`) did NOT record DocA as read (stays untouched).
      expect(e2.steps?.some((step) => step.kind === "call" && step.tool === "read_passages")).toBe(
        false,
      );
      expect(e2.reading?.documents ?? []).toMatchObject([{ name: "DocA", state: "untouched" }]);

      // Box 2 & Box 7 contrast: explicit per-turn Search scope for FolderB mirrors ONLY DocB,
      // and reading `library/FolderB/DocB.txt` (inside `library/`) DOES mark DocB as read/opened.
      const scopeB: SearchScope = { folderIds: [folderB.id], documentIds: [], tagIds: [] };
      const s3 = await env.core.askInNote({
        mindId: mainNote.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        scope: scopeB,
        words: "Now check FolderB.",
      });
      const e3 = await waitTurnEnded(env.core, s3, env.events);
      expect(seenIndexByTurn[2]).toContain("FolderB/DocB.txt");
      expect(seenIndexByTurn[2]).not.toContain("FolderA/DocA.txt");
      expect(e3.reading?.documents ?? []).toMatchObject([{ name: "DocB", state: "read" }]);

      // Box 2: saved "All Documents" scope mirrors BOTH DocA and DocB.
      setMindScope(mainClient.doc, { folderIds: [], documentIds: [], tagIds: [] });
      await mainClient.settled();
      const s4 = await env.core.askInNote({
        mindId: mainNote.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Check all Documents.",
      });
      await waitTurnEnded(env.core, s4, env.events);
      expect(seenIndexByTurn[3]).toContain("FolderA/DocA.txt");
      expect(seenIndexByTurn[3]).toContain("FolderB/DocB.txt");

      // Box 2: Note in an empty Folder with NO saved scope falls back to all reachable Documents.
      const emptyFolderNote = await env.core.createMind({
        title: "Empty Folder Note",
        folderId: emptyFolder.id,
      });
      const s5 = await env.core.askInNote({
        mindId: emptyFolderNote.id,
        pairingId: env.pairing.id,
        words: "Check fallback from empty folder.",
      });
      await waitTurnEnded(env.core, s5, env.events);
      expect(seenIndexByTurn[4]).toContain("FolderA/DocA.txt");
      expect(seenIndexByTurn[4]).toContain("FolderB/DocB.txt");

      otherClient.doc.destroy();
      mainClient.doc.destroy();
    } finally {
      await env.core.close();
    }
  });

  it("names the active fallback folder in Check rules, Tool schemas, and server instructions, and retries or fails on folder mismatch (Boxes 3 & 9)", async () => {
    let checkHow = "";
    let reportSchemaText = "";
    let proposeDesc = "";
    let serverInstructions = "";
    let reportMarked = 0;

    let injectRace = true;
    const env = await setupEnv(
      async (agent, request, folder) => {
        const listed = await agent.listTools();
        const reportTool = listed.tools.find((t) => t.name === "report_check");
        const proposeTool = listed.tools.find((t) => t.name === "propose_changes");
        reportSchemaText = JSON.stringify(reportTool?.inputSchema ?? {});
        proposeDesc = proposeTool?.description ?? "";
        serverInstructions = agent.getInstructions?.() ?? "";

        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const task = structured<{ task: string; how: string; sentences: { n: number }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        checkHow = task.how;

        const indexText = await readFile(
          join(folder, CONVERSATION_LIBRARY_FALLBACK_DIR, CONVERSATION_INDEX_FILE),
          "utf8",
        );
        const docRel =
          indexText.match(
            new RegExp(`^- (${CONVERSATION_LIBRARY_FALLBACK_DIR}/[^\\s|]+Fact[^\\s|]*)`, "m"),
          )?.[1] ?? "";
        expect(docRel).not.toBe("");
        const rep = structured<{ marked: number; unconfirmed: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: task.task,
              results: [
                {
                  n: task.sentences[0]?.n ?? 1,
                  verdict: "supported",
                  cites: [{ file: docRel, quote: "Berth 7 depth is 19 metres." }],
                },
              ],
            },
          }),
        );
        reportMarked = rep.marked;
        expect(rep.unconfirmed).toEqual([]);
        return { kind: "finished", reply: "Checked using fallback folder." };
      },
      {
        // Box 9a: User creates `library/` right between resolveTarget and sync -> store claims fallback, prepare retries!
        storeOverride: (base) => ({
          ...base,
          async resolveTarget(key) {
            const t = await base.resolveTarget?.(key);
            if (t && injectRace) {
              injectRace = false;
              await mkdir(join(t.conversationDir, CONVERSATION_LIBRARY_DIR), { recursive: true });
              await writeFile(
                join(t.conversationDir, CONVERSATION_LIBRARY_DIR, "user.txt"),
                "USER_RACE_FILE",
                "utf8",
              );
            }
            return t ?? null;
          },
        }),
      },
    );

    try {
      const folder = await env.core.createLibraryGroup({ name: "Harbour", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        env.core,
        await writeSourceFile(src, "Fact.md", "Berth 7 depth is 19 metres."),
        folder.id,
      );
      const mind = await env.core.createMind({ title: "Fallback Check", folderId: folder.id });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [note("Berth 7 depth is 19 metres.")]);
      await client.settled();

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Check this note.",
        purpose: { kind: "check" },
      });
      const ended = await waitTurnEnded(env.core, start, env.events);
      expect(ended.state).toBe("landed");
      expect(reportMarked).toBe(1);
      // Box 3: Check rules, report_check file-quote schema, propose_changes, and server instructions name `incarnamind-library`.
      const bareLibrary = /(?<![-\w])library\//;
      expect(checkHow).toContain(`${CONVERSATION_LIBRARY_FALLBACK_DIR}/`);
      expect(checkHow).toContain(`${CONVERSATION_LIBRARY_FALLBACK_DIR}/INDEX.txt`);
      expect(checkHow).not.toMatch(bareLibrary);
      expect(reportSchemaText).toContain(`${CONVERSATION_LIBRARY_FALLBACK_DIR}/`);
      expect(reportSchemaText).not.toMatch(bareLibrary);
      expect(proposeDesc).toContain(`${CONVERSATION_LIBRARY_FALLBACK_DIR}/`);
      expect(proposeDesc).not.toMatch(bareLibrary);
      if (serverInstructions) {
        expect(serverInstructions).toContain(`${CONVERSATION_LIBRARY_FALLBACK_DIR}/`);
        expect(serverInstructions).not.toMatch(bareLibrary);
      }
      client.doc.destroy();
    } finally {
      await env.core.close();
    }

    // Box 9b: persistent mismatch (store keeps returning a different folder than planned) fails cleanly, never called done.
    let mismatchCalls = 0;
    const envMismatch = await setupEnv(
      async () => ({ kind: "finished", reply: "Fallback reply." }),
      {
        storeOverride: (base) => ({
          ...base,
          sync: async () => {
            mismatchCalls += 1;
            return { libraryDir: `unexpected-other-dir-${mismatchCalls}` };
          },
        }),
      },
    );
    try {
      const folder = await envMismatch.core.createLibraryGroup({
        name: "Mismatch",
        description: "",
      });
      const src = await createSourceFolder();
      await addDocToFolder(
        envMismatch.core,
        await writeSourceFile(src, "M.md", "Mismatch text."),
        folder.id,
      );
      const mind = await envMismatch.core.createMind({
        title: "Mismatch Note",
        folderId: folder.id,
      });
      const start = await envMismatch.core.askInNote({
        mindId: mind.id,
        pairingId: envMismatch.pairing.id,
        words: "Check mismatch.",
      });
      const ended = await waitTurnEnded(envMismatch.core, start, envMismatch.events);
      expect(ended.state).toBe("landed");
      expect(ended.problem).toBe("files-unavailable");
      expect(mismatchCalls).toBe(2);
    } finally {
      await envMismatch.core.close();
    }
  });

  it("holds a sentMeanwhile request with a different Search scope for the next run, and clears old files when a same-scope sentMeanwhile layout fails (Boxes 4 & 5)", async () => {
    let runCount = 0;
    let releaseRun1 = () => {};
    const run1Gate = new Promise<void>((resolve) => {
      releaseRun1 = resolve;
    });
    let run1Started = () => {};
    const run1Ready = new Promise<void>((resolve) => {
      run1Started = resolve;
    });
    const steeredPromptsRun1: string[] = [];
    const indexByRun: string[] = [];

    const env4 = await setupEnv(async (_agent, request, folder) => {
      runCount += 1;
      const myRun = runCount;
      indexByRun.push(await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8"));
      if (myRun === 1) {
        request.own?.meanwhile?.((_id, prompt) => {
          steeredPromptsRun1.push(typeof prompt === "function" ? prompt() : prompt);
        });
        run1Started();
        await run1Gate;
      }
      return { kind: "finished", reply: `Run ${myRun} finished.` };
    });

    try {
      const folderA = await env4.core.createLibraryGroup({ name: "ScopeA", description: "" });
      const folderB = await env4.core.createLibraryGroup({ name: "ScopeB", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(env4.core, await writeSourceFile(src, "A.md", "Alpha."), folderA.id);
      await addDocToFolder(env4.core, await writeSourceFile(src, "B.md", "Beta."), folderB.id);
      const mind = await env4.core.createMind({ title: "Scope Steer Note", folderId: folderA.id });

      const s1 = await env4.core.askInNote({
        mindId: mind.id,
        pairingId: env4.pairing.id,
        words: "First request in ScopeA.",
      });
      await run1Ready;
      const convId = s1.kind === "started" ? s1.conversationId : "";

      // Send meanwhile with a DIFFERENT Search scope (ScopeB) and click Send now -> must NOT steer into Run 1!
      const s2 = await env4.core.askInNote({
        mindId: mind.id,
        pairingId: env4.pairing.id,
        conversationId: convId,
        scope: { folderIds: [folderB.id], documentIds: [], tagIds: [] },
        words: "Second request in ScopeB.",
      });
      expect(s2.kind).toBe("sent");
      if (s2.kind === "sent") env4.core.sendNowInNote(convId, s2.turnId);
      await new Promise((r) => setTimeout(r, 80));
      expect(steeredPromptsRun1).toEqual([]);

      releaseRun1();
      const [e1, e2] = await Promise.all([
        waitTurnEnded(env4.core, s1, env4.events),
        waitTurnEnded(env4.core, s2, env4.events),
      ]);
      expect(e1.state).toBe("landed");
      expect(e2.state).toBe("landed");
      expect(runCount).toBe(2);
      expect(indexByRun[0]).toContain("ScopeA/A.txt");
      expect(indexByRun[0]).not.toContain("ScopeB/B.txt");
      expect(indexByRun[1]).toContain("ScopeB/B.txt");
      expect(indexByRun[1]).not.toContain("ScopeA/A.txt");
    } finally {
      await env4.core.close();
    }

    // Box 5: same-scope sentMeanwhile whose layout fails clears old files BEFORE delivery and reports files-unavailable.
    let failSync = false;
    let sawLibraryOnSteered: boolean | null = null;
    let steeredPromptText = "";
    let steeredArrived = () => {};
    const steeredWait = new Promise<void>((resolve) => {
      steeredArrived = resolve;
    });
    let run5ReadyResolve = () => {};
    const run5Ready = new Promise<void>((resolve) => {
      run5ReadyResolve = resolve;
    });

    const env5 = await setupEnv(
      async (_agent, request, folder) => {
        request.own?.meanwhile?.((id, prompt) => {
          sawLibraryOnSteered = existsSync(join(folder, CONVERSATION_LIBRARY_DIR));
          steeredPromptText = typeof prompt === "function" ? prompt() : prompt;
          request.progress?.({ kind: "taken", id });
          steeredArrived();
        });
        run5ReadyResolve();
        await steeredWait;
        return { kind: "finished", reply: "Steered reply without files." };
      },
      {
        storeOverride: (base) => ({
          ...base,
          async sync(key, items, idx, dir) {
            if (failSync) throw new Error("sent-sync-failed");
            return base.sync(key, items, idx, dir);
          },
        }),
      },
    );

    try {
      const folder = await env5.core.createLibraryGroup({ name: "SteerFail", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(env5.core, await writeSourceFile(src, "Old.md", "Old text."), folder.id);
      const mind = await env5.core.createMind({ title: "Steer Fail Note", folderId: folder.id });

      const s1 = await env5.core.askInNote({
        mindId: mind.id,
        pairingId: env5.pairing.id,
        words: "First turn.",
      });
      await run5Ready;
      const convId = s1.kind === "started" ? s1.conversationId : "";
      failSync = true;
      const s2 = await env5.core.askInNote({
        mindId: mind.id,
        pairingId: env5.pairing.id,
        conversationId: convId,
        words: "Second steered turn.",
      });
      expect(s2.kind).toBe("sent");
      if (s2.kind === "sent") env5.core.sendNowInNote(convId, s2.turnId);
      const e2 = await waitTurnEnded(env5.core, s2, env5.events);
      expect(sawLibraryOnSteered).toBe(false);
      expect(steeredPromptText).toContain("could not lay out");
      expect(e2.state).toBe("landed");
      expect(e2.problem).toBe("files-unavailable");
    } finally {
      await env5.core.close();
    }
  });

  it("clears files laid out in a switch-on launch even after restarting with the switch off, and stops cloud Answers before disk clear in Local mode (Boxes 11 & 12)", async () => {
    // Box 11: Launch #1 with switch ON lays out 5 conversations; Launch #2 with switch OFF clears all 5 via every trigger.
    const sharedDataDir = await createTempDataFolder();
    const sharedConvsDir = await createTempDataFolder();
    const sharedStateFile = join(sharedDataDir, "conversation-files-dirs.json");
    const folderFor = async (key: string) => {
      const dir = join(sharedConvsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const makeRunner = (): OwnAiRunner => ({
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      folder: folderFor,
      purge: async () => true,
      async run() {
        return { kind: "finished", reply: "Ready." };
      },
    });
    const openLaunch = async (conversationFiles: boolean) => {
      const store = createConversationFilesStore({
        folderOf: folderFor,
        conversationsRoot: () => sharedConvsDir,
        stateFile: sharedStateFile,
      });
      const core = startCore(sharedDataDir, {
        agents: await agentsAdapter(sharedDataDir),
        ownAi: makeRunner(),
        ...(conversationFiles && { conversationFiles: true }),
        conversationFilesStore: store,
      });
      core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
      return core;
    };

    const convIds: string[] = [];
    let noteToDeleteId = "";
    let pairingRevokeId = "";
    let pairingDisconnectId = "";
    const coreOn = await openLaunch(true);
    try {
      await coreOn.setAgentsEnabled(true);
      const folder = await coreOn.createLibraryGroup({ name: "Carry", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(
        coreOn,
        await writeSourceFile(src, "Carry.md", "Carry text."),
        folder.id,
      );

      const p1 = (
        await coreOn.connectAgent({
          name: "P1",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        })
      ).pairing;
      const p2 = (
        await coreOn.connectAgent({
          name: "P2",
          client: "opencode",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        })
      ).pairing;
      const p3 = (
        await coreOn.connectAgent({
          name: "P3",
          client: "codex",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        })
      ).pairing;
      pairingRevokeId = p1.id;
      pairingDisconnectId = p2.id;

      const eventsOn: NoteTurnEvent[] = [];
      coreOn.on("agents.noteTurn", (ev) => eventsOn.push(ev));

      // Create 5 separate conversations: [0] delete conv, [1] delete Note, [2] revoke consent (p1), [3] disconnect (p2), [4] local mode (p3).
      const m0 = await coreOn.createMind({ title: "M0", folderId: folder.id });
      const m1 = await coreOn.createMind({ title: "M1", folderId: folder.id });
      noteToDeleteId = m1.id;
      const m2 = await coreOn.createMind({ title: "M2", folderId: folder.id });
      const m3 = await coreOn.createMind({ title: "M3", folderId: folder.id });
      const m4 = await coreOn.createMind({ title: "M4", folderId: folder.id });
      const specs = [
        { mindId: m0.id, pairingId: p1.id },
        { mindId: m1.id, pairingId: p1.id },
        { mindId: m2.id, pairingId: p1.id },
        { mindId: m3.id, pairingId: p2.id },
        { mindId: m4.id, pairingId: p3.id },
      ];
      for (const spec of specs) {
        const s = await coreOn.askInNote({ ...spec, words: "Lay out." });
        await waitTurnEnded(coreOn, s, eventsOn);
        expect(s.kind).toBe("started");
        if (s.kind === "started") convIds.push(s.conversationId);
      }
      for (const id of convIds) {
        expect(
          existsSync(join(sharedConvsDir, id, CONVERSATION_LIBRARY_DIR, "Carry", "Carry.txt")),
        ).toBe(true);
      }
    } finally {
      await coreOn.close();
    }

    // Launch #2 with switch OFF: every clearing trigger still removes the files laid out above!
    const coreOff = await openLaunch(false);
    try {
      // (a) Delete conversation
      await coreOff.deleteNoteConversation(convIds[0] ?? "");
      expect(existsSync(join(sharedConvsDir, convIds[0] ?? "", CONVERSATION_LIBRARY_DIR))).toBe(
        false,
      );

      // (b) Move Note to Recently Deleted
      await coreOff.deleteMind(noteToDeleteId);
      expect(existsSync(join(sharedConvsDir, convIds[1] ?? "", CONVERSATION_LIBRARY_DIR))).toBe(
        false,
      );

      // (c) Disconnect pairing p2
      await coreOff.disconnectAgent(pairingDisconnectId);
      expect(existsSync(join(sharedConvsDir, convIds[3] ?? "", CONVERSATION_LIBRARY_DIR))).toBe(
        false,
      );

      // (d) Revoke consent on p1 clears convIds[2], leaving p3's convIds[4] intact.
      const revokedAt = await coreOff.revokeConsent("hosted-agents", `agent:${pairingRevokeId}`);
      await vi.waitFor(() => {
        expect(existsSync(join(sharedConvsDir, convIds[2] ?? "", CONVERSATION_LIBRARY_DIR))).toBe(
          false,
        );
      });
      expect(revokedAt).toBeTruthy();
      expect(existsSync(join(sharedConvsDir, convIds[4] ?? "", CONVERSATION_LIBRARY_DIR))).toBe(
        true,
      );

      // (e) Local mode clears remaining p3 convIds[4] even with the switch off.
      await coreOff.setLocalOnly(true);
      expect(existsSync(join(sharedConvsDir, convIds[4] ?? "", CONVERSATION_LIBRARY_DIR))).toBe(
        false,
      );
    } finally {
      await coreOff.close();
    }

    // Box 12: Local mode stops cloud Answers BEFORE waiting on disk clear, reports clear failure, and retries on next call.
    const localDataDir = await createTempDataFolder();
    const localConvsDir = await createTempDataFolder();
    const localStateFile = join(localDataDir, "conversation-files-dirs.json");
    const controlled = controlledModel();
    const models = scriptedModels(controlled.model);
    // Clear all clears each conversation in its own lane: one conversation here, one clear a press.
    let clearAllCalls = 0;
    let inLocalMode = false;
    let releaseClearAll = () => {};
    const clearAllGate = new Promise<void>((resolve) => {
      releaseClearAll = resolve;
    });
    let failNextClearAll = true;
    const baseStore12 = createConversationFilesStore({
      folderOf: async (key) => {
        const dir = join(localConvsDir, key);
        await mkdir(dir, { recursive: true });
        return dir;
      },
      conversationsRoot: () => localConvsDir,
      stateFile: localStateFile,
    });
    const core12 = startCore(localDataDir, {
      createChatModel: models.createChatModel,
      agents: await agentsAdapter(localDataDir),
      ownAi: {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => false,
        folder: async (key) => {
          const dir = join(localConvsDir, key);
          await mkdir(dir, { recursive: true });
          return dir;
        },
        purge: async () => true,
        run: async () => ({ kind: "finished", reply: "Done." }),
      },
      conversationFiles: true,
      conversationFilesStore: {
        ...baseStore12,
        async clear(key) {
          if (!inLocalMode) return baseStore12.clear(key);
          clearAllCalls += 1;
          if (clearAllCalls === 1) await clearAllGate;
          if (failNextClearAll) throw new Error("disk-clear-blocked");
          return baseStore12.clear(key);
        },
      },
    });
    try {
      core12.on("consent.requested", (req) => void core12.respondToConsent(req.requestId, true));
      await core12.setAgentsEnabled(true);
      const folder = await core12.createLibraryGroup({ name: "CloudF", description: "" });
      const src = await createSourceFolder();
      await addDocToFolder(core12, await writeSourceFile(src, "Cloud.md", "Cloud doc."), folder.id);
      const p = (
        await core12.connectAgent({
          name: "CloudAgent",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        })
      ).pairing;
      const events12: NoteTurnEvent[] = [];
      core12.on("agents.noteTurn", (ev) => events12.push(ev));
      const mind = await core12.createMind({ title: "Local Mode Note", folderId: folder.id });
      const s = await core12.askInNote({ mindId: mind.id, pairingId: p.id, words: "Lay out." });
      await waitTurnEnded(core12, s, events12);
      const convId = s.kind === "started" ? s.conversationId : "";
      expect(existsSync(join(localConvsDir, convId, CONVERSATION_LIBRARY_DIR))).toBe(true);

      // Set up a cloud chat provider and start an in-flight cloud Answer.
      const savedProvider = await core12.saveChatProvider({
        kind: "openai",
        modelId: "gpt-4o",
        apiKey: "sk-test",
      });
      if (savedProvider.service) await core12.allowDataFlow("chat", savedProvider.service.id);
      const mindClient = await connectToMind(core12, mind.id);
      const asked = question("Summarize the cloud doc?");
      writeMind(mindClient, [asked]);
      await mindClient.settled();
      const askResult = await core12.askQuestion({ mindId: mind.id, questionId: asked.attrs.id });
      expect(askResult.asked).toBe(true);
      if (!askResult.asked) throw new Error("Expected cloud answer to start");
      await controlled.requested();
      const answerStopped = new Promise<string>((resolve) => {
        const off = core12.on("answer.failed", (ev) => {
          if (ev.answerId === askResult.answerId) {
            off();
            resolve(ev.error.kind);
          }
        });
      });

      // Turn on Local mode while clearAll is blocked on clearAllGate: cloud Answer MUST stop BEFORE clearAll finishes!
      inLocalMode = true;
      const localPromise = core12.setLocalOnly(true);
      expect(await answerStopped).toBe("local-mode");
      expect(controlled.aborted).toBe(true);
      // Release clearAll -> attempt 1 throws -> setLocalOnly still resolves normally, reports via Activity (tool: null), folder stays on disk.
      releaseClearAll();
      await expect(localPromise).resolves.toMatchObject({ localOnly: true });
      expect(clearAllCalls).toBe(1);
      expect(existsSync(join(localConvsDir, convId, CONVERSATION_LIBRARY_DIR))).toBe(true);
      const clearFailures = (await core12.listAgentActivity(p.id)).filter(
        (a) => a.problem === "files-clear-failed",
      );
      expect(clearFailures).toHaveLength(1);
      expect(clearFailures[0]?.tool).toBeNull();

      // Retry setLocalOnly(true) even though Local mode is already on -> retries clearAll and succeeds!
      failNextClearAll = false;
      await core12.setLocalOnly(true);
      expect(clearAllCalls).toBe(2);
      expect(existsSync(join(localConvsDir, convId, CONVERSATION_LIBRARY_DIR))).toBe(false);
      mindClient.doc.destroy();
    } finally {
      await core12.close();
    }
  });
});

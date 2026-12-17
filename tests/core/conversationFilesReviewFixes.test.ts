/**
 * Regression tests for independent review findings on PR #4396 (#4392):
 * - Blocking 1: symlinked conversation folder, tampered out-of-root state record, symlinked owned subfolder
 * - Blocking 2a: unreadable/junk in-folder manifest with no app-data record is ignored (no error, no deletion)
 * - Blocking 2b: clear failure never rejects setLocalOnly or blocks conversation purge; reports via Activity
 * - Small point 1: corrupt app-data state file treated as empty (logged once), replaced on next save, walk still works
 * - Small point 2: files-clear-failed Activity entry carries no reading Tool name (`tool: null`)
 * - Switch-off parity: data folder that never enabled the switch creates no state file and no manifest
 */

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import type { Logger, OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import {
  type AgentActivity,
  ALL_SHARED_ID,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { activityWords } from "../../src/renderer/src/components/agents/agentWords";
import { translate } from "../../src/shared/i18n";
import { agentsAdapter, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { question, writeMind } from "../helpers/minds";
import { controlledModel, scriptedModels } from "../helpers/models";

const syncItem = (relPath: string, contentKey: string, text = "doc text") => ({
  relPath,
  contentKey,
  readContent: () => text,
});

function captureWarnings() {
  const warnings: { event: string; fields?: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: () => {},
    warn: (event, fields) => warnings.push({ event, fields }),
    error: () => {},
  };
  return { warnings, log };
}

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected started or sent turn, got ${start.kind}`);
  }
  const done = () =>
    events.find(
      (each) =>
        each.turnId === start.turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
  const existing = done();
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${start.turnId} did not end in time`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === start.turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

async function createVictimFolder() {
  const victim = await realpath(await createSourceFolder());
  await mkdir(join(victim, CONVERSATION_LIBRARY_DIR), { recursive: true });
  await writeFile(join(victim, CONVERSATION_LIBRARY_DIR, "user.txt"), "USER LIBRARY");
  await mkdir(join(victim, CONVERSATION_LIBRARY_FALLBACK_DIR), { recursive: true });
  await writeFile(join(victim, CONVERSATION_LIBRARY_FALLBACK_DIR, "user2.txt"), "USER 2");
  await writeFile(join(victim, "important.txt"), "USER FILE");
  return victim;
}

function expectVictimIntact(victim: string) {
  expect(existsSync(join(victim, CONVERSATION_LIBRARY_DIR, "user.txt"))).toBe(true);
  expect(existsSync(join(victim, CONVERSATION_LIBRARY_FALLBACK_DIR, "user2.txt"))).toBe(true);
  expect(existsSync(join(victim, "important.txt"))).toBe(true);
}

describe("conversationFiles review fixes (#4392)", () => {
  it("never deletes outside a conversation folder when replaced by a symlink, tampered out of root, or with a symlinked library subfolder (Blocking 1)", async () => {
    // 1a. Conversation folder replaced by symlink to a User folder: clear, clearAll, freshClear, freshClearAll, sync.
    for (const how of ["clear", "clearAll", "freshClear", "freshClearAll", "sync"] as const) {
      const root = await realpath(await createSourceFolder());
      const victim = await createVictimFolder();
      const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
      const { warnings, log } = captureWarnings();
      const mk = () =>
        createConversationFilesStore({
          folderOf: async (k) => join(root, k),
          conversationsRoot: () => root,
          stateFile,
          log,
        } as Parameters<typeof createConversationFilesStore>[0]);

      const store = mk();
      await mkdir(join(root, "c"), { recursive: true });
      await store.sync("c", [syncItem("F/D.txt", "k1", "SECRET")], "I\n");
      await rm(join(root, "c"), { recursive: true, force: true });
      await symlink(victim, join(root, "c"));

      if (how === "clear") await expect(store.clear("c")).rejects.toThrow();
      else if (how === "clearAll") await expect(store.clearAll()).rejects.toThrow();
      else if (how === "freshClear") await expect(mk().clear("c")).rejects.toThrow();
      else if (how === "freshClearAll") await expect(mk().clearAll()).rejects.toThrow();
      else {
        await expect(
          store.sync("c", [syncItem("F/D.txt", "k2", "SECRET2")], "I\n"),
        ).rejects.toThrow();
      }

      expectVictimIntact(victim);
      if (how !== "sync") {
        expect(warnings.length).toBeGreaterThan(0);
        const raw = JSON.parse(await readFile(stateFile, "utf8")) as {
          conversations: Record<string, unknown>;
        };
        expect(raw.conversations.c).toBeDefined();
      }
    }

    // 1b. App-data record naming a folder outside conversationsRoot removes nothing outside root,
    // keeps the record, rejects clear, logs, and still clears the verified current folder.
    {
      const root = await realpath(await createSourceFolder());
      const victim = await createVictimFolder();
      const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
      const { warnings, log } = captureWarnings();
      const mk = () =>
        createConversationFilesStore({
          folderOf: async (k) => join(root, k),
          conversationsRoot: () => root,
          stateFile,
          log,
        } as Parameters<typeof createConversationFilesStore>[0]);

      await mkdir(join(root, "c"), { recursive: true });
      await mk().sync("c", [syncItem("F/D.txt", "k1")], "I\n");
      const st = JSON.parse(await readFile(stateFile, "utf8")) as {
        version: 1;
        conversations: Record<string, { folder: string; libraryDir: string; fileCount: number }>;
      };
      if (st.conversations.c) st.conversations.c.folder = victim;
      await writeFile(stateFile, JSON.stringify(st));

      await expect(mk().clear("c")).rejects.toThrow();
      expectVictimIntact(victim);
      expect(existsSync(join(root, "c", CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(warnings.length).toBeGreaterThan(0);
      const after = JSON.parse(await readFile(stateFile, "utf8")) as {
        conversations: Record<string, unknown>;
      };
      expect(after.conversations.c).toBeDefined();
    }

    // 1c. Owned subfolder replaced by a symlink: removes ONLY the symlink itself, never the target folder.
    {
      const root = await realpath(await createSourceFolder());
      const victim = await createVictimFolder();
      const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
      const store = createConversationFilesStore({
        folderOf: async (k) => join(root, k),
        conversationsRoot: () => root,
        stateFile,
      });
      await mkdir(join(root, "c"), { recursive: true });
      await store.sync("c", [syncItem("F/D.txt", "k1")], "I\n");
      await rm(join(root, "c", CONVERSATION_LIBRARY_DIR), { recursive: true, force: true });
      await symlink(victim, join(root, "c", CONVERSATION_LIBRARY_DIR));

      await store.clear("c");
      expect(existsSync(join(root, "c", CONVERSATION_LIBRARY_DIR))).toBe(false);
      expectVictimIntact(victim);
    }
  });

  it("treats a corrupt app-data state file as empty (logged once), replaces it on next save, and still clears via in-folder records (Small point 1)", async () => {
    const root = await realpath(await createSourceFolder());
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const { warnings, log } = captureWarnings();
    const mk = () =>
      createConversationFilesStore({
        folderOf: async (k) => join(root, k),
        conversationsRoot: () => root,
        stateFile,
        log,
      } as Parameters<typeof createConversationFilesStore>[0]);

    // Sync two conversations, then truncate the state file.
    await mkdir(join(root, "c1"), { recursive: true });
    await mkdir(join(root, "c2"), { recursive: true });
    const s1 = mk();
    await s1.sync("c1", [syncItem("F/D1.txt", "k1")], "I1\n");
    await s1.sync("c2", [syncItem("F/D2.txt", "k2")], "I2\n");
    const rawState = await readFile(stateFile, "utf8");
    await writeFile(stateFile, rawState.slice(0, 15));

    // A fresh store with corrupt state clears via in-folder records without throwing and logs corrupt state once.
    const freshClearStore = mk();
    await freshClearStore.clear("c1");
    expect(existsSync(join(root, "c1", CONVERSATION_LIBRARY_DIR))).toBe(false);
    await freshClearStore.clearAll();
    expect(existsSync(join(root, "c2", CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(warnings.filter((w) => w.event.includes("corruptState"))).toHaveLength(1);

    // Sync on a corrupt state file succeeds and replaces the corrupt file with valid JSON.
    await writeFile(stateFile, "{corrupt");
    await mk().sync("c1", [syncItem("F/D3.txt", "k3")], "I3\n");
    const repaired = JSON.parse(await readFile(stateFile, "utf8")) as {
      version: number;
      conversations: Record<string, { libraryDir: string }>;
    };
    expect(repaired.version).toBe(1);
    expect(repaired.conversations.c1?.libraryDir).toBe(CONVERSATION_LIBRARY_DIR);
  });

  it("ignores unreadable in-folder manifest with no app-data record and keeps switch-off lifecycle equal to main (Blocking 2a)", async () => {
    const root = await realpath(await createSourceFolder());
    const stateDir = await createTempDataFolder();
    const stateFile = join(stateDir, "conversation-files-dirs.json");
    const folderFor = async (key: string) => {
      const dir = join(root, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    let writeJunkOnFirst = true;
    const adapter: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      folder: folderFor,
      purge: async () => true,
      async run(request) {
        const agent = (await connectLegacyAgent(request.server)) as unknown as {
          close?(): Promise<void>;
        };
        try {
          if (request.conversation) {
            const dir = await folderFor(request.conversation.key);
            await mkdir(join(dir, CONVERSATION_LIBRARY_DIR), { recursive: true });
            await writeFile(join(dir, CONVERSATION_LIBRARY_DIR, "mine.txt"), "program file");
            if (writeJunkOnFirst) {
              writeJunkOnFirst = false;
              await writeFile(join(dir, MANIFEST_FILE), "");
            }
          }
          return { kind: "finished", reply: "ok" };
        } finally {
          await agent.close?.();
        }
      },
    };
    const store = createConversationFilesStore({
      folderOf: (k) => join(root, k),
      conversationsRoot: () => root,
      stateFile,
    });
    const { core } = await startAgentsCore(checkingModel({}), {
      ownAi: adapter,
      conversationFiles: false,
      conversationFilesStore: store,
    });
    try {
      core.on("consent.requested", (r) => void core.respondToConsent(r.requestId, true));
      await core.setAgentsEnabled(true);
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (e) => events.push(e));
      const activity: AgentActivity[] = [];
      core.on("agents.activity", (a) => activity.push(a));

      const p = (
        await core.connectAgent({
          name: "OffAgent",
          client: "claude-code" as OwnAiClient,
          folderIds: [ALL_SHARED_ID],
          propose: true,
        })
      ).pairing;
      const m1 = await core.createMind({ title: "Junk Note", folderId: null });
      const m2 = await core.createMind({ title: "Clean Note", folderId: null });
      const s1 = await core.askInNote({ mindId: m1.id, pairingId: p.id, words: "hi 1" });
      await waitTurnEnded(core, s1, events);
      const s2 = await core.askInNote({ mindId: m2.id, pairingId: p.id, words: "hi 2" });
      await waitTurnEnded(core, s2, events);
      const conv1 = s1.kind === "started" ? s1.conversationId : "";
      const conv2 = s2.kind === "started" ? s2.conversationId : "";

      // Empty .incarnamind-library-manifest.json with no app-data record causes ZERO errors and ZERO Activity lines.
      await core.setLocalOnly(true);
      await core.setLocalOnly(true);
      await core.setLocalOnly(false);
      await core.deleteMind(m1.id);
      await core.deleteNoteConversation(conv2);
      await core.revokeConsent("hosted-agents", `agent:${p.id}`);
      await new Promise((r) => setTimeout(r, 300));

      expect(activity.filter((a) => a.problem === "files-clear-failed")).toEqual([]);
      expect(existsSync(stateFile)).toBe(false);
      expect(await readdir(stateDir)).toEqual([]);
      expect(existsSync(join(root, conv1, CONVERSATION_LIBRARY_DIR, "mine.txt"))).toBe(true);
      expect(existsSync(join(root, conv1, MANIFEST_FILE))).toBe(true);
      // Clean switch-off conversation never had a manifest created.
      expect(existsSync(join(root, conv2, MANIFEST_FILE))).toBe(false);
    } finally {
      await core.close();
    }
  });

  it("never rejects setLocalOnly or blocks conversation purge on clear failure, and records files-clear-failed Activity with tool: null (Blocking 2b & Small point 2)", async () => {
    const dataDir = await createTempDataFolder();
    const convsDir = await createTempDataFolder();
    const stateFile = join(dataDir, "conversation-files-dirs.json");
    const controlled = controlledModel();
    const models = scriptedModels(controlled.model);
    const purgedIds: string[] = [];
    // Clear all clears each conversation in its own lane, so Local mode's clears are counted here.
    let localClears = 0;
    let inLocalMode = false;
    let failClearSingle = true;
    let releaseClearAll = () => {};
    const clearAllGate = new Promise<void>((resolve) => {
      releaseClearAll = resolve;
    });

    const folderFor = async (key: string) => {
      const dir = join(convsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const baseStore = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => convsDir,
      stateFile,
    });
    const store: ConversationFilesAdapter = {
      ...baseStore,
      async clear(key) {
        if (inLocalMode) {
          localClears += 1;
          if (localClears === 1) await clearAllGate;
        }
        if (failClearSingle) throw new Error("single-clear-boom");
        return baseStore.clear(key);
      },
    };

    const core = startCore(dataDir, {
      createChatModel: models.createChatModel,
      agents: await agentsAdapter(dataDir),
      ownAi: {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => false,
        folder: folderFor,
        purge: async (key) => {
          purgedIds.push(key);
          return true;
        },
        run: async () => ({ kind: "finished", reply: "Done." }),
      },
      conversationFiles: true,
      conversationFilesStore: store,
    });

    try {
      core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Docs", description: "" });
      const src = await createSourceFolder();
      const [doc] = await addAndProcess(core, [await writeSourceFile(src, "D.md", "Cloud fact.")]);
      if (doc) await core.assignDocumentGroup(doc.id, folder.id);
      const pairing = (
        await core.connectAgent({
          name: "Agent1",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        })
      ).pairing;

      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (e) => events.push(e));
      const liveActivity: AgentActivity[] = [];
      core.on("agents.activity", (a) => liveActivity.push(a));

      const m1 = await core.createMind({ title: "N1", folderId: folder.id });
      const m2 = await core.createMind({ title: "N2", folderId: folder.id });
      const s1 = await core.askInNote({
        mindId: m1.id,
        pairingId: pairing.id,
        words: "Lay out 1.",
      });
      await waitTurnEnded(core, s1, events);
      const s2 = await core.askInNote({
        mindId: m2.id,
        pairingId: pairing.id,
        words: "Lay out 2.",
      });
      await waitTurnEnded(core, s2, events);
      const conv1 = s1.kind === "started" ? s1.conversationId : "";
      const conv2 = s2.kind === "started" ? s2.conversationId : "";
      expect(existsSync(join(convsDir, conv1, CONVERSATION_LIBRARY_DIR))).toBe(true);
      expect(existsSync(join(convsDir, conv2, CONVERSATION_LIBRARY_DIR))).toBe(true);

      // 2b part 1: deleteNoteConversation purges conversation records even when clear fails, resolves normally, and reports Activity with tool: null.
      await core.deleteNoteConversation(conv1);
      expect(purgedIds).toContain(conv1);
      const afterDeleteActivity = await core.listAgentActivity(pairing.id);
      const deleteFail = afterDeleteActivity.find((a) => a.problem === "files-clear-failed");
      expect(deleteFail).toBeDefined();
      expect(deleteFail?.tool).toBeNull();
      expect(liveActivity.find((a) => a.problem === "files-clear-failed")?.tool).toBeNull();
      if (deleteFail) {
        expect(activityWords(deleteFail, (k, p) => translate("en", k, p))).toContain(
          "Couldn’t remove",
        );
        expect(activityWords(deleteFail, (k, p) => translate("zh-CN", k, p))).toContain("未能清除");
      }

      // 2b part 2: setLocalOnly(true) stops cloud Answer BEFORE waiting on clearAll, resolves normally on clear failure,
      // reports files-clear-failed Activity with tool: null, and retries on the next setLocalOnly(true).
      const savedProvider = await core.saveChatProvider({
        kind: "openai",
        modelId: "gpt-4o",
        apiKey: "sk-test",
      });
      if (savedProvider.service) await core.allowDataFlow("chat", savedProvider.service.id);
      const mindClient = await connectToMind(core, m2.id);
      const asked = question("Summarize?");
      writeMind(mindClient, [asked]);
      await mindClient.settled();
      const askRes = await core.askQuestion({ mindId: m2.id, questionId: asked.attrs.id });
      expect(askRes.asked).toBe(true);
      if (!askRes.asked) throw new Error("Expected cloud answer");
      await controlled.requested();
      const stopped = new Promise<string>((resolve) => {
        const off = core.on("answer.failed", (ev) => {
          if (ev.answerId === askRes.answerId) {
            off();
            resolve(ev.error.kind);
          }
        });
      });

      inLocalMode = true;
      const localPromise = core.setLocalOnly(true);
      expect(await stopped).toBe("local-mode");
      expect(controlled.aborted).toBe(true);
      releaseClearAll();
      // Must NOT reject!
      await expect(localPromise).resolves.toMatchObject({ localOnly: true });
      const firstRound = localClears;
      expect(firstRound).toBeGreaterThanOrEqual(1);
      expect(existsSync(join(convsDir, conv2, CONVERSATION_LIBRARY_DIR))).toBe(true);
      const localFails = (await core.listAgentActivity(pairing.id)).filter(
        (a) => a.problem === "files-clear-failed",
      );
      expect(localFails.length).toBeGreaterThanOrEqual(2);
      for (const entry of localFails) {
        expect(entry.tool).toBeNull();
      }

      // Next setLocalOnly(true) retries clearAll and succeeds.
      failClearSingle = false;
      await expect(core.setLocalOnly(true)).resolves.toMatchObject({ localOnly: true });
      expect(localClears).toBeGreaterThan(firstRound);
      expect(existsSync(join(convsDir, conv2, CONVERSATION_LIBRARY_DIR))).toBe(false);
      await vi.waitFor(() => {
        expect(existsSync(join(convsDir, conv2, CONVERSATION_LIBRARY_DIR))).toBe(false);
      });
      mindClient.doc.destroy();
    } finally {
      await core.close();
    }
  });

  it("ends switch-off Local mode cleanly on a corrupt state file and records revokeConsent clear failure with tool: null (Small points 1 & 2)", async () => {
    const dataDir = await createTempDataFolder();
    const convsDir = await createTempDataFolder();
    const stateFile = join(dataDir, "conversation-files-dirs.json");
    await writeFile(stateFile, "{truncated-state");
    const folderFor = async (key: string) => {
      const dir = join(convsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const baseStore = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => convsDir,
      stateFile,
    });
    let failRevokeClear = false;
    const core = startCore(dataDir, {
      agents: await agentsAdapter(dataDir),
      ownAi: {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => false,
        folder: folderFor,
        purge: async () => true,
        run: async () => ({ kind: "finished", reply: "Done." }),
      },
      conversationFilesStore: {
        ...baseStore,
        async clear(key) {
          if (failRevokeClear) throw new Error("revoke-clear-boom");
          return baseStore.clear(key);
        },
      },
    });
    try {
      core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
      await core.setAgentsEnabled(true);
      const pairing = (
        await core.connectAgent({
          name: "RevokeAgent",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        })
      ).pairing;
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (e) => events.push(e));
      const mind = await core.createMind({ title: "Revoke Note", folderId: null });
      const s = await core.askInNote({ mindId: mind.id, pairingId: pairing.id, words: "Hi." });
      await waitTurnEnded(core, s, events);

      // Switch off + corrupt state file: setLocalOnly(true) ends without an error and records no Activity failure.
      await expect(core.setLocalOnly(true)).resolves.toMatchObject({ localOnly: true });
      await core.setLocalOnly(false);
      expect(
        (await core.listAgentActivity(pairing.id)).filter(
          (a) => a.problem === "files-clear-failed",
        ),
      ).toEqual([]);

      // When revokeConsent clear fails twice, the Activity row has tool: null (not "read_passages").
      failRevokeClear = true;
      await core.revokeConsent("hosted-agents", `agent:${pairing.id}`);
      await vi.waitFor(async () => {
        const rows = await core.listAgentActivity(pairing.id);
        expect(rows.some((a) => a.problem === "files-clear-failed")).toBe(true);
      });
      const failed = (await core.listAgentActivity(pairing.id)).find(
        (a) => a.problem === "files-clear-failed",
      );
      expect(failed?.tool).toBeNull();
    } finally {
      await core.close();
    }
  });

  // protects=with the switch off, an unrelated dataFlows.changed event performs zero conversation-file store operations and emits zero conversationFiles log lines for pairings without consent (matching main before #4394), while explicit hosted-agents revoke and switch-on dataFlows.changed still clear; fails_when=onDataFlowsChanged calls stopPairing without skipFilesClear when conversationFiles is off
  it("performs zero file operations or log lines for unconsented pairings on unrelated dataFlows.changed with the switch off (switch-off parity)", async () => {
    const dataDir = await createTempDataFolder();
    const convsDir = await createTempDataFolder();
    const stateDir = await createTempDataFolder();
    const stateFile = join(stateDir, "conversation-files-dirs.json");
    const folderFor = async (key: string) => {
      const dir = join(convsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const baseStore = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => convsDir,
      stateFile,
    });
    const ops: { op: string; key?: string }[] = [];
    const logs: { level: string; event: string }[] = [];
    const log: Logger = {
      info: (event) => logs.push({ level: "info", event }),
      warn: (event) => logs.push({ level: "warn", event }),
      error: (event) => logs.push({ level: "error", event }),
    };
    const store: ConversationFilesAdapter = {
      ...baseStore,
      async markPendingClear(key) {
        ops.push({ op: "markPendingClear", key });
        return baseStore.markPendingClear?.(key);
      },
      async clear(key) {
        ops.push({ op: "clear", key });
        return baseStore.clear(key);
      },
      async clearAll() {
        ops.push({ op: "clearAll" });
        return baseStore.clearAll();
      },
    };
    const core = startCore(dataDir, {
      agents: await agentsAdapter(dataDir),
      ownAi: {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => false,
        folder: folderFor,
        purge: async () => true,
        run: async () => ({ kind: "finished", reply: "Done." }),
      },
      conversationFiles: false,
      conversationFilesStore: store,
      log,
    });
    try {
      core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
      await core.setAgentsEnabled(true);
      const p1 = (
        await core.connectAgent({
          name: "UnconsentedAgent",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        })
      ).pairing;
      const p2 = (
        await core.connectAgent({
          name: "OtherAgent",
          client: "opencode",
          folderIds: [ALL_SHARED_ID],
          propose: true,
        })
      ).pairing;
      const events: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (e) => events.push(e));
      const m1 = await core.createMind({ title: "Parity Note 1", folderId: null });
      const m2 = await core.createMind({ title: "Parity Note 2", folderId: null });
      const s1 = await core.askInNote({ mindId: m1.id, pairingId: p1.id, words: "Hi 1." });
      await waitTurnEnded(core, s1, events);
      const s2 = await core.askInNote({ mindId: m2.id, pairingId: p2.id, words: "Hi 2." });
      await waitTurnEnded(core, s2, events);
      const conv1 = s1.kind === "started" ? s1.conversationId : "";
      expect(conv1).not.toBe("");

      // Revoke p1 so it is a pairing with conversations whose consent is off; wait for settle.
      await core.revokeConsent("hosted-agents", `agent:${p1.id}`);
      await new Promise((r) => setTimeout(r, 150));

      // Reset counters before triggering unrelated dataFlows.changed events.
      ops.length = 0;
      logs.length = 0;

      // 1. Unrelated flow revocation emits dataFlows.changed.
      await core.revokeConsent("embeddings", "openai");
      await new Promise((r) => setTimeout(r, 150));
      expect(ops).toEqual([]);
      expect(logs.filter((l) => l.event.startsWith("agents.conversationFiles."))).toEqual([]);

      // 2. Revoking another pairing p2 must not touch p1's conversation.
      await core.revokeConsent("hosted-agents", `agent:${p2.id}`);
      await new Promise((r) => setTimeout(r, 150));
      expect(ops.filter((each) => each.key === conv1)).toEqual([]);
      expect(logs.filter((l) => l.event.startsWith("agents.conversationFiles."))).toEqual([]);
      expect(existsSync(stateFile)).toBe(false);
    } finally {
      await core.close();
    }
  });
});

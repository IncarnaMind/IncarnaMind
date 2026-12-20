import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiClient, OwnAiModel, OwnAiRunner } from "../../src/core/adapters";
import type { NoteTurnEvent } from "../../src/core/api";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";

const dirs: string[] = [];
const cores: ReturnType<typeof startCore>[] = [];

afterEach(async () => {
  for (const core of cores.splice(0)) core.close();
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const CLAUDE_MODELS: OwnAiModel[] = [
  {
    value: "claude-default",
    resolvedModel: "claude-default",
    displayName: "Claude Default",
    description: "Default",
  },
  {
    value: "claude-alt",
    resolvedModel: "claude-alt",
    displayName: "Claude Alt",
    description: "Alt",
  },
  {
    value: "shared-alias",
    resolvedModel: "shared-alias",
    displayName: "Shared Alias",
    description: "Shared",
  },
];

const CODEX_MODELS: OwnAiModel[] = [
  {
    value: "codex-default",
    resolvedModel: "codex-default",
    displayName: "Codex Default",
    description: "Default",
  },
  {
    value: "shared-alias",
    resolvedModel: "shared-alias",
    displayName: "Shared Alias",
    description: "Shared",
  },
];

function makeRunner() {
  const runs: { client: OwnAiClient; model?: string; listModels?: boolean }[] = [];
  const installedByClient = new Map<OwnAiClient, boolean>();
  const freshByClient = new Map<OwnAiClient, boolean>();
  let onStatus:
    | ((client: OwnAiClient) => Promise<Awaited<ReturnType<OwnAiRunner["status"]>>>)
    | null = null;
  let onRun:
    | ((
        request: Parameters<OwnAiRunner["run"]>[0],
      ) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>)
    | null = null;
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async (client) => installedByClient.get(client) ?? true,
    preflightFresh: async (client) => freshByClient.get(client) ?? true,
    status: async (client) => {
      if (onStatus) return onStatus(client);
      if (!(installedByClient.get(client) ?? true)) return { kind: "missing" };
      freshByClient.set(client, true);
      return { kind: "ready" };
    },
    run: async (request) => {
      runs.push({
        client: request.client,
        ...(request.model !== undefined && { model: request.model }),
        ...(request.listModels !== undefined && { listModels: request.listModels }),
      });
      if (onRun) return onRun(request);
      return { kind: "finished", reply: `Reply from ${request.client}.` };
    },
    purge: async () => true,
  };
  return {
    adapter,
    runs,
    setInstalled: (client: OwnAiClient, value: boolean) => {
      installedByClient.set(client, value);
      freshByClient.set(client, value);
    },
    setFresh: (client: OwnAiClient, value: boolean) => {
      freshByClient.set(client, value);
    },
    setOnStatus: (fn: typeof onStatus) => {
      onStatus = fn;
    },
    setOnRun: (fn: typeof onRun) => {
      onRun = fn;
    },
  };
}

async function createEnv() {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  dirs.push(dataDir, home, applications, commands, tempDir);
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(join(home, ".claude.json"), "{}\n");
  await writeFile(join(home, ".codex", "config.toml"), "\n");
  const shim = await buildAgentShim();
  const open = async (runner: OwnAiRunner) => {
    const baseAgents = await agentsAdapter(dataDir);
    if (!baseAgents) throw new Error("Expected agents adapter");
    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi: runner,
      agents: {
        ...baseAgents,
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });
    cores.push(core);
    const ended: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => {
      if (event.state !== "working") ended.push(event);
    });
    const waitForTurns = async (count: number) => {
      const deadline = Date.now() + 5_000;
      while (ended.length < count && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(ended.length).toBeGreaterThanOrEqual(count);
    };
    return { core, ended, waitForTurns, baseAgents };
  };
  return { dataDir, open };
}

describe("model picked for one AI program stays with it (#4104)", () => {
  // protects=Case 1 (#4104): choosing a shared alias from a stale Codex menu after Codex is removed records it only against Codex (never Claude Code) and Send runs Claude Code on Claude Code's own default; fails_when=shared-alias is rejected on the removed pairing or carried onto Claude Code
  it("Case 1: records a shared-alias choice against the removed Codex pairing and runs Claude Code on its own default", async () => {
    const env = await createEnv();
    const run = makeRunner();
    run.setOnRun(async (request) => {
      if (request.client === "claude-code") {
        if (request.listModels) request.progress?.({ kind: "models", models: CLAUDE_MODELS });
        request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      } else {
        if (request.listModels) request.progress?.({ kind: "models", models: CODEX_MODELS });
        request.progress?.({ kind: "model", model: request.model ?? "codex-default" });
      }
      return { kind: "finished", reply: `Reply from ${request.client}.` };
    });

    const session = await env.open(run.adapter);
    const note = await session.core.createMind({ title: "Case 1 note" });
    await session.core.setOwnAiProgram("claude-code", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await session.core.setOwnAiProgram("codex", true);
    const pairings = (await session.core.getAgents()).pairings;
    const claudeId = pairings.find((p) => p.client === "claude-code")?.id ?? "";
    const codexId = pairings.find((p) => p.client === "codex")?.id ?? "";

    await session.core.askInNote({ mindId: note.id, pairingId: claudeId, words: "Warm Claude" });
    await session.waitForTurns(1);
    await session.core.askInNote({ mindId: note.id, pairingId: codexId, words: "Warm Codex" });
    await session.waitForTurns(2);

    // Open the Codex model menu while both Codex and Claude Code offer shared-alias.
    const openMenu = await session.core.noteModels(note.id, null);
    expect(openMenu.pairingId).toBe(codexId);
    expect(openMenu.models.map((m) => m.value)).toContain("shared-alias");

    // Remove Codex while the menu is still open; even if candidate/model checks already noticed
    // Codex is gone, clicking shared-alias from that menu carries openMenu.pairingId (Codex).
    run.setInstalled("codex", false);
    run.setFresh("codex", false);
    await session.core.listNoteAgents(note.id);

    await session.core.chooseNoteModel(note.id, null, "shared-alias", openMenu.pairingId);

    // Choice must be recorded against Codex only, never Claude Code.
    expect((await session.core.noteModels(note.id, null, claudeId)).chosenModel).toBeNull();

    // Send runs Claude Code on Claude Code's own default, not shared-alias.
    const started = await session.core.askInNote({
      mindId: note.id,
      conversationId: null,
      words: "Send after removing Codex",
    });
    expect(started.kind).toBe("started");
    await session.waitForTurns(3);
    expect(run.runs.at(-1)?.client).toBe("claude-code");
    expect(run.runs.at(-1)?.model).toBeUndefined();

    // Restoring Codex keeps the choice that was recorded against Codex's pairing.
    run.setInstalled("codex", true);
    run.setFresh("codex", true);
    expect((await session.core.noteModels(note.id, null, codexId)).chosenModel).toBe(
      "shared-alias",
    );
  });

  // protects=Case 2 (#4104): changing a program's fingerprint and reading noteModels while the new list is empty/unavailable never deletes a stored model choice; only a loaded non-empty list omitting it deletes it; fails_when=fingerprint invalidation or empty noteModels reads drop claude-alt before a new list loads
  it("Case 2: keeps claude-alt across fingerprint change and empty noteModels reads, deleting it only when a loaded non-empty list omits it", async () => {
    const env = await createEnv();
    let offered = CLAUDE_MODELS;
    const run = makeRunner();
    run.setOnRun(async (request) => {
      if (request.listModels) request.progress?.({ kind: "models", models: offered });
      if (request.signal.aborted) return { kind: "failed", reason: "other" };
      request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      return { kind: "finished", reply: "OK." };
    });

    const session = await env.open(run.adapter);
    const note = await session.core.createMind({ title: "Case 2 conv note" });
    const blankNote = await session.core.createMind({ title: "Case 2 blank note" });
    await session.core.setOwnAiProgram("claude-code", true);
    const claudeId =
      (await session.core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id ?? "";

    const first = await session.core.askInNote({
      mindId: note.id,
      pairingId: claudeId,
      words: "Warm",
    });
    expect(first.kind).toBe("started");
    const convId = first.kind === "started" ? first.conversationId : "";
    await session.waitForTurns(1);

    await session.core.chooseNoteModel(note.id, convId, "claude-alt", claudeId);
    await session.core.chooseNoteModel(blankNote.id, null, "claude-alt", claudeId);

    // Change fingerprint while the binary is still installed; read noteModels repeatedly while the
    // new list is unavailable (empty).
    run.setFresh("claude-code", false);
    const emptyConv1 = await session.core.noteModels(note.id, convId, claudeId);
    expect(emptyConv1.models).toEqual([]);
    expect(emptyConv1.chosenModel).toBe("claude-alt");

    const emptyConv2 = await session.core.noteModels(note.id, convId, claudeId);
    expect(emptyConv2.models).toEqual([]);
    expect(emptyConv2.chosenModel).toBe("claude-alt");

    const emptyBlank = await session.core.noteModels(blankNote.id, null, claudeId);
    expect(emptyBlank.models).toEqual([]);
    expect(emptyBlank.chosenModel).toBe("claude-alt");

    // Next run loads a non-empty list that STILL includes claude-alt: choice holds and runs.
    await session.core.askInNote({
      mindId: note.id,
      conversationId: convId,
      pairingId: claudeId,
      words: "Run with claude-alt still offered",
    });
    await session.waitForTurns(2);
    expect(run.runs.at(-1)?.model).toBe("claude-alt");
    expect((await session.core.noteModels(note.id, convId, claudeId)).chosenModel).toBe(
      "claude-alt",
    );

    // Change fingerprint again and read noteModels while empty: claude-alt still stays stored.
    run.setFresh("claude-code", false);
    expect(await session.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      models: [],
      chosenModel: "claude-alt",
    });

    // Now the loaded, non-empty list OMITS claude-alt: only now is claude-alt deleted.
    offered = CLAUDE_MODELS.filter((m) => m.value !== "claude-alt");
    await session.core.askInNote({
      mindId: note.id,
      conversationId: convId,
      pairingId: claudeId,
      words: "Run after claude-alt retired",
    });
    await session.waitForTurns(3);
    expect(run.runs.at(-1)?.model).toBeUndefined();
    expect((await session.core.noteModels(note.id, convId, claudeId)).chosenModel).toBeNull();
    expect((await session.core.noteModels(blankNote.id, null, claudeId)).chosenModel).toBeNull();
  });

  // protects=Case 3 (#4104): when a blank Note's first Send stops during the socket wait (or preflight) and the wait rejects, the chosen model moves from the blank Note onto the newly created conversation id regardless of outcome and core emits agents.noteModel for both the new conversation and the blank Note; fails_when=the choice stays on the blank Note instead of the new conversation or agents.noteModel is not emitted for both
  it("Case 3: moves a blank Note's chosen model onto the new conversation and emits agents.noteModel for both when the first Send stops during socket wait", async () => {
    const { createOwnAiConversations } = await import("../../src/core/agents/ownAiConversations");
    const { migrate, migrations, openDatabase } = await import("../../src/core/storage");
    const dataDir = await createTempDataFolder();
    dirs.push(dataDir);
    const db = openDatabase(join(dataDir, "incarnamind.sqlite"));
    migrate(db, migrations);
    const lifetime = new AbortController();
    const run = makeRunner();
    run.setOnRun(async (request) => {
      if (request.listModels) request.progress?.({ kind: "models", models: CLAUDE_MODELS });
      request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      return { kind: "finished", reply: "OK." };
    });
    const pairing = {
      id: "p-claude",
      name: "Claude Code",
      folderIds: ["__all__"],
      client: "claude-code" as const,
      propose: true,
      createdAt: "2026-12-05T00:00:00.000Z",
      lastUsedAt: null,
    };
    const log = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };
    let gateSocket = false;
    const enteredSocket = Promise.withResolvers<void>();
    const socketGate = Promise.withResolvers<void>();
    const ended: NoteTurnEvent[] = [];
    const modelEvents: Array<{ conversationId: string | null; mindId: string | null }> = [];
    let seq = 0;
    const convs = createOwnAiConversations({
      db,
      log,
      now: () => "2026-12-05T00:00:00.000Z",
      newId: () => `id-${++seq}`,
      lifetime: lifetime.signal,
      runner: run.adapter,
      askable: () => [pairing],
      isHostedEnabled: () => true,
      isTickedOnly: () => true,
      titleOf: (id) => `Note ${id}`,
      noteStatus: () => (_id, fallback) => ({ title: fallback, deleted: false }),
      agentName: () => "Claude Code",
      agentClient: () => "claude-code",
      conversationGrant: () => ({
        launch: { command: "node", args: [], env: {} },
        end: async () => undefined,
      }),
      ensureReachable: async () => {
        if (gateSocket) {
          enteredSocket.resolve();
          await socketGate.promise;
        }
      },
      consented: async () => true,
      heldBack: () => null,
      onReachChange: () => () => undefined,
      turned: (event) => {
        if (event.state !== "working") ended.push(event);
      },
      moded: () => undefined,
      modeled: (conversationId, mindId) => modelEvents.push({ conversationId, mindId }),
      citationsOf: () => [],
      persistReplyCitations: (_pairingId, reply) => ({ reply, citations: [] }),
    });
    try {
      // Warm Claude Code so its model list is known.
      const warm = await convs.ask({ mindId: "warm-note", pairingId: pairing.id, words: "Warm" });
      expect(warm.kind).toBe("started");
      if (warm.kind !== "started") throw new Error("Expected started");
      const warmConvId = warm.conversationId;
      await expect.poll(() => ended.length).toBeGreaterThanOrEqual(1);

      // Choose claude-alt on a blank Note, then press Send, Stop during socket wait, and reject.
      await convs.chooseModel("blank-note", null, "claude-alt", pairing.id);
      modelEvents.length = 0;
      gateSocket = true;
      const pendingAsk = convs.ask({
        mindId: "blank-note",
        conversationId: null,
        pairingId: pairing.id,
        words: "First send stopped at socket",
      });
      await enteredSocket.promise;
      convs.stop("blank-note");
      socketGate.reject(new Error("socket unavailable"));

      const started = await pendingAsk;
      expect(started.kind).toBe("started");
      if (started.kind !== "started") throw new Error("Expected started");
      const newConvId = started.conversationId;
      await expect.poll(() => ended.length).toBeGreaterThanOrEqual(2);
      expect(ended.at(-1)?.state).toBe("stopped");

      // Core must emit agents.noteModel for both the new conversation and the blank Note.
      expect(modelEvents).toContainEqual({ conversationId: newConvId, mindId: "blank-note" });
      expect(modelEvents).toContainEqual({ conversationId: null, mindId: "blank-note" });

      // Clear the pairing-level saved choice via another conversation so we prove the choice moved
      // specifically from blank-note's pending entry onto newConvId's conversation entry.
      await convs.chooseModel("warm-note", warmConvId, null, pairing.id);
      expect((await convs.models("blank-note", newConvId, pairing.id)).chosenModel).toBe(
        "claude-alt",
      );
      expect((await convs.models("blank-note", null, pairing.id)).chosenModel).toBeNull();

      // Unblock socket and send a follow-up in newConvId: runs on claude-alt.
      gateSocket = false;
      run.runs.length = 0;
      const followUp = await convs.ask({
        mindId: "blank-note",
        conversationId: newConvId,
        pairingId: pairing.id,
        words: "Follow up after stopped first send",
      });
      expect(followUp.kind).toBe("started");
      await expect.poll(() => ended.length).toBeGreaterThanOrEqual(3);
      expect(run.runs[0]?.model).toBe("claude-alt");
    } finally {
      lifetime.abort();
      db.close();
    }
  });

  // protects=Case 3 public Core wiring (#4104): through startCore, a blank Note's first Send stopped during preflight moves the choice onto the new conversation and emits agents.noteModel for both the new conversation and the blank Note; fails_when=public agents.noteModel forwarding or blank-to-conversation move breaks
  it("Case 3 (public Core): emits agents.noteModel for both the new conversation and the blank Note when a first Send stops during preflight", async () => {
    const env = await createEnv();
    const run = makeRunner();
    run.setOnRun(async (request) => {
      if (request.listModels) request.progress?.({ kind: "models", models: CLAUDE_MODELS });
      request.progress?.({ kind: "model", model: request.model ?? "claude-default" });
      return { kind: "finished", reply: "OK." };
    });

    const first = await env.open(run.adapter);
    const warmNote = await first.core.createMind({ title: "Warm note" });
    const blankNote = await first.core.createMind({ title: "Blank note" });
    await first.core.setOwnAiProgram("claude-code", true);
    const claudeId =
      (await first.core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id ?? "";
    const warmStart = await first.core.askInNote({
      mindId: warmNote.id,
      pairingId: claudeId,
      words: "Warm",
    });
    expect(warmStart.kind).toBe("started");
    const warmConvId = warmStart.kind === "started" ? warmStart.conversationId : "";
    await first.waitForTurns(1);
    first.core.close();

    // After restart, saved models exist without a live run yet; gate status so Stop interrupts preflight.
    const enteredStatus = Promise.withResolvers<void>();
    const statusGate = Promise.withResolvers<Awaited<ReturnType<OwnAiRunner["status"]>>>();
    run.setOnStatus(async () => {
      enteredStatus.resolve();
      return statusGate.promise;
    });
    const second = await env.open(run.adapter);
    await second.core.chooseNoteModel(blankNote.id, null, "claude-alt", claudeId);
    const modelEvents: Array<{ conversationId: string | null; mindId: string | null }> = [];
    second.core.on("agents.noteModel", (event) => modelEvents.push(event));

    const pendingAsk = second.core.askInNote({
      mindId: blankNote.id,
      conversationId: null,
      pairingId: claudeId,
      words: "Stopped first send through Core",
    });
    await enteredStatus.promise;
    await second.core.stopInNote(blankNote.id);
    statusGate.resolve({ kind: "signed-out" });

    const started = await pendingAsk;
    expect(started.kind).toBe("started");
    if (started.kind !== "started") throw new Error("Expected started");
    const newConvId = started.conversationId;
    await second.waitForTurns(1);
    expect(second.ended[0]?.state).toBe("stopped");

    expect(modelEvents).toContainEqual({ conversationId: newConvId, mindId: blankNote.id });
    expect(modelEvents).toContainEqual({ conversationId: null, mindId: blankNote.id });

    await second.core.chooseNoteModel(warmNote.id, warmConvId, null, claudeId);
    expect((await second.core.noteModels(blankNote.id, newConvId, claudeId)).chosenModel).toBe(
      "claude-alt",
    );
    expect((await second.core.noteModels(blankNote.id, null, claudeId)).chosenModel).toBeNull();
  });
});

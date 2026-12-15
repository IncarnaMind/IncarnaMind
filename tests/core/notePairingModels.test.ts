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
    value: "sonnet",
    resolvedModel: "claude-sonnet-5-5",
    displayName: "Sonnet 5.5",
    description: "Balanced",
  },
  {
    value: "haiku",
    resolvedModel: "claude-haiku-5-5",
    displayName: "Haiku 5.5",
    description: "Fast",
  },
  {
    value: "retired-model",
    resolvedModel: "claude-retired-4",
    displayName: "Retired 4",
    description: "Old",
  },
];

const CODEX_MODELS: OwnAiModel[] = [
  {
    value: "gpt-6.2-sol",
    resolvedModel: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    description: "Default",
  },
  {
    value: "gpt-6-luna",
    resolvedModel: "gpt-6-luna",
    displayName: "GPT-6 Luna",
    description: "Fast",
  },
];

function makeRunner() {
  const runs: {
    client: OwnAiClient;
    model?: string;
    mode?: string;
    listModels?: boolean;
  }[] = [];
  let statusCalls = 0;
  let installedCalls = 0;
  let onRun:
    | ((
        request: Parameters<OwnAiRunner["run"]>[0],
      ) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>)
    | null = null;
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async () => {
      installedCalls += 1;
      return true;
    },
    preflightFresh: async () => true,
    status: async () => {
      statusCalls += 1;
      return { kind: "ready" };
    },
    run: async (request) => {
      runs.push({
        client: request.client,
        ...(request.model !== undefined && { model: request.model }),
        ...(request.modes?.start !== undefined && { mode: request.modes.start }),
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
    counts: () => ({ statusCalls, installedCalls, runCalls: runs.length }),
    resetCounts: () => {
      statusCalls = 0;
      installedCalls = 0;
      runs.length = 0;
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
    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi: runner,
      agents: {
        ...(await agentsAdapter(dataDir)),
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
    return { core, ended, waitForTurns };
  };
  return { dataDir, open };
}

describe("persisted per-connection Note models and modes (#4442)", () => {
  // protects=saved model list, last-ran model, and mode survive restart without starting any program, and choices made before the first request hold for that request (#4442); fails_when=noteModels returns empty after restart, starts the program to read saved state, or drops pre-first-request choices
  it("persists model list, model choice, and mode across restart without starting a program, and honours choices made before the first request", async () => {
    const env = await createEnv();
    const run = makeRunner();
    run.setOnRun(async (request) => {
      if (request.listModels) request.progress?.({ kind: "models", models: CLAUDE_MODELS });
      request.progress?.({ kind: "mode", mode: request.modes?.start ?? "default" });
      request.progress?.({
        kind: "model",
        model:
          request.model === "haiku"
            ? "claude-haiku-5-5"
            : request.model === "retired-model"
              ? "claude-retired-4"
              : "claude-sonnet-5-5",
      });
      return { kind: "finished", reply: "Done." };
    });

    const first = await env.open(run.adapter);
    const note = await first.core.createMind({ title: "Restart note" });
    // Zero connected programs: empty, zero calls.
    expect(await first.core.noteModels(note.id, null)).toMatchObject({
      pairingId: null,
      models: [],
      chosenModel: null,
      ran: null,
      mode: null,
      chosen: false,
    });
    expect(run.counts()).toEqual({ statusCalls: 0, installedCalls: 0, runCalls: 0 });

    // One connected program that has never run: still empty, zero calls.
    await first.core.setOwnAiProgram("claude-code", true);
    const claudeId =
      (await first.core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id ?? "";
    expect(claudeId).not.toBe("");
    expect(await first.core.noteModels(note.id, null, claudeId)).toMatchObject({
      pairingId: null,
      models: [],
      chosenModel: null,
      ran: null,
      mode: null,
      chosen: false,
    });
    expect(run.counts()).toEqual({ statusCalls: 0, installedCalls: 0, runCalls: 0 });

    // First run populates the list, ran model, and own mode.
    const started = await first.core.askInNote({
      mindId: note.id,
      pairingId: claudeId,
      words: "First run",
    });
    expect(started.kind).toBe("started");
    const convId = started.kind === "started" ? started.conversationId : "";
    await first.waitForTurns(1);
    first.core.close();

    // Restart: reading noteModels starts nothing and returns the saved list, last-ran model, and mode.
    run.resetCounts();
    const second = await env.open(run.adapter);
    expect(await second.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      pairingId: claudeId,
      models: CLAUDE_MODELS,
      chosenModel: null,
      ran: "claude-sonnet-5-5",
      mode: "default",
      chosen: false,
    });
    expect(run.counts()).toEqual({ statusCalls: 0, installedCalls: 0, runCalls: 0 });

    // Choose a model and mode BEFORE any request runs in this start, then restart again.
    await second.core.chooseNoteModel(note.id, convId, "haiku", claudeId);
    await second.core.chooseNoteMode(note.id, convId, "auto", claudeId);
    expect(await second.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      chosenModel: "haiku",
      mode: "auto",
      chosen: true,
    });
    expect(run.counts()).toEqual({ statusCalls: 0, installedCalls: 0, runCalls: 0 });
    second.core.close();

    // Third start: the pre-run choices survived restart and hold for the first request.
    const third = await env.open(run.adapter);
    expect(await third.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      pairingId: claudeId,
      models: CLAUDE_MODELS,
      chosenModel: "haiku",
      ran: "claude-sonnet-5-5",
      mode: "auto",
      chosen: true,
    });
    // A blank conversation keeps the program's chosen model but runs the program's own mode.
    expect(await third.core.noteModels(note.id, null, claudeId)).toMatchObject({
      chosenModel: "haiku",
      mode: "default",
      chosen: false,
    });
    expect(run.counts()).toEqual({ statusCalls: 0, installedCalls: 0, runCalls: 0 });

    await third.core.askInNote({
      mindId: note.id,
      conversationId: convId,
      pairingId: claudeId,
      words: "Run with saved choices",
    });
    await third.waitForTurns(1);
    expect(run.runs[0]?.model).toBe("haiku");
    expect(run.runs[0]?.mode).toBe("auto");
    expect(await third.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      chosenModel: "haiku",
      ran: "claude-haiku-5-5",
      mode: "auto",
      chosen: true,
    });
  });

  // protects=a saved model the program no longer offers at the next run is dropped and the program's default runs instead, updating the box and saved state (#4442); fails_when=the run fails on the retired model or keeps showing the retired choice
  it("falls back to the program's default and drops a saved model no longer offered after restart", async () => {
    const env = await createEnv();
    let offerRetired = true;
    const run = makeRunner();
    run.setOnRun(async (request) => {
      const models = offerRetired
        ? CLAUDE_MODELS
        : CLAUDE_MODELS.filter((m) => m.value !== "retired-model");
      if (request.listModels) request.progress?.({ kind: "models", models });
      if (request.signal.aborted) {
        return { kind: "failed", reason: "other" };
      }
      request.progress?.({ kind: "mode", mode: request.modes?.start ?? "default" });
      request.progress?.({
        kind: "model",
        model: request.model === "retired-model" ? "claude-retired-4" : "claude-sonnet-5-5",
      });
      return { kind: "finished", reply: "Answered on default." };
    });

    const first = await env.open(run.adapter);
    const note = await first.core.createMind({ title: "Retired model note" });
    await first.core.setOwnAiProgram("claude-code", true);
    const claudeId =
      (await first.core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id ?? "";

    const start1 = await first.core.askInNote({
      mindId: note.id,
      pairingId: claudeId,
      words: "Initial",
    });
    const convId = start1.kind === "started" ? start1.conversationId : "";
    await first.waitForTurns(1);
    await first.core.chooseNoteModel(note.id, convId, "retired-model", claudeId);
    expect((await first.core.noteModels(note.id, convId, claudeId)).chosenModel).toBe(
      "retired-model",
    );
    first.core.close();

    // Restart with the retired model gone from the program's fresh list.
    offerRetired = false;
    run.resetCounts();
    const second = await env.open(run.adapter);
    // Before the run, the saved choice is still shown from storage.
    expect(await second.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      chosenModel: "retired-model",
    });
    const droppedEvents: Array<{ conversationId: string | null; mindId: string | null }> = [];
    second.core.on("agents.noteModel", (e) => droppedEvents.push(e));

    await second.core.askInNote({
      mindId: note.id,
      conversationId: convId,
      pairingId: claudeId,
      words: "Run after retirement",
    });
    await second.waitForTurns(1);
    // Attempt 1 discovered the retired model is gone; attempt 2 ran the program's default.
    expect(run.runs.at(-1)?.model).toBeUndefined();
    expect(second.ended[0]?.state).toBe("landed");
    expect(droppedEvents).toContainEqual({ conversationId: null, mindId: null });
    expect(await second.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      models: CLAUDE_MODELS.filter((m) => m.value !== "retired-model"),
      chosenModel: null,
      ran: "claude-sonnet-5-5",
    });
    second.core.close();

    // Restart again: even if the retired model reappears in the program's list, the dropped
    // stored choice does NOT come back to life (verifies chosen_model was cleared in storage).
    offerRetired = true;
    run.resetCounts();
    const third = await env.open(run.adapter);
    expect(await third.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      models: CLAUDE_MODELS.filter((m) => m.value !== "retired-model"),
      chosenModel: null,
      ran: "claude-sonnet-5-5",
    });
    await third.core.askInNote({
      mindId: note.id,
      conversationId: convId,
      pairingId: claudeId,
      words: "Run after model reappears",
    });
    await third.waitForTurns(1);
    expect(run.runs[0]?.model).toBeUndefined();
    expect(await third.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      models: CLAUDE_MODELS,
      chosenModel: null,
      ran: "claude-sonnet-5-5",
    });
  });

  // protects=two connected programs keep independent saved lists and choices, a never-run program stays empty, disconnecting one keeps the other, and a Note outside a program's folders cannot read its models (#4442); fails_when=two programs share saved state, disconnecting wipes the other, or an unread Note exposes models
  it("scopes saved lists per connection across two programs, folder boundaries, and disconnect", async () => {
    const env = await createEnv();
    const run = makeRunner();
    run.setOnRun(async (request) => {
      if (request.client === "claude-code") {
        if (request.listModels) request.progress?.({ kind: "models", models: CLAUDE_MODELS });
        request.progress?.({ kind: "mode", mode: request.modes?.start ?? "default" });
        request.progress?.({
          kind: "model",
          model: request.model === "haiku" ? "claude-haiku-5-5" : "claude-sonnet-5-5",
        });
      } else {
        if (request.listModels) request.progress?.({ kind: "models", models: CODEX_MODELS });
        request.progress?.({
          kind: "model",
          model: request.model ?? "gpt-6.2-sol",
        });
      }
      return { kind: "finished", reply: `From ${request.client}.` };
    });

    const first = await env.open(run.adapter);
    const sharedFolder = await first.core.createLibraryGroup({ name: "Shared", description: "" });
    const privateFolder = await first.core.createLibraryGroup({ name: "Private", description: "" });
    const sharedNote = await first.core.createMind({
      title: "Shared note",
      folderId: sharedFolder.id,
    });
    const privateNote = await first.core.createMind({
      title: "Private note",
      folderId: privateFolder.id,
    });

    await first.core.setOwnAiProgram("claude-code", true);
    await first.core.setOwnAiProgram("codex", true);
    const pairings = (await first.core.getAgents()).pairings;
    const claudeId = pairings.find((p) => p.client === "claude-code")?.id ?? "";
    const codexId = pairings.find((p) => p.client === "codex")?.id ?? "";
    // Restrict Codex to Shared folder only.
    await first.core.updateAgent(codexId, { folderIds: [sharedFolder.id] });

    // Run Claude only; Codex has never run.
    await first.core.askInNote({ mindId: sharedNote.id, pairingId: claudeId, words: "Hi Claude" });
    await first.waitForTurns(1);
    await first.core.chooseNoteModel(sharedNote.id, null, "haiku", claudeId);
    first.core.close();

    const second = await env.open(run.adapter);
    // Claude has saved models and choice; Codex (never run) has empty list and null mode.
    expect(await second.core.noteModels(sharedNote.id, null, claudeId)).toMatchObject({
      pairingId: claudeId,
      models: CLAUDE_MODELS,
      chosenModel: "haiku",
      ran: "claude-sonnet-5-5",
      mode: "default",
    });
    expect(await second.core.noteModels(sharedNote.id, null, codexId)).toMatchObject({
      pairingId: codexId,
      client: "codex",
      models: [],
      chosenModel: null,
      ran: null,
      mode: null,
    });

    // Now run Codex on sharedNote and choose gpt-6-luna.
    await second.core.askInNote({ mindId: sharedNote.id, pairingId: codexId, words: "Hi Codex" });
    await second.waitForTurns(1);
    await second.core.chooseNoteModel(sharedNote.id, null, "gpt-6-luna", codexId);
    expect(await second.core.noteModels(sharedNote.id, null, codexId)).toMatchObject({
      pairingId: codexId,
      models: CODEX_MODELS,
      chosenModel: "gpt-6-luna",
      ran: "gpt-6.2-sol",
      mode: null,
    });

    // Private note is outside Codex's folder: Codex returns empty, Claude still works.
    expect(await second.core.noteModels(privateNote.id, null, codexId)).toMatchObject({
      pairingId: null,
      models: [],
    });
    expect(await second.core.noteModels(privateNote.id, null, claudeId)).toMatchObject({
      pairingId: claudeId,
      models: CLAUDE_MODELS,
      chosenModel: "haiku",
    });

    // Disconnect Codex: Claude keeps its saved list and choice!
    await second.core.disconnectAgent(codexId);
    expect(await second.core.noteModels(sharedNote.id, null, claudeId)).toMatchObject({
      pairingId: claudeId,
      models: CLAUDE_MODELS,
      chosenModel: "haiku",
      ran: "claude-sonnet-5-5",
    });
  });

  // protects=a transient service failure after restart does not drop the saved model choice or retry without it, and choosing a model or mode broadcasts a pairing-wide refresh event (#4442); fails_when=a service failure clears the saved choice or another open conversation misses the refresh
  it("keeps the saved model on a transient service failure and broadcasts model/mode changes pairing-wide", async () => {
    const env = await createEnv();
    let failWithService = false;
    const run = makeRunner();
    run.setOnRun(async (request) => {
      if (failWithService) {
        return { kind: "failed", reason: "service" };
      }
      if (request.listModels) request.progress?.({ kind: "models", models: CLAUDE_MODELS });
      request.progress?.({ kind: "mode", mode: request.modes?.start ?? "default" });
      request.progress?.({
        kind: "model",
        model: request.model === "haiku" ? "claude-haiku-5-5" : "claude-sonnet-5-5",
      });
      return { kind: "finished", reply: "OK." };
    });

    const first = await env.open(run.adapter);
    const note = await first.core.createMind({ title: "Service failure note" });
    await first.core.setOwnAiProgram("claude-code", true);
    const claudeId =
      (await first.core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id ?? "";

    const start1 = await first.core.askInNote({
      mindId: note.id,
      pairingId: claudeId,
      words: "First",
    });
    const convId = start1.kind === "started" ? start1.conversationId : "";
    await first.waitForTurns(1);

    const modelEvents: Array<{ conversationId: string | null; mindId: string | null }> = [];
    const modeEvents: Array<{ conversationId: string | null; mindId: string }> = [];
    first.core.on("agents.noteModel", (e) => modelEvents.push(e));
    first.core.on("agents.noteMode", (e) => modeEvents.push(e));
    await first.core.chooseNoteModel(note.id, convId, "haiku", claudeId);
    await first.core.chooseNoteMode(note.id, convId, "auto", claudeId);
    expect(modelEvents).toContainEqual({ conversationId: null, mindId: null });
    expect(modeEvents).toEqual([{ conversationId: convId, mindId: note.id }]);
    first.core.close();

    failWithService = true;
    run.resetCounts();
    const second = await env.open(run.adapter);
    await second.core.askInNote({
      mindId: note.id,
      conversationId: convId,
      pairingId: claudeId,
      words: "Offline request",
    });
    await second.waitForTurns(1);
    expect(run.runs).toHaveLength(1);
    expect(run.runs[0]?.model).toBe("haiku");
    expect(await second.core.noteModels(note.id, convId, claudeId)).toMatchObject({
      chosenModel: "haiku",
      mode: "auto",
    });
  });

  // protects=a chosen permission mode belongs only to its own conversation and survives restart per conversation, while other conversations and blank Notes show and run the program's own mode (#4442); fails_when=On its own spreads to another conversation or blank Note, or restart loses either conversation's own choice
  it("keeps chosen permission modes scoped to one conversation across Notes and restarts", async () => {
    const env = await createEnv();
    const run = makeRunner();
    run.setOnRun(async (request) => {
      if (request.listModels) request.progress?.({ kind: "models", models: CLAUDE_MODELS });
      request.progress?.({ kind: "mode", mode: request.modes?.start ?? "acceptEdits" });
      request.progress?.({ kind: "model", model: "claude-sonnet-5-5" });
      return { kind: "finished", reply: "OK." };
    });

    const first = await env.open(run.adapter);
    const noteX = await first.core.createMind({ title: "Note X" });
    const noteY = await first.core.createMind({ title: "Note Y" });
    const noteZ = await first.core.createMind({ title: "Note Z" });
    await first.core.setOwnAiProgram("claude-code", true);
    const claudeId =
      (await first.core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id ?? "";

    const startA = await first.core.askInNote({
      mindId: noteX.id,
      pairingId: claudeId,
      words: "Start A",
    });
    const convA = startA.kind === "started" ? startA.conversationId : "";
    await first.waitForTurns(1);

    const startB = await first.core.askInNote({
      mindId: noteY.id,
      conversationId: null,
      pairingId: claudeId,
      words: "Start B",
    });
    const convB = startB.kind === "started" ? startB.conversationId : "";
    await first.waitForTurns(2);

    // Choose "On its own" in conversation A of Note X.
    await first.core.chooseNoteMode(noteX.id, convA, "auto", claudeId);
    expect(await first.core.noteModels(noteX.id, convA, claudeId)).toMatchObject({
      mode: "auto",
      chosen: true,
    });
    // Conversation B of Note Y and blank Note Z still show and run the program's own mode.
    expect(await first.core.noteModels(noteY.id, convB, claudeId)).toMatchObject({
      mode: "acceptEdits",
      chosen: false,
    });
    expect(await first.core.noteModels(noteZ.id, null, claudeId)).toMatchObject({
      mode: "acceptEdits",
      chosen: false,
    });

    run.resetCounts();
    await first.core.askInNote({
      mindId: noteY.id,
      conversationId: convB,
      pairingId: claudeId,
      words: "Follow-up in B",
    });
    await first.waitForTurns(3);
    expect(run.runs.at(-1)?.mode).toBeUndefined();

    await first.core.askInNote({
      mindId: noteZ.id,
      conversationId: null,
      pairingId: claudeId,
      words: "Blank Note Z",
    });
    await first.waitForTurns(4);
    expect(run.runs.at(-1)?.mode).toBeUndefined();

    // Choose "Asks first" in B while A keeps "On its own", then restart: both keep their own.
    await first.core.chooseNoteMode(noteY.id, convB, "default", claudeId);
    first.core.close();

    run.resetCounts();
    const second = await env.open(run.adapter);
    expect(await second.core.noteModels(noteX.id, convA, claudeId)).toMatchObject({
      mode: "auto",
      chosen: true,
    });
    expect(await second.core.noteModels(noteY.id, convB, claudeId)).toMatchObject({
      mode: "default",
      chosen: true,
    });
    expect(await second.core.noteModels(noteZ.id, null, claudeId)).toMatchObject({
      mode: "acceptEdits",
      chosen: false,
    });

    await second.core.askInNote({
      mindId: noteX.id,
      conversationId: convA,
      pairingId: claudeId,
      words: "After restart in A",
    });
    await second.waitForTurns(1);
    expect(run.runs.at(-1)?.mode).toBe("auto");

    await second.core.askInNote({
      mindId: noteY.id,
      conversationId: convB,
      pairingId: claudeId,
      words: "After restart in B",
    });
    await second.waitForTurns(2);
    expect(run.runs.at(-1)?.mode).toBe("default");

    await second.core.askInNote({
      mindId: noteZ.id,
      conversationId: null,
      pairingId: claudeId,
      words: "After restart blank",
    });
    await second.waitForTurns(3);
    expect(run.runs.at(-1)?.mode).toBeUndefined();
  });

  // protects=a blank send naming a pairing that was disconnected or lost access to the Note refuses in plain words instead of silently running another program (#4442); fails_when=core falls back to another pairing or returns link silently
  it("refuses in plain words when a blank send names a pairing that went missing or lost access", async () => {
    const env = await createEnv();
    const run = makeRunner();
    run.setOnRun(async () => ({ kind: "finished", reply: "Should not run." }));

    const session = await env.open(run.adapter);
    const otherFolder = await session.core.createLibraryGroup({ name: "Other", description: "" });
    const note = await session.core.createMind({ title: "Stale pairing note" });
    await session.core.setOwnAiProgram("claude-code", true);
    await session.core.setOwnAiProgram("codex", true);
    const pairings = (await session.core.getAgents()).pairings;
    const claudeId = pairings.find((p) => p.client === "claude-code")?.id ?? "";
    const codexId = pairings.find((p) => p.client === "codex")?.id ?? "";

    // Disconnect Claude Code: a send naming Claude Code refuses with its name and does not run Codex.
    await session.core.disconnectAgent(claudeId);
    await expect(
      session.core.askInNote({
        mindId: note.id,
        pairingId: claudeId,
        conversationId: null,
        words: "Ask disconnected Claude",
      }),
    ).rejects.toMatchObject({
      wording: { key: "error.agent.notConnectedNamed", values: { agent: "Claude Code" } },
    });
    expect(run.runs).toHaveLength(0);

    // Restrict Codex to another folder: a send naming Codex refuses with its short name.
    await session.core.updateAgent(codexId, { folderIds: [otherFolder.id] });
    await expect(
      session.core.askInNote({
        mindId: note.id,
        pairingId: codexId,
        conversationId: null,
        words: "Ask restricted Codex",
      }),
    ).rejects.toMatchObject({
      wording: { key: "error.agent.cantAskNamed", values: { agent: "Codex" } },
    });
    expect(run.runs).toHaveLength(0);

    // An unknown pairing id with no stored name falls back to the generic wording.
    await expect(
      session.core.askInNote({
        mindId: note.id,
        pairingId: "non-existent-pairing",
        conversationId: null,
        words: "Ask unknown pairing",
      }),
    ).rejects.toMatchObject({ wording: { key: "error.agent.notConnected" } });
    expect(run.runs).toHaveLength(0);
  });
});

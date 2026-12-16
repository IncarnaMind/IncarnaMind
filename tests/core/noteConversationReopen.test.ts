/**
 * Starting a new Note conversation and reopening the app must reopen that newest conversation
 * rather than an earlier one (#1741): core keeps the newest turn order deterministic even on tied
 * timestamps, and persists the active conversation per pairing in SQLite only when a window
 * selects or starts a conversation (never overwriting it when another turn is stored).
 */
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import type { NoteTurnEvent } from "../../src/core/api";
import { createTempDataFolder, startCore } from "../helpers/core";

function instantRunner(): OwnAiRunner {
  return {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      request.started?.();
      return { kind: "finished", reply: `Reply to: ${request.prompt.slice(-40)}` };
    },
  };
}

function testAgents(dataDir: string) {
  return {
    socketPath: agentSocketPath(dataDir),
    launcher: { command: process.execPath, args: [] },
    version: "0.0.0-test",
  };
}

async function askAndLand(
  core: Core,
  input: Parameters<Core["askInNote"]>[0],
): Promise<{ conversationId: string; turnId: string }> {
  const seen: NoteTurnEvent[] = [];
  let targetTurnId = "";
  let settle: ((event: NoteTurnEvent) => void) | null = null;
  const ended = new Promise<NoteTurnEvent>((resolve) => {
    settle = resolve;
  });
  const off = core.on("agents.noteTurn", (event) => {
    if (event.state === "working") return;
    if (targetTurnId && event.turnId === targetTurnId) {
      off();
      settle?.(event);
    } else {
      seen.push(event);
    }
  });
  const start = await core.askInNote(input);
  expect(start.kind).toBe("started");
  if (start.kind !== "started") {
    off();
    throw new Error(`Expected started, got ${start.kind}`);
  }
  targetTurnId = start.turnId;
  const already = seen.find((each) => each.turnId === targetTurnId);
  if (already) {
    off();
  } else {
    await ended;
  }
  return { conversationId: start.conversationId, turnId: start.turnId };
}

describe("Note conversation reopen ordering (#1741)", () => {
  // protects=latestNoteConversation and noteConversations break tied timestamps by insertion order so a newly started conversation always ranks ahead of an earlier one across restart (#1741); fails_when=tied created_at and updated_at return an earlier conversation from SQLite
  it("keeps newly created conversations newest across reopen even when timestamps tie", async () => {
    const dataDir = await createTempDataFolder();
    const fixedNow = () => new Date("2026-12-15T14:49:40.000Z");
    const runner = instantRunner();

    const firstCore = startCore(dataDir, {
      ownAi: runner,
      now: fixedNow,
      agents: testAgents(dataDir),
    });
    const folder = await firstCore.createLibraryGroup({ name: "Harbour", description: "" });
    const mind = await firstCore.createMind({ title: "Harbour notes", folderId: folder.id });
    await firstCore.setAgentsEnabled(true);
    const { pairing } = await firstCore.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    await firstCore.allowDataFlow("agents", `agent:${pairing.id}`);
    await firstCore.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

    const ids: string[] = [];
    const first = await askAndLand(firstCore, {
      mindId: mind.id,
      words: "What does the harbour plan add?",
      pairingId: pairing.id,
    });
    ids.push(first.conversationId);
    await askAndLand(firstCore, {
      mindId: mind.id,
      words: "Summarise the ferry interviews",
      pairingId: pairing.id,
      conversationId: first.conversationId,
    });
    for (let i = 0; i < 7; i += 1) {
      const next = await askAndLand(firstCore, {
        mindId: mind.id,
        words: `And when does it open? (${i + 1})`,
        pairingId: pairing.id,
        conversationId: null,
      });
      ids.push(next.conversationId);
    }
    firstCore.close();

    const reopened = startCore(dataDir, {
      ownAi: runner,
      now: fixedNow,
      agents: testAgents(dataDir),
    });
    const newest = ids.at(-1);
    expect(await reopened.latestNoteConversation(mind.id, pairing.id)).toBe(newest);
    expect((await reopened.noteConversations()).map((each) => each.id)).toEqual([...ids].reverse());
  });

  // protects=core persists the active Note conversation per pairing only via selectNoteConversation (never overwriting it when turns are stored into another conversation), keeps explicit picks and blank New conversation across close/reopen, clears on active delete, and drops on disconnect (#1741); fails_when=insertTurn overwrites the saved pointer, or active selection is lost on restart or left dangling after delete/disconnect
  it("persists active conversation per pairing only on explicit selection and never overwrites it on stored turns (#1741)", async () => {
    const dataDir = await createTempDataFolder();
    let tick = Date.parse("2026-12-15T14:49:35.000Z");
    const now = () => {
      tick += 1_000;
      return new Date(tick);
    };
    let holdNextRun = false;
    let enteredRun: () => void = () => undefined;
    let releaseRun: () => void = () => undefined;
    let runEntered = new Promise<void>((resolve) => {
      enteredRun = resolve;
    });
    let runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: (client: string) => client === "claude-code",
      purge: async () => true,
      async run(request) {
        request.started?.();
        if (holdNextRun) {
          holdNextRun = false;
          enteredRun();
          await runGate;
        }
        return { kind: "finished", reply: `Reply to: ${request.prompt.slice(-40)}` };
      },
    };

    const core1 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    const folder = await core1.createLibraryGroup({ name: "Harbour", description: "" });
    const mind = await core1.createMind({ title: "Harbour notes", folderId: folder.id });
    await core1.setAgentsEnabled(true);
    const { pairing } = await core1.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    await core1.allowDataFlow("agents", `agent:${pairing.id}`);
    await core1.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

    // Storing turns alone does not write a saved active pointer.
    const first = await askAndLand(core1, {
      mindId: mind.id,
      words: "What does the harbour plan add?",
      pairingId: pairing.id,
    });
    await askAndLand(core1, {
      mindId: mind.id,
      words: "Summarise the ferry interviews",
      pairingId: pairing.id,
      conversationId: first.conversationId,
    });
    expect(await core1.noteActiveConversations()).toEqual({});

    // Explicit New conversation persists null across restart before any request is sent.
    await core1.selectNoteConversation(pairing.id, null);
    core1.close();

    const core2 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    expect(await core2.noteActiveConversations()).toEqual({ [pairing.id]: null });

    // Starting a new conversation and selecting it from the window persists Conv 2 across restart.
    const second = await askAndLand(core2, {
      mindId: mind.id,
      words: "And when does it open?",
      pairingId: pairing.id,
      conversationId: null,
    });
    expect(second.conversationId).not.toBe(first.conversationId);
    await core2.selectNoteConversation(pairing.id, second.conversationId);

    // While Conv 2 (B) is selected, starting a request in Conv 1 (A) and queuing a follow-up turn
    // into running Conv 1 (A) must NOT overwrite the saved pointer to B.
    runEntered = new Promise<void>((resolve) => {
      enteredRun = resolve;
    });
    runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    holdNextRun = true;
    const runningInA = await core2.askInNote({
      mindId: mind.id,
      words: "Run in A while window shows B",
      pairingId: pairing.id,
      conversationId: first.conversationId,
    });
    expect(runningInA.kind).toBe("started");
    await runEntered;
    const queuedInA = await core2.askInNote({
      mindId: mind.id,
      words: "Follow-up stored into running A",
      pairingId: pairing.id,
      conversationId: first.conversationId,
    });
    expect(queuedInA.kind).toBe("sent");
    expect((await core2.noteActiveConversations())[pairing.id]).toBe(second.conversationId);
    core2.close();
    releaseRun();

    const core3 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    expect((await core3.noteActiveConversations())[pairing.id]).toBe(second.conversationId);

    // Picking an earlier conversation from History persists across restart.
    await core3.selectNoteConversation(pairing.id, first.conversationId);
    core3.close();

    const core4 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    expect((await core4.noteActiveConversations())[pairing.id]).toBe(first.conversationId);

    // Deleting a non-active conversation keeps the active one; deleting the active one clears to null.
    await core4.deleteNoteConversation(second.conversationId);
    expect((await core4.noteActiveConversations())[pairing.id]).toBe(first.conversationId);
    await core4.deleteNoteConversation(first.conversationId);
    core4.close();

    const core5 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    expect(await core5.noteActiveConversations()).toEqual({ [pairing.id]: null });

    // Disconnecting the pairing drops its active entry from device_settings.
    await core5.disconnectAgent(pairing.id);
    core5.close();

    const core6 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    expect(await core6.noteActiveConversations()).toEqual({});
    core6.close();
  });
});

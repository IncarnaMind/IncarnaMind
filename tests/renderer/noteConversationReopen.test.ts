/**
 * Reopening a Note after restart opens the conversation the User last had on screen for each AI:
 * SQLite holds per-pairing active picks written only when a window selects or starts a
 * conversation, a window reload mid-run still opens the running conversation, seeding one pairing
 * never alters another, and the retired localStorage map is removed on first seed without reading
 * it (#1741).
 */
import { DOMParser } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import type { NoteTurnEvent } from "../../src/core/api";
import { createTempDataFolder, startCore } from "../helpers/core";

const LEGACY_ACTIVE_KEY = "incarnamind.noteConversation.active";
const PLACE_KEY = "incarnamind.noteConversation.place";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;

let activeCore: Core | null = null;
const eventSubs: { event: string; fn: (...args: unknown[]) => void; off?: () => void }[] = [];
const openCores: Core[] = [];

function setActiveCore(next: Core | null): void {
  for (const sub of eventSubs) {
    sub.off?.();
    sub.off = undefined;
  }
  activeCore = next;
  if (next) {
    if (!openCores.includes(next)) openCores.push(next);
    const subscribe = next.on.bind(next) as (
      event: string,
      fn: (...args: unknown[]) => void,
    ) => () => void;
    for (const sub of eventSubs) {
      sub.off = subscribe(sub.event, sub.fn);
    }
  }
}

const storage = new Map<string, string>();
const getItemSpy = vi.fn((key: string) => storage.get(key) ?? null);
const setItemSpy = vi.fn((key: string, value: string) => {
  storage.set(key, value);
});
const removeItemSpy = vi.fn((key: string) => {
  storage.delete(key);
});
const fakeLocalStorage = {
  getItem: getItemSpy,
  setItem: setItemSpy,
  removeItem: removeItemSpy,
  clear: () => {
    storage.clear();
  },
};

const bridge = new Proxy(
  {},
  {
    get: (_target, prop) => {
      if (prop === "on") {
        return (event: string, fn: (...args: unknown[]) => void) => {
          const sub: { event: string; fn: (...args: unknown[]) => void; off?: () => void } = {
            event,
            fn,
          };
          if (activeCore) {
            const subscribe = activeCore.on.bind(activeCore) as (
              e: string,
              f: (...args: unknown[]) => void,
            ) => () => void;
            sub.off = subscribe(event, fn);
          }
          eventSubs.push(sub);
          return () => {
            sub.off?.();
            const index = eventSubs.indexOf(sub);
            if (index >= 0) eventSubs.splice(index, 1);
          };
        };
      }
      if (!activeCore) return () => Promise.resolve(undefined);
      const value = activeCore[prop as keyof Core];
      if (typeof value === "function") return value.bind(activeCore);
      return value;
    },
  },
);
Object.assign(view, {
  incarnamind: bridge,
  incarnamindFiles: bridge,
  localStorage: fakeLocalStorage,
});
vi.stubGlobal("window", view);
vi.stubGlobal("document", page);
vi.stubGlobal("navigator", { userAgent: "node" });
vi.stubGlobal("localStorage", fakeLocalStorage);

const {
  deleteNoteConversation,
  seedConversationFor,
  selectConversation,
  startNewConversation,
  useNoteColumns,
  useNoteConversations,
} = await import("../../src/renderer/src/noteConversations");
const { askInNote, useNoteAsks } = await import("../../src/renderer/src/ownAiInNote");

function resetRendererState(): void {
  useNoteConversations.setState({ list: [], loaded: false });
  useNoteAsks.setState({ byConversation: {}, pendingByPairing: {}, endedByTurn: {} });
  useNoteColumns.setState({
    open: false,
    activeByPairing: {},
    selectedPairingByMind: {},
    seeded: {},
    adoptFirstByPairing: {},
    draftByMind: {},
    at: null,
    changed: 0,
    turnsCache: null,
    historyOpenRequested: false,
  });
}

function testAgents(dataDir: string) {
  return {
    socketPath: agentSocketPath(dataDir),
    launcher: { command: process.execPath, args: [] },
    version: "0.0.0-test",
  };
}

function instantRunner(): OwnAiRunner {
  return {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      request.started?.();
      return { kind: "finished", reply: "Harbour opens in June." };
    },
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

function closeCore(core: Core): void {
  if (activeCore === core) setActiveCore(null);
  core.close();
  const idx = openCores.indexOf(core);
  if (idx >= 0) openCores.splice(idx, 1);
}

afterEach(() => {
  setActiveCore(null);
  for (const core of [...openCores]) {
    core.close();
  }
  openCores.length = 0;
  storage.clear();
  getItemSpy.mockClear();
  setItemSpy.mockClear();
  removeItemSpy.mockClear();
  resetRendererState();
});

describe("reopening after a new conversation when localStorage stayed on the earlier one (#1741)", () => {
  // protects=starting blank from the window saves the new conversation in SQLite, restart opens it while ignoring and removing the retired localStorage key without reading it, and explicit History/New/delete choices persist across restart (#1741); fails_when=seedConversationFor reads or leaves incarnamind.noteConversation.active, or starting blank fails to persist its pointer
  it("opens the conversation started from a blank screen on restart and removes the legacy localStorage map without reading it", async () => {
    const dataDir = await createTempDataFolder();
    let tick = Date.parse("2026-12-15T14:49:35.000Z");
    const now = () => {
      tick += 1_000;
      return new Date(tick);
    };
    const runner = instantRunner();

    const firstCore = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(firstCore);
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

    const first = await askAndLand(firstCore, {
      mindId: mind.id,
      words: "What does the harbour plan add?",
      pairingId: pairing.id,
    });
    await askAndLand(firstCore, {
      mindId: mind.id,
      words: "Summarise the ferry interviews",
      pairingId: pairing.id,
      conversationId: first.conversationId,
    });
    selectConversation(pairing.id, first.conversationId);
    // Simulate retired localStorage still holding Conv 1 from before the update, alongside place.
    storage.set(LEGACY_ACTIVE_KEY, JSON.stringify({ [pairing.id]: first.conversationId }));
    storage.set(PLACE_KEY, "column");

    // Starting blank from the window and sending a request writes Conv 2 via selectConversation.
    startNewConversation(pairing.id);
    const seenEnded = new Set<string>();
    let secondConversationId = "";
    let secondTurnId = "";
    let resolveEnded: () => void = () => undefined;
    const endedSecond = new Promise<void>((resolve) => {
      resolveEnded = resolve;
    });
    const offSecond = firstCore.on("agents.noteTurn", (event) => {
      if (event.state === "working") return;
      seenEnded.add(event.turnId);
      if (secondTurnId && event.turnId === secondTurnId) {
        offSecond();
        resolveEnded();
      }
    });
    const went = await askInNote(
      mind.id,
      { words: "And when does it open?", quote: "", selection: null },
      {
        pairingId: pairing.id,
        onTurn: (info) => {
          secondConversationId = info.conversationId;
          secondTurnId = info.turnId;
        },
      },
    );
    expect(went).toBe("started");
    if (seenEnded.has(secondTurnId)) offSecond();
    else await endedSecond;
    expect(secondConversationId).not.toBe("");
    expect(secondConversationId).not.toBe(first.conversationId);
    await vi.waitFor(async () => {
      expect((await firstCore.noteActiveConversations())[pairing.id]).toBe(secondConversationId);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    closeCore(firstCore);

    // Fresh app start on the same SQLite database with the retired localStorage key still present.
    const reopened = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(reopened);
    resetRendererState();
    getItemSpy.mockClear();
    removeItemSpy.mockClear();

    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBe(secondConversationId);
    expect(storage.has(LEGACY_ACTIVE_KEY)).toBe(false);
    expect(storage.get(PLACE_KEY)).toBe("column");
    expect(removeItemSpy).toHaveBeenCalledTimes(1);
    expect(removeItemSpy).toHaveBeenCalledWith(LEGACY_ACTIVE_KEY);
    expect(getItemSpy).not.toHaveBeenCalledWith(LEGACY_ACTIVE_KEY);

    // Explicit History selection survives restart even if localStorage is cleared.
    selectConversation(pairing.id, first.conversationId);
    await vi.waitFor(async () => {
      expect((await reopened.noteActiveConversations())[pairing.id]).toBe(first.conversationId);
    });
    storage.clear();
    closeCore(reopened);

    const thirdCore = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(thirdCore);
    resetRendererState();
    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBe(first.conversationId);

    // Explicit New conversation (null) survives restart even if localStorage is empty.
    startNewConversation(pairing.id);
    await vi.waitFor(async () => {
      expect((await thirdCore.noteActiveConversations())[pairing.id]).toBeNull();
    });
    closeCore(thirdCore);

    const fourthCore = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(fourthCore);
    resetRendererState();
    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBeNull();

    // Selecting and deleting the active conversation leaves null after restart.
    selectConversation(pairing.id, secondConversationId);
    await deleteNoteConversation(secondConversationId);
    closeCore(fourthCore);

    const fifthCore = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(fifthCore);
    resetRendererState();
    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBeNull();
    closeCore(fifthCore);
  });

  // protects=when a request runs (and queues a follow-up) in A while the window shows B, a window reload mid-run still opens running A, while quitting and restarting opens B (#1741); fails_when=a stored turn in A overwrites the saved pointer to B or a mid-run reload stops opening running A
  it("opens B after restart when a request runs in A while the window shows B, while reload mid-run still opens A (#1741)", async () => {
    const dataDir = await createTempDataFolder();
    let tick = Date.parse("2026-12-15T15:00:00.000Z");
    const now = () => {
      tick += 1_000;
      return new Date(tick);
    };
    let holdNextRun = false;
    let markEntered: () => void = () => undefined;
    let openGate: () => void = () => undefined;
    const runEntered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const runGate = new Promise<void>((resolve) => {
      openGate = resolve;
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
          markEntered();
          await runGate;
        }
        return { kind: "finished", reply: "Harbour opens in June." };
      },
    };

    const core1 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(core1);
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

    const convB = await askAndLand(core1, {
      mindId: mind.id,
      words: "Conversation B",
      pairingId: pairing.id,
      conversationId: null,
    });
    const convA = await askAndLand(core1, {
      mindId: mind.id,
      words: "Conversation A",
      pairingId: pairing.id,
      conversationId: null,
    });

    // Start a request in A while A is on screen, then switch the window to show B.
    selectConversation(pairing.id, convA.conversationId);
    holdNextRun = true;
    const startedA = await core1.askInNote({
      mindId: mind.id,
      words: "Long work in A",
      pairingId: pairing.id,
      conversationId: convA.conversationId,
    });
    expect(startedA.kind).toBe("started");
    await runEntered;

    selectConversation(pairing.id, convB.conversationId);
    await vi.waitFor(async () => {
      expect((await core1.noteActiveConversations())[pairing.id]).toBe(convB.conversationId);
    });

    // Store another turn into running A while the window is showing B.
    const queuedInA = await core1.askInNote({
      mindId: mind.id,
      words: "Queued follow-up in A",
      pairingId: pairing.id,
      conversationId: convA.conversationId,
    });
    expect(queuedInA.kind).toBe("sent");
    expect((await core1.noteActiveConversations())[pairing.id]).toBe(convB.conversationId);

    // Reloading the window while A is still running must still open running A, without clobbering B in SQLite.
    resetRendererState();
    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBe(convA.conversationId);
    expect((await core1.noteActiveConversations())[pairing.id]).toBe(convB.conversationId);

    // Quitting mid-run and restarting opens B (what the User last had on screen), not A.
    closeCore(core1);
    openGate();

    const core2 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(core2);
    resetRendererState();
    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBe(convB.conversationId);
    closeCore(core2);
  });

  // protects=with two connected AIs (A1 picked for AI 1, B2 newest for AI 2), seeding AI 1 after restart opens A1 without altering AI 2 and seeding AI 2 opens B2, removing legacy localStorage once (#1741); fails_when=seeding one pairing mutates another pairing or overwrites per-pairing picks
  it("keeps two connected AIs independent across restart and does not alter the second when seeding the first (#1741)", async () => {
    const dataDir = await createTempDataFolder();
    let tick = Date.parse("2026-12-15T15:10:00.000Z");
    const now = () => {
      tick += 1_000;
      return new Date(tick);
    };
    const runner = instantRunner();

    const core1 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(core1);
    const folder = await core1.createLibraryGroup({ name: "Harbour", description: "" });
    const mind = await core1.createMind({ title: "Harbour notes", folderId: folder.id });
    await core1.setAgentsEnabled(true);
    const { pairing: ai1 } = await core1.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const { pairing: ai2 } = await core1.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [folder.id],
      propose: true,
    });
    await core1.allowDataFlow("agents", `agent:${ai1.id}`);
    await core1.allowDataFlow("hosted-agents", `agent:${ai1.id}`);
    await core1.allowDataFlow("agents", `agent:${ai2.id}`);
    await core1.allowDataFlow("hosted-agents", `agent:${ai2.id}`);

    const a1 = await askAndLand(core1, {
      mindId: mind.id,
      words: "AI 1 older",
      pairingId: ai1.id,
      conversationId: null,
    });
    await askAndLand(core1, {
      mindId: mind.id,
      words: "AI 1 newer",
      pairingId: ai1.id,
      conversationId: null,
    });
    await askAndLand(core1, {
      mindId: mind.id,
      words: "AI 2 older",
      pairingId: ai2.id,
      conversationId: null,
    });
    const b2 = await askAndLand(core1, {
      mindId: mind.id,
      words: "AI 2 newest",
      pairingId: ai2.id,
      conversationId: null,
    });

    // Pick older A1 for AI 1; leave AI 2 with no explicit pick so newest B2 opens for AI 2.
    selectConversation(ai1.id, a1.conversationId);
    await vi.waitFor(async () => {
      expect(await core1.noteActiveConversations()).toEqual({ [ai1.id]: a1.conversationId });
    });
    storage.set(LEGACY_ACTIVE_KEY, JSON.stringify({ [ai1.id]: "stale", [ai2.id]: "stale" }));
    closeCore(core1);

    const core2 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(core2);
    resetRendererState();
    getItemSpy.mockClear();
    removeItemSpy.mockClear();

    // Seed AI 1 first: opens A1 and leaves AI 2 untouched in both renderer state and SQLite.
    await seedConversationFor(mind.id, ai1.id);
    expect(useNoteColumns.getState().activeByPairing[ai1.id]).toBe(a1.conversationId);
    expect(Object.hasOwn(useNoteColumns.getState().activeByPairing, ai2.id)).toBe(false);
    expect(useNoteColumns.getState().seeded[ai2.id]).toBeUndefined();
    expect(await core2.noteActiveConversations()).toEqual({ [ai1.id]: a1.conversationId });

    // Seed AI 2 second: opens newest B2 without disturbing AI 1, and legacy removeItem ran only once.
    await seedConversationFor(mind.id, ai2.id);
    expect(useNoteColumns.getState().activeByPairing[ai2.id]).toBe(b2.conversationId);
    expect(useNoteColumns.getState().activeByPairing[ai1.id]).toBe(a1.conversationId);
    expect(storage.has(LEGACY_ACTIVE_KEY)).toBe(false);
    expect(removeItemSpy).toHaveBeenCalledTimes(1);
    expect(removeItemSpy).toHaveBeenCalledWith(LEGACY_ACTIVE_KEY);
    expect(getItemSpy).not.toHaveBeenCalledWith(LEGACY_ACTIVE_KEY);
    closeCore(core2);
  });

  // protects=two windows on different Notes picking A1 for AI 1 and A2 for AI 2 do not clobber each other across restart, and seeding AI 1 leaves AI 2 untouched (#1741); fails_when=window 2's selection overwrites window 1's pick or seeding the first pairing alters the second
  it("preserves picks from two windows on different Notes for two AIs across restart (#1741)", async () => {
    const dataDir = await createTempDataFolder();
    let tick = Date.parse("2026-12-15T15:20:00.000Z");
    const now = () => {
      tick += 1_000;
      return new Date(tick);
    };
    const runner = instantRunner();

    const core1 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(core1);
    const folder = await core1.createLibraryGroup({ name: "Harbour", description: "" });
    const note1 = await core1.createMind({ title: "Note One", folderId: folder.id });
    const note2 = await core1.createMind({ title: "Note Two", folderId: folder.id });
    await core1.setAgentsEnabled(true);
    const { pairing: ai1 } = await core1.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const { pairing: ai2 } = await core1.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [folder.id],
      propose: true,
    });
    await core1.allowDataFlow("agents", `agent:${ai1.id}`);
    await core1.allowDataFlow("hosted-agents", `agent:${ai1.id}`);
    await core1.allowDataFlow("agents", `agent:${ai2.id}`);
    await core1.allowDataFlow("hosted-agents", `agent:${ai2.id}`);

    const a1 = await askAndLand(core1, {
      mindId: note1.id,
      words: "Note 1 AI 1 pick",
      pairingId: ai1.id,
      conversationId: null,
    });
    await askAndLand(core1, {
      mindId: note1.id,
      words: "Note 1 AI 1 newer",
      pairingId: ai1.id,
      conversationId: null,
    });
    const a2 = await askAndLand(core1, {
      mindId: note2.id,
      words: "Note 2 AI 2 pick",
      pairingId: ai2.id,
      conversationId: null,
    });
    await askAndLand(core1, {
      mindId: note2.id,
      words: "Note 2 AI 2 newer",
      pairingId: ai2.id,
      conversationId: null,
    });

    // Window 1 (Note 1) has only AI 1 in its local state and picks A1.
    resetRendererState();
    selectConversation(ai1.id, a1.conversationId);
    await vi.waitFor(async () => {
      expect((await core1.noteActiveConversations())[ai1.id]).toBe(a1.conversationId);
    });

    // Window 2 (Note 2) has its own independent empty state (no AI 1 entry) and picks A2 for AI 2.
    resetRendererState();
    selectConversation(ai2.id, a2.conversationId);
    await vi.waitFor(async () => {
      expect(await core1.noteActiveConversations()).toEqual({
        [ai1.id]: a1.conversationId,
        [ai2.id]: a2.conversationId,
      });
    });
    closeCore(core1);

    // After restart, seed AI 1 on Note 1 then AI 2 on Note 2: each opens its own pick and seeding AI 1 leaves AI 2 untouched.
    const core2 = startCore(dataDir, { ownAi: runner, now, agents: testAgents(dataDir) });
    setActiveCore(core2);
    resetRendererState();

    await seedConversationFor(note1.id, ai1.id);
    expect(useNoteColumns.getState().activeByPairing[ai1.id]).toBe(a1.conversationId);
    expect(Object.hasOwn(useNoteColumns.getState().activeByPairing, ai2.id)).toBe(false);
    expect(useNoteColumns.getState().seeded[ai2.id]).toBeUndefined();
    expect(await core2.noteActiveConversations()).toEqual({
      [ai1.id]: a1.conversationId,
      [ai2.id]: a2.conversationId,
    });

    await seedConversationFor(note2.id, ai2.id);
    expect(useNoteColumns.getState().activeByPairing[ai2.id]).toBe(a2.conversationId);
    expect(useNoteColumns.getState().activeByPairing[ai1.id]).toBe(a1.conversationId);
    closeCore(core2);
  });
});

/**
 * Reopening a Note after starting a new conversation and quitting immediately (before Chromium
 * flushes localStorage) must open the newest conversation from SQLite, not a stale earlier one
 * left in localStorage (#1741).
 */
import { DOMParser } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import type { NoteTurnEvent } from "../../src/core/api";
import { createTempDataFolder, startCore } from "../helpers/core";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;

let activeCore: Core | null = null;
const storage = new Map<string, string>();
const fakeLocalStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, value);
  },
  removeItem: (key: string) => {
    storage.delete(key);
  },
  clear: () => {
    storage.clear();
  },
};

const bridge = new Proxy(
  {},
  {
    get: (_target, prop) => {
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
const { useNoteAsks } = await import("../../src/renderer/src/ownAiInNote");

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

describe("reopening after a new conversation when localStorage stayed on the earlier one (#1741)", () => {
  // protects=reopening after a new conversation finishes opens that newest conversation even when Chromium localStorage never flushed past the earlier conversation before exit (#1741); fails_when=seedConversationFor trusts a stale localStorage entry over core SQLite and reopens the earlier conversation
  it("opens the newest conversation on restart even if localStorage still holds the earlier conversation", async () => {
    const dataDir = await createTempDataFolder();
    let tick = Date.parse("2026-12-15T14:49:35.000Z");
    const now = () => {
      tick += 1_000;
      return new Date(tick);
    };
    const runner = instantRunner();

    const testAgents = {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [] },
      version: "0.0.0-test",
    };
    const firstCore = startCore(dataDir, { ownAi: runner, now, agents: testAgents });
    activeCore = firstCore;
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
    // Chromium flushed localStorage while Conv 1 was active (5 s commit batch), then the app
    // exited after Conv 2 landed in SQLite without flushing the later localStorage write.
    storage.set(
      "incarnamind.noteConversation.active",
      JSON.stringify({ [pairing.id]: first.conversationId }),
    );

    const second = await askAndLand(firstCore, {
      mindId: mind.id,
      words: "And when does it open?",
      pairingId: pairing.id,
      conversationId: null,
    });
    expect(second.conversationId).not.toBe(first.conversationId);
    firstCore.close();

    // Fresh app start on the same SQLite database with the unflushed localStorage still on Conv 1.
    const reopened = startCore(dataDir, { ownAi: runner, now, agents: testAgents });
    activeCore = reopened;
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

    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBe(second.conversationId);

    // Explicit History selection survives restart even if localStorage is cleared.
    selectConversation(pairing.id, first.conversationId);
    await vi.waitFor(async () => {
      expect((await reopened.noteActiveConversations())[pairing.id]).toBe(first.conversationId);
    });
    storage.clear();
    reopened.close();

    const thirdCore = startCore(dataDir, { ownAi: runner, now, agents: testAgents });
    activeCore = thirdCore;
    useNoteConversations.setState({ list: [], loaded: false });
    useNoteColumns.setState({ activeByPairing: {}, seeded: {}, adoptFirstByPairing: {} });
    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBe(first.conversationId);

    // Explicit New conversation (null) survives restart even if localStorage is empty.
    startNewConversation(pairing.id);
    await vi.waitFor(async () => {
      expect((await thirdCore.noteActiveConversations())[pairing.id]).toBeNull();
    });
    thirdCore.close();

    const fourthCore = startCore(dataDir, { ownAi: runner, now, agents: testAgents });
    activeCore = fourthCore;
    useNoteConversations.setState({ list: [], loaded: false });
    useNoteColumns.setState({ activeByPairing: {}, seeded: {}, adoptFirstByPairing: {} });
    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBeNull();

    // Selecting and deleting the active conversation leaves null after restart.
    selectConversation(pairing.id, second.conversationId);
    await deleteNoteConversation(second.conversationId);
    fourthCore.close();

    const fifthCore = startCore(dataDir, { ownAi: runner, now, agents: testAgents });
    activeCore = fifthCore;
    useNoteConversations.setState({ list: [], loaded: false });
    useNoteColumns.setState({ activeByPairing: {}, seeded: {}, adoptFirstByPairing: {} });
    await seedConversationFor(mind.id, pairing.id);
    expect(useNoteColumns.getState().activeByPairing[pairing.id]).toBeNull();
  });
});

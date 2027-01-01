/**
 * Every way an own-AI check can finish around `core.checkItem` settling clears the working sign
 * instead of reviving it forever.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPairing, CoreEvents } from "../../src/core/api";
import { backgroundStartResultEntry } from "../../src/renderer/src/askedAgentBackground";

type Handler<K extends keyof CoreEvents> = (payload: CoreEvents[K]) => void;
const listeners = new Map<keyof CoreEvents, Set<Handler<keyof CoreEvents>>>();

function emit<K extends keyof CoreEvents>(event: K, payload: CoreEvents[K]): void {
  for (const fn of listeners.get(event) ?? []) {
    (fn as Handler<K>)(payload);
  }
}

const checkItemMock = vi.fn();

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on<K extends keyof CoreEvents>(event: K, handler: Handler<K>): () => void {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(handler as Handler<keyof CoreEvents>);
      return () => {
        set?.delete(handler as Handler<keyof CoreEvents>);
      };
    },
    checkItem: checkItemMock,
  },
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: {
    getState: () => ({
      chatReadiness: null,
      documents: [],
      reportError: vi.fn(),
    }),
    subscribe: () => () => {},
  },
}));

const { installAskedAgent, useAgentAsked } = await import("../../src/renderer/src/askedAgent");
const { checkInBackground, pressCheck } = await import("../../src/renderer/src/itemCheck");
const { askToCheck } = await import("../../src/renderer/src/askToCheck");
const { useReplyChecks } = await import("../../src/renderer/src/replyCheck");

const PAIRING: AgentPairing = {
  id: "pairing-1",
  name: "Claude Code",
  client: "claude-code",
  folderIds: [],
  propose: false,
  createdAt: "2027-01-01T00:00:00.000Z",
  lastUsedAt: null,
};

describe("own-AI check working sign clears even when the check finishes in flight", () => {
  beforeEach(() => {
    installAskedAgent();
    useAgentAsked.setState({ byKey: {} });
    useReplyChecks.setState({ byTurn: {} });
    checkItemMock.mockReset();
  });

  // protects=a fast own-AI check that emits agents.ownCheck before core.checkItem resolves does not leave note-check stuck working; fails_when=heardOwnAiStart puts working back after ended already cleared it
  it("clears the working sign when agents.ownCheck lands before pressCheck resolves", async () => {
    checkItemMock.mockImplementation(async () => {
      emit("agents.ownCheckStarted", {
        mindId: "mind-fast",
        pairing: PAIRING,
        at: "2027-01-01T00:00:01.000Z",
        progress: { done: 0, total: 1 },
      });
      emit("agents.ownCheck", {
        mindId: "mind-fast",
        pairingId: PAIRING.id,
        outcome: "landed",
        problem: null,
      });
      return {
        kind: "own-ai",
        targetId: "mind-fast",
        start: { kind: "started", pairing: PAIRING, progress: { done: 0, total: 1 } },
      };
    });

    await pressCheck({ kind: "note", mindId: "mind-fast" });
    expect(useAgentAsked.getState().byKey["mind:mind-fast"]).toBeUndefined();
  });

  // protects=checkInBackground and askToCheck never overwrite a fast failure or completion back to working; fails_when=late started result replaces failed or cleared state
  it("keeps failed state when a fast check fails before askToCheck or checkInBackground resolves", async () => {
    checkItemMock.mockImplementation(async () => {
      emit("agents.ownCheckStarted", {
        mindId: "mind-fail",
        pairing: PAIRING,
        at: "2027-01-01T00:00:02.000Z",
      });
      emit("agents.ownCheck", {
        mindId: "mind-fail",
        pairingId: PAIRING.id,
        outcome: "failed",
        problem: "failed",
      });
      return {
        kind: "own-ai",
        targetId: "mind-fail",
        start: { kind: "started", pairing: PAIRING },
      };
    });

    await askToCheck("mind-fail");
    expect(useAgentAsked.getState().byKey["mind:mind-fail"]?.state).toBe("failed");

    useAgentAsked.setState({ byKey: {} });
    checkItemMock.mockImplementation(async () => {
      emit("agents.ownCheckStarted", {
        mindId: "mind-bg",
        pairing: PAIRING,
        at: "2027-01-01T00:00:03.000Z",
      });
      emit("agents.ownCheck", {
        mindId: "mind-bg",
        pairingId: PAIRING.id,
        outcome: "stopped",
        problem: null,
      });
      return {
        kind: "own-ai",
        targetId: "mind-bg",
        start: { kind: "started", pairing: PAIRING },
      };
    });

    await checkInBackground({ kind: "note", mindId: "mind-bg" }, PAIRING.id);
    expect(useAgentAsked.getState().byKey["mind:mind-bg"]).toBeUndefined();
  });

  // protects=preserving started timestamp prevents sameRun from mismatching when checkItem resolves while ended waits on afterCheckDocRefresh; fails_when=backgroundStartResultEntry replaces at with a newer timestamp
  it("preserves the run timestamp when the run is already working", () => {
    const startedAt = "2027-01-01T00:00:09.000Z";
    const entry = backgroundStartResultEntry(
      "file:doc-1:hash-1",
      { kind: "started", pairing: PAIRING },
      { agent: PAIRING, state: "working", background: true, at: startedAt },
    );
    expect(entry.at).toBe(startedAt);
  });

  // protects=a fast reply check that finishes before pressCheck resolves clears working state too; fails_when=agents.replyCheck is missed or overwritten by heardReplyStart
  it("clears reply working state when agents.replyCheck lands before pressCheck resolves", async () => {
    checkItemMock.mockImplementation(async () => {
      emit("agents.replyCheck", {
        turnId: "turn-fast",
        conversationId: "conv-1",
        mindId: "mind-1",
        pairingId: PAIRING.id,
        outcome: "landed",
        problem: null,
      });
      return {
        kind: "own-ai",
        targetId: "reply:turn-fast",
        start: { kind: "started", pairing: PAIRING },
      };
    });

    await pressCheck({
      kind: "reply",
      turnId: "turn-fast",
    });
    expect(useReplyChecks.getState().byTurn["turn-fast"]).toBeUndefined();
  });
});

import { beforeEach, describe, expect, test, vi } from "vitest";
import { translate } from "../../src/shared/i18n";

const askInNoteMock = vi.hoisted(() => vi.fn(async () => "started" as const));

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined },
}));

vi.mock("../../src/renderer/src/ownAiInNote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/renderer/src/ownAiInNote")>();
  return {
    ...actual,
    askInNote: askInNoteMock,
  };
});

import {
  deriveCardFollowUpState,
  sendCardFollowUp,
  useCardFollowUps,
} from "../../src/renderer/src/editor/changeCardFollowUp";
import { useNoteAsks, useNoteColumns } from "../../src/renderer/src/ownAiInNote";

const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);

beforeEach(() => {
  vi.clearAllMocks();
  askInNoteMock.mockResolvedValue("started");
  useCardFollowUps.setState({ byKey: {} });
  useNoteColumns.setState({
    activeByPairing: {},
    seeded: {},
    draftByMind: {},
    selectedPairingByMind: {},
  });
  useNoteAsks.setState({
    byConversation: {},
    pendingByPairing: {},
    endedByTurn: {},
    lastByMind: {},
  });
});

describe("Change Card follow-up conversation targeting (#4196 Thread 6)", () => {
  test("does not queue a Note A card follow-up into Note B's running turn on the same pairing", async () => {
    useNoteColumns.setState({
      activeByPairing: { "pair-1": "conv-B" },
      seeded: { "pair-1": true },
    });
    useNoteAsks.setState({
      byConversation: {
        "conv-B": {
          conversationId: "conv-B",
          mindId: "note-B",
          turnId: "turn-B",
          pairingId: "pair-1",
          agent: "Claude Code",
          state: "working",
          doing: null,
          startedAt: "2026-12-06T10:00:00.000Z",
          problem: null,
          versions: null,
          reply: "",
          citations: [],
          checkDoc: null,
          changed: 0,
          waiting: [],
          made: [],
          fresh: false,
          quiet: false,
          documentsFound: 0,
          questions: [],
          mode: null,
          queued: [],
          held: [],
          asked: { words: "Work on Note B", quote: "", selection: null },
        },
      },
    });

    await sendCardFollowUp({
      mindId: "note-A",
      card: { id: "prop-A", ids: ["prop-A"], request: "req-A" },
      summary: 'Replace "old" with "new"',
      agent: "Claude Code",
      pairingId: "pair-1",
      typed: "Make it shorter",
      t,
    });

    expect(askInNoteMock).toHaveBeenCalledTimes(1);
    const [calledMindId, , calledOpts] = askInNoteMock.mock.calls[0] as unknown as [
      string,
      unknown,
      { conversationId?: string | null; intoRunning?: boolean },
    ];
    expect(calledMindId).toBe("note-A");
    expect(calledOpts.intoRunning).not.toBe(true);
    expect(calledOpts.conversationId).not.toBe("conv-B");
  });

  test("queues a Note A card follow-up into Note A's own running turn", async () => {
    useNoteColumns.setState({
      activeByPairing: { "pair-1": "conv-A" },
      seeded: { "pair-1": true },
    });
    useNoteAsks.setState({
      byConversation: {
        "conv-A": {
          conversationId: "conv-A",
          mindId: "note-A",
          turnId: "turn-A",
          pairingId: "pair-1",
          agent: "Claude Code",
          state: "working",
          doing: null,
          startedAt: "2026-12-06T10:00:00.000Z",
          problem: null,
          versions: null,
          reply: "",
          citations: [],
          checkDoc: null,
          changed: 0,
          waiting: [],
          made: [],
          fresh: false,
          quiet: false,
          documentsFound: 0,
          questions: [],
          mode: null,
          queued: [],
          held: [],
          asked: { words: "Look over Note A", quote: "", selection: null },
        },
      },
    });

    await sendCardFollowUp({
      mindId: "note-A",
      card: { id: "prop-A", ids: ["prop-A"], request: "req-A" },
      summary: 'Replace "old" with "new"',
      agent: "Claude Code",
      pairingId: "pair-1",
      typed: "Make it shorter",
      t,
    });

    expect(askInNoteMock).toHaveBeenCalledTimes(1);
    const [calledMindId, , calledOpts] = askInNoteMock.mock.calls[0] as unknown as [
      string,
      unknown,
      { conversationId?: string | null; intoRunning?: boolean },
    ];
    expect(calledMindId).toBe("note-A");
    expect(calledOpts.intoRunning).toBe(true);
    expect(calledOpts.conversationId).toBe("conv-A");
  });

  test("failed or dropped follow-up turns clear busy state so Accept and Reject are never stuck disabled", () => {
    const entry = {
      mindId: "note-A",
      cardId: "prop-A",
      request: "req-A",
      conversationId: "conv-A",
      turnId: "turn-2",
      agent: "Claude Code",
      words: "Shorter please",
      phase: "working" as const,
      problem: null,
    };
    // Failed turn transitions to phase: "failed" (not busy, so Accept/Reject are enabled).
    const failed = deriveCardFollowUpState(
      entry,
      undefined,
      { state: "failed", changed: 0 },
      undefined,
    );
    expect(failed.view?.phase).toBe("failed");

    // Dropped/discarded turn (no ended entry and no active/queued ask) clears immediately.
    const dropped = deriveCardFollowUpState(entry, undefined, undefined, undefined);
    expect(dropped.view).toBeNull();
    expect(dropped.clear).toBe(true);
  });
});

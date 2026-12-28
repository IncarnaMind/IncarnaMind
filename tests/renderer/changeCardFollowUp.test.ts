import { readFileSync } from "node:fs";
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
import { shouldShowNarrowApplied } from "../../src/renderer/src/editor/changeCards";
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
      ids: ["prop-A"],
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

  test("sends a non-empty quote summary so NoteColumn hides Send again and cannot replay a card revision as an ordinary edit (#4196 ownAiConversations.ts:2042)", async () => {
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
    const [, asked] = askInNoteMock.mock.calls[0] as unknown as [
      string,
      { words: string; quote: string; reviseProposal?: { request: string; ids: string[] } },
    ];
    expect(asked.quote).toBe('Replace "old" with "new"');
    expect(asked.reviseProposal).toEqual({ request: "req-A", ids: ["prop-A"] });
  });

  test("narrow applied dock stays available with 0 or 1 waiting card when no foot bar exposes Undo (#4196 ChangeCardsLayer.tsx:376)", () => {
    expect(shouldShowNarrowApplied(false, 0, true, false)).toBe(true);
    expect(shouldShowNarrowApplied(false, 1, true, false)).toBe(true);
    // Once 2+ waiting cards show ChangesFootBar in narrow mode, foot bar exposes Undo instead.
    expect(shouldShowNarrowApplied(false, 2, true, false)).toBe(false);
    // While an active narrow waiting card is open or live applied line exists, dock yields.
    expect(shouldShowNarrowApplied(true, 1, true, false)).toBe(false);
    expect(shouldShowNarrowApplied(false, 1, true, true)).toBe(false);
    expect(shouldShowNarrowApplied(false, 1, false, false)).toBe(false);
  });

  test("narrow card and follow-up subtrees are keyed by mindId and cardId so drafts never leak across cards (#4196 ChangeCardsLayer.tsx:381)", () => {
    const layer = readFileSync("src/renderer/src/editor/ChangeCardsLayer.tsx", "utf8");
    expect(layer).toMatch(/key=\{`\$\{mindId\}:\$\{narrowCard\.id\}`\}/);
    const cardView = readFileSync("src/renderer/src/editor/ChangeCardView.tsx", "utf8");
    expect(cardView).toMatch(/key=\{`\$\{mindId\}:\$\{card\.id\}`\}/);
  });

  test("shows typed-in-suggestion refusal inline on the Change Card in en and zh-CN without reporting an error", async () => {
    const { InvalidInputError } = await import("../../src/core/errors");
    const { useCardFollowUps } = await import("../../src/renderer/src/editor/changeCardFollowUp");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const reportSpy = vi.spyOn(useAppStore.getState(), "reportError");

    for (const [lang, expected] of [
      ["en", "This suggestion has been changed since. Accept or reject it first."],
      ["zh-CN", "这条建议之后又有改动。请先接受或拒绝它。"],
    ] as const) {
      askInNoteMock.mockRejectedValueOnce(
        new InvalidInputError({ key: "error.noteAsk.typedInProposal" }),
      );
      const ok = await sendCardFollowUp({
        mindId: "note-A",
        card: { id: "prop-typed", ids: ["prop-typed"], request: "req-typed" },
        summary: "Tick item",
        agent: "Claude Code",
        pairingId: "pair-1",
        typed: "Do it differently",
        t: (key, params) => translate(lang, key as Parameters<typeof translate>[1], params),
      });
      expect(ok).toBe(false);
      const entry = useCardFollowUps.getState().byKey["note-A:prop-typed"];
      expect(entry?.phase).toBe("failed");
      expect(entry?.problem).toBe(expected);
    }
    expect(reportSpy).not.toHaveBeenCalled();
    reportSpy.mockRestore();
  });
});

/**
 * Renderer wiring for #4454 follow-ups (#822):
 * - `askedFromTurn` and `sendUnsent` carry `fix`, `composed`, and `fixAsk` through to `askInNote`.
 * - `discardUnsentInNote` restores structured payload on Undo via `restoreDiscardedInNote`.
 * - Oversized held/carried turn problems format identically in EN and zh-CN and show on the turn
 *   row when open (or on the folded pill when closed), never overwriting the Note input box.
 */
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type {
  AgentPairing,
  NoteComposedRequest,
  NoteFixRequest,
  NoteRequestInput,
  NoteTurn,
  NoteTurnRestoreInput,
} from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { translate } from "../../src/shared/i18n";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
const claude = { id: "p1", name: "Claude Code", client: "claude-code" } as AgentPairing;

const bridge = {
  on: () => () => undefined,
  askCalls: [] as NoteRequestInput[],
  askResult: {
    kind: "started",
    pairing: claude,
    conversationId: "conv-1",
    turnId: "turn-new",
  } as unknown,
  askError: null as Error | null,
  askInNote: async (input: NoteRequestInput) => {
    bridge.askCalls.push(input);
    if (bridge.askError) throw bridge.askError;
    return bridge.askResult;
  },
  linkAskCalls: [] as { pairingId: string; mindId: string | null; ask: unknown }[],
  askAgent: async (input: { pairingId: string; mindId: string | null; ask: unknown }) => {
    bridge.linkAskCalls.push(input);
    return { kind: "opened" as const };
  },
  discarded: [] as [string, string][],
  discardInNote: async (conversationId: string, turnId: string) => {
    bridge.discarded.push([conversationId, turnId]);
    return true;
  },
  restored: [] as [string, string, NoteTurnRestoreInput | string][],
  restoreDiscardedInNote: async (
    conversationId: string,
    turnId: string,
    restore: NoteTurnRestoreInput | string,
  ) => {
    bridge.restored.push([conversationId, turnId, restore]);
    return "restored" as const;
  },
  noteConversations: async () => [],
  listAgentsToAsk: async () => [claude],
  listNoteAgents: async () => [claude],
  noteRunningTurns: async () => [],
  ownAiRunsHere: async () => true,
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
vi.stubGlobal("window", view);
vi.stubGlobal("document", page);
vi.stubGlobal("navigator", { userAgent: "node" });

const {
  askedFromTurn,
  askFromStoredTurn,
  discardUnsentInNote,
  sendUnsent,
  setNoteDraft,
  useNoteColumns,
} = await import("../../src/renderer/src/ownAiInNote");
const { isUnsentRowProblem, storedPreflightTurnOf } = await import(
  "../../src/renderer/src/ownAiTurnRestore"
);
const { failureProblemText } = await import(
  "../../src/renderer/src/components/noteAsk/noteAskProblemText"
);
const { useUndo } = await import("../../src/renderer/src/undo");

const en = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);
const zh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("zh-CN", key, params);

beforeEach(() => {
  bridge.askCalls = [];
  bridge.askResult = {
    kind: "started",
    pairing: claude,
    conversationId: "conv-1",
    turnId: "turn-new",
  };
  bridge.askError = null;
  bridge.linkAskCalls = [];
  bridge.discarded = [];
  bridge.restored = [];
  useUndo.setState({ done: [], undone: [], line: null, running: null, making: 0, places: [] });
  useNoteColumns.setState({
    open: true,
    activeByPairing: { p1: "conv-1" },
    turnsCache: null,
    changed: 0,
    draftByMind: {},
  });
});

describe("Resending stored Fix and composed turns in renderer (#822)", () => {
  // protects=askedFromTurn and sendUnsent forward fix, composed, and fixAsk to core.askInNote and keep Not sent rows intact on refusal (#822); fails_when=sendUnsent strips fix/composed or discards a refused turn
  test("forwards fix, composed, and fixAsk on sendUnsent and keeps row on refusal", async () => {
    const fix: NoteFixRequest = {
      sentences: [{ sentence: "Revenue was $10M.", verdict: "contradicted", quote: "Actual: $8M" }],
      language: "en",
    };
    await sendUnsent("conv-1", "mind-1", {
      id: "turn-fix",
      request: "A".repeat(25_000),
      fix,
      fixAsk: true,
    });
    expect(bridge.askCalls).toHaveLength(1);
    expect(bridge.askCalls[0]?.fix).toEqual(fix);
    expect(bridge.askCalls[0]?.fixAsk).toBe(true);
    expect(bridge.discarded).toEqual([["conv-1", "turn-fix"]]);

    // When refused (e.g. still too large for Antigravity), the Not-sent turn is NOT discarded.
    bridge.askCalls = [];
    bridge.discarded = [];
    bridge.askError = new InvalidInputError({
      key: "error.noteAsk.fixAllTooMuchForProgram",
      values: { agent: "Antigravity" },
    });
    await expect(
      sendUnsent("conv-1", "mind-1", {
        id: "turn-fix-refused",
        request: "A".repeat(25_000),
        fix,
        fixAsk: true,
      }),
    ).rejects.toThrow(InvalidInputError);
    expect(bridge.discarded).toEqual([]);

    // Composed card-followup keeps its composed payload even without allowQuoted.
    bridge.askError = null;
    const composed: NoteComposedRequest = {
      kind: "card-followup",
      change: "Long summary change",
      request: "Keep the second sentence",
      language: "en",
    };
    const rebuilt = askedFromTurn({
      request: "Full rendered card follow-up",
      quote: "Long summary change",
      composed,
    });
    expect(rebuilt?.composed).toEqual(composed);

    // Selection quote (not card-followup) still requires allowQuoted.
    expect(
      askedFromTurn({
        request: "Explain this",
        quote: "Selected words",
        composed: { kind: "selection", action: "explain", interfaceLanguage: "en" },
      }),
    ).toBeNull();

    // Link fallback on a large Fix all hands off through kind: "fix" capped at 30 sentences.
    bridge.askResult = { kind: "link" };
    bridge.linkAskCalls = [];
    bridge.discarded = [];
    const manySentences = Array.from({ length: 35 }, (_, index) => ({
      sentence: `Flagged sentence ${index + 1}.`,
      verdict: "contradicted" as const,
    }));
    await sendUnsent("conv-1", "mind-1", {
      id: "turn-fix-link",
      request: "B".repeat(25_000),
      fix: { sentences: manySentences, language: "en" },
      fixAsk: true,
    });
    expect(bridge.linkAskCalls).toHaveLength(1);
    const linkAsk = bridge.linkAskCalls[0]?.ask as
      | {
          kind: string;
          sentences?: unknown[];
        }
      | undefined;
    expect(linkAsk?.kind).toBe("fix");
    expect(linkAsk?.sentences).toHaveLength(30);
    expect(bridge.discarded).toEqual([["conv-1", "turn-fix-link"]]);
  });

  // protects=discardUnsentInNote passes the whole turn snapshot (request, quote, purpose, payload, mindTitle, problem, problem_detail fields) in one object to restoreDiscardedInNote on Undo (#822); fails_when=Undo loses any turn field on restore
  test("passes whole turn snapshot to restoreDiscardedInNote on Undo", async () => {
    const fix: NoteFixRequest = {
      sentences: [{ sentence: "Claim one.", verdict: "overstated" }],
      language: "en",
    };
    await discardUnsentInNote("conv-1", {
      id: "turn-undo-fix",
      request: "Rendered fix text",
      quote: "Selected words.",
      purpose: { kind: "check", again: true },
      fix,
      fixAsk: true,
      mindTitle: "Draft Memo",
      problem: "signed-out",
      agent: "Claude Code",
      client: "claude-code",
    });
    await useUndo.getState().undo();
    expect(bridge.restored).toEqual([
      [
        "conv-1",
        "turn-undo-fix",
        {
          request: "Rendered fix text",
          quote: "Selected words.",
          purpose: { kind: "check", again: true },
          payload: { fix, fixAsk: true },
          mindTitle: "Draft Memo",
          problem: "signed-out",
          agent: "Claude Code",
          client: "claude-code",
        },
      ],
    ]);
  });

  // protects=oversized held turn problems render the same plain EN and zh-CN line on the turn row when open and on the pill when folded without touching the input draft (#822); fails_when=the problem line is missing, duplicated when open, or overwrites the User's draft
  test("renders oversized unsent problem in EN/zh-CN on row when open and pill when folded without clobbering draft", () => {
    setNoteDraft("mind-1", "User is typing here");
    const turn = {
      id: "turn-oversized",
      mindId: "mind-1",
      mindTitle: "Audit Note",
      mindDeleted: false,
      request: "Huge Fix all",
      quote: "",
      reply: "",
      outcome: "unsent",
      problem: "fix-too-much-for-program",
      at: "2026-12-16T08:00:00.000Z",
      citations: [],
      checkDoc: null,
      questions: [],
      closed: [],
      mode: null,
      changedCount: 0,
      agent: "Antigravity",
    } as NoteTurn;

    expect(isUnsentRowProblem(turn.problem)).toBe(true);
    expect(isUnsentRowProblem("too-much-for-program")).toBe(true);
    expect(isUnsentRowProblem("signed-out")).toBe(false);

    // Folded: shown on the input pill; Open: shown on the turn row (excluded from pill).
    expect(storedPreflightTurnOf([turn], -1, false)?.id).toBe("turn-oversized");
    expect(storedPreflightTurnOf([turn], -1, true)).toBeUndefined();

    const ask = askFromStoredTurn(turn, "conv-1", "Antigravity", "p1");
    expect(failureProblemText(en, "en", ask)).toBe(
      "This is too much for Antigravity to take in one request. Fix some sentences first, then fix the rest.",
    );
    expect(failureProblemText(zh, "zh-CN", ask)).toBe(
      "内容太多，Antigravity 一次请求放不下。先修改一部分句子，再改其余的。",
    );
    const smallAsk = askFromStoredTurn(
      { ...turn, problem: "too-much-for-program" },
      "conv-1",
      "Antigravity",
      "p1",
    );
    expect(failureProblemText(en, "en", smallAsk)).toBe(
      "This is too much for Antigravity to take in one request. Make it smaller, then send it again.",
    );
    expect(failureProblemText(zh, "zh-CN", smallAsk)).toBe(
      "内容太多，Antigravity 一次请求放不下。精简后再发送一次。",
    );
    const unsharedTurn: NoteTurn = {
      ...turn,
      id: "turn-unshared",
      problem: "document-not-shared",
    };
    expect(isUnsentRowProblem(unsharedTurn.problem)).toBe(true);
    expect(storedPreflightTurnOf([unsharedTurn], -1, false)?.id).toBe("turn-unshared");
    expect(storedPreflightTurnOf([unsharedTurn], -1, true)).toBeUndefined();
    const unsharedAsk = askFromStoredTurn(unsharedTurn, "conv-1", "Antigravity", "p1");
    expect(failureProblemText(en, "en", unsharedAsk)).toBe(
      "That Document isn’t shared with Antigravity now, so nothing was sent.",
    );
    expect(failureProblemText(zh, "zh-CN", unsharedAsk)).toBe(
      "这个文档现在未共享给 Antigravity，没有发送任何内容。",
    );
    const unverifiableTurn: NoteTurn = {
      ...turn,
      id: "turn-unverifiable",
      problem: "quote-unverifiable",
    };
    expect(isUnsentRowProblem(unverifiableTurn.problem)).toBe(true);
    const unverifiableAsk = askFromStoredTurn(unverifiableTurn, "conv-1", "Antigravity", "p1");
    expect(failureProblemText(en, "en", unverifiableAsk)).toBe(
      "This request can’t be checked any more. Ask again from the sentence.",
    );
    expect(failureProblemText(zh, "zh-CN", unverifiableAsk)).toBe(
      "无法再核对这条请求，请从原句重新发起。",
    );
    expect(useNoteColumns.getState().draftByMind["mind-1"]).toBe("User is typing here");
  });

  // protects=askedFromTurn and sendUnsent forward reviseProposal, quoteCheck, and replacingTurnId, keep Not sent rows on document-not-shared without clobbering running turns, and never hand unchecked quotes to link fallback (#822); fails_when=reviseProposal/quoteCheck are dropped or link fallback leaks unchecked words
  test("forwards reviseProposal, quoteCheck, and replacingTurnId, and guards document-not-shared and link fallback", async () => {
    const reviseProposal = { request: "req-card-1", ids: ["prop-1"] };
    const cardComposed: NoteComposedRequest = {
      kind: "card-followup",
      change: "Added Q3 summary",
      request: "Keep it brief",
      language: "en",
    };
    const rebuiltCard = askedFromTurn({
      request: "Change this proposed edit (Added Q3 summary): Keep it brief",
      quote: "Added Q3 summary",
      composed: cardComposed,
      reviseProposal,
    });
    expect(rebuiltCard?.reviseProposal).toEqual(reviseProposal);
    expect(rebuiltCard?.composed).toEqual(cardComposed);

    // sendUnsent passes replacingTurnId and keeps the Not sent row on document-not-shared refusal.
    bridge.askCalls = [];
    bridge.discarded = [];
    bridge.askResult = {
      kind: "problem",
      pairing: { id: "p1", name: "Claude Code", client: "claude-code" },
      problem: "document-not-shared",
      conversationId: "conv-1",
      turnId: "turn-unshared-1",
    };
    await sendUnsent("conv-1", "mind-1", {
      id: "turn-unshared-1",
      request: "Update citation",
      composed: {
        kind: "update-citation",
        sentence: "Revenue rose 12%.",
        documentId: "doc-1",
        documentName: "Board pack.pdf",
        newQuote: "CONFIDENTIAL",
        language: "en",
      },
      fixAsk: true,
    });
    expect(bridge.askCalls[0]?.replacingTurnId).toBe("turn-unshared-1");
    expect(bridge.discarded).toEqual([]);

    // Link fallback never forwards a quoteCheck or an update-citation quote missing documentId.
    bridge.askResult = { kind: "link" };
    bridge.linkAskCalls = [];
    bridge.discarded = [];
    await sendUnsent("conv-1", "mind-1", {
      id: "turn-damaged-fix",
      request: "My Documents say: CONFIDENTIAL",
      quoteCheck: { kind: "unverifiable" },
    });
    expect(bridge.linkAskCalls).toEqual([]);
    expect(bridge.discarded).toEqual([]);
  });
});

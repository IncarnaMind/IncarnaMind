/**
 * Renderer wiring for #4454 follow-ups (#822):
 * - `askedFromTurn` and `sendUnsent` carry `fix`, `composed`, and `fixAsk` through to `askInNote`.
 * - `discardUnsentInNote` restores structured payload on Undo via `restoreDiscardedInNote`.
 * - Oversized held/carried turn problems format identically in EN and zh-CN and show on the turn
 *   row when open (or on the folded pill when closed), never overwriting the Note input box.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  AgentPairing,
  ClaudeCodeInstallState,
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

const listeners = new Map<string, Set<(payload: unknown) => void>>();
const emit = (event: string, payload: unknown) => {
  for (const fn of listeners.get(event) ?? []) fn(payload);
};

const bridge = {
  on: (event: string, listener: (payload: unknown) => void) => {
    const set = listeners.get(event) ?? new Set();
    set.add(listener);
    listeners.set(event, set);
    return () => set.delete(listener);
  },
  getClaudeCodeInstallState: async (): Promise<ClaudeCodeInstallState> => ({ kind: "idle" }),
  getClaudeCodeInstallAvailability: async () => ({
    supported: true,
    installed: true,
    updatable: true,
    cliAgentPresent: true,
    directory: "",
  }),
  openClaudeCodeSignIn: async () => ({ kind: "awaiting-sign-in" as const }),
  installClaudeCode: async () => ({
    kind: "installing" as const,
    stage: "downloading" as const,
    directory: "",
  }),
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
vi.stubGlobal("HTMLElement", view.HTMLElement);
vi.stubGlobal("Element", view.Element);
vi.stubGlobal("Node", view.Node);
vi.stubGlobal("Event", view.Event);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.stubGlobal("navigator", { userAgent: "node", onLine: true, languages: ["en"] });

const {
  askedFromTurn,
  askFromStoredTurn,
  discardUnsentInNote,
  sendUnsent,
  setNoteDraft,
  useNoteAsks,
  useNoteColumns,
} = await import("../../src/renderer/src/ownAiInNote");
const { isUnsentRowProblem, storedPreflightTurnOf } = await import(
  "../../src/renderer/src/ownAiTurnRestore"
);
const { failureProblemText } = await import(
  "../../src/renderer/src/components/noteAsk/noteAskProblemText"
);
const { FailureLine } = await import("../../src/renderer/src/components/noteAsk/NoteAskPill");
const { resolveNoteAskLine, restorePreflightDraft } = await import(
  "../../src/renderer/src/components/noteAsk/noteAskStop"
);
const { preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");
const { useAppStore } = await import("../../src/renderer/src/store");
const { useUndo } = await import("../../src/renderer/src/undo");

const en = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);
const zh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("zh-CN", key, params);

const roots: Root[] = [];
const containers: HTMLElement[] = [];

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    await act(async () => root?.unmount());
  }
  while (containers.length > 0) containers.pop()?.remove();
  vi.useRealTimers();
});

beforeEach(async () => {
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
  await act(async () => emit("claudeCodeInstall.changed", { kind: "idle" }));
  useAppStore.setState({ settings: { language: "en", user: {}, device: {} } } as never);
  useUndo.setState({ done: [], undone: [], line: null, running: null, making: 0, places: [] });
  useNoteAsks.setState({
    byConversation: {},
    pendingByPairing: {},
    lastByMind: {},
    endedByTurn: {},
    unseenTurns: [],
    restoredDraftByMind: {},
  });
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

  // protects=a folded Note reopened with an unsent preflight turn restores its words into an empty input once without clobbering existing drafts, offers only Sign in while signed out, offers Try again once signed in or updated, and sends the request once replacing the unsent row; fails_when=words vanish on reopen, Sign in and Try again show together, Try again is missing after sign-in/update, or a retry sends or leaves duplicates
  test("restores unsent preflight words on reopen and offers Try again once signed in or updated", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-12-26T10:00:00.000Z");
    await preloadAgentsToAsk("mind-1");

    const signedOutTurn = {
      id: "turn-reopen-1",
      mindId: "mind-1",
      mindTitle: "Draft",
      mindDeleted: false,
      request: "What are the repayment dates?",
      quote: "",
      reply: "",
      outcome: "unsent",
      problem: "signed-out",
      at: "2026-12-26T09:59:00.000Z",
      citations: [],
      checkDoc: null,
      questions: [],
      closed: [],
      mode: null,
      changedCount: 0,
      agent: "Claude Code",
      client: "claude-code",
      pairingId: "p1",
    } as NoteTurn;

    // Restores into empty input once, and does not re-fill if the User clears it.
    restorePreflightDraft("mind-1", signedOutTurn);
    expect(useNoteColumns.getState().draftByMind["mind-1"]).toBe("What are the repayment dates?");
    setNoteDraft("mind-1", "");
    restorePreflightDraft("mind-1", signedOutTurn);
    expect(useNoteColumns.getState().draftByMind["mind-1"]).toBeUndefined();

    // Never clobbers an existing draft or inline-row problem.
    setNoteDraft("mind-1", "What are the repayment dates?");
    restorePreflightDraft("mind-1", {
      ...signedOutTurn,
      id: "turn-row-problem",
      problem: "document-not-shared",
      request: "Other words",
    });
    expect(useNoteColumns.getState().draftByMind["mind-1"]).toBe("What are the repayment dates?");

    const ask = askFromStoredTurn(signedOutTurn, "conv-1", "Claude Code", "p1");
    expect(ask.unsent).toBe(true);
    const container = page.createElement("div", {}) as unknown as HTMLElement;
    page.body.append(container as unknown as Node);
    const root = createRoot(container);
    roots.push(root);
    containers.push(container);
    await act(async () =>
      root.render(
        createElement(FailureLine, {
          ask,
          mindId: "mind-1",
          className: "note-ask-problem-line",
          turn: signedOutTurn,
        }),
      ),
    );

    // While still signed out: Sign in only, never both Sign in and Try again.
    expect(container.querySelector('[data-testid="note-ask-sign-in"]')?.textContent).toBe(
      "Sign in",
    );
    expect(container.querySelector('[data-testid="note-ask-try-again"]')).toBeNull();

    // Once signed in (including outside sign-in noticed via checkClaudeCodeAuth): Try again only.
    vi.setSystemTime("2026-12-26T10:01:00.000Z");
    await act(async () => emit("claudeCodeInstall.changed", { kind: "signed-in" }));
    expect(container.textContent).toContain("Signed in to Claude Code.");
    expect(container.querySelector('[data-testid="note-ask-sign-in"]')).toBeNull();
    const tryAgain = container.querySelector('[data-testid="note-ask-try-again"]') as
      | (Element & { click(): void })
      | null;
    expect(tryAgain?.textContent).toBe("Try again");

    // Clicking Try again (even double-clicked) sends once, replaces and discards the unsent row,
    // and clears the matching restored draft.
    await act(async () => {
      tryAgain?.dispatchEvent(new view.Event("click", { bubbles: true }));
      tryAgain?.dispatchEvent(new view.Event("click", { bubbles: true }));
    });
    expect(bridge.askCalls).toHaveLength(1);
    expect(bridge.askCalls[0]?.words).toBe("What are the repayment dates?");
    expect(bridge.askCalls[0]?.replacingTurnId).toBe("turn-reopen-1");
    expect(bridge.discarded).toEqual([["conv-1", "turn-reopen-1"]]);
    expect(useNoteColumns.getState().draftByMind["mind-1"]).toBeUndefined();

    // Too-old Claude Code: Update only before updating, Try again once updated.
    const tooOldTurn = {
      ...signedOutTurn,
      id: "turn-reopen-2",
      problem: "too-old" as const,
      at: "2026-12-26T10:02:00.000Z",
    };
    const tooOldAsk = askFromStoredTurn(tooOldTurn, "conv-1", "Claude Code", "p1");
    await act(async () =>
      root.render(
        createElement(FailureLine, {
          ask: tooOldAsk,
          mindId: "mind-1",
          className: "note-ask-problem-line",
          turn: tooOldTurn,
        }),
      ),
    );
    expect(container.querySelector('[data-testid="note-ask-update"]')?.textContent).toBe(
      "Update from Anthropic",
    );
    expect(container.querySelector('[data-testid="note-ask-try-again"]')).toBeNull();

    vi.setSystemTime("2026-12-26T10:03:00.000Z");
    await act(async () => emit("claudeCodeInstall.changed", { kind: "signed-in" }));
    expect(container.textContent).toContain("Claude Code is updated.");
    expect(container.querySelector('[data-testid="note-ask-update"]')).toBeNull();
    expect(container.querySelector('[data-testid="note-ask-try-again"]')?.textContent).toBe(
      "Try again",
    );
  });

  // protects=live Try again on an unsent offline or no-answer turn with a selection keeps quote and selection and discards the unsent row, while a stored-only quoted turn offers no Try again; fails_when=Try again drops selection/quote or a stored-only quoted turn exposes Try again
  test.each(["offline", "no-answer"] as const)(
    "Try again on %s keeps live quote and selection and discards the unsent row, while stored-only quoted turn offers no Try again",
    async (problem) => {
      await preloadAgentsToAsk("mind-sel");
      const selection = [{ blockId: "p-1", before: "", after: "" }];
      const turnId = `turn-sel-${problem}`;
      const storedTurn = {
        id: turnId,
        mindId: "mind-sel",
        mindTitle: "Draft",
        mindDeleted: false,
        request: "Shorten this",
        quote: "Revenue was $10M.",
        reply: "",
        outcome: "unsent",
        problem,
        at: "2026-12-26T10:00:00.000Z",
        citations: [],
        checkDoc: null,
        questions: [],
        closed: [],
        mode: null,
        changedCount: 0,
        agent: "Claude Code",
        client: "claude-code",
        pairingId: "p1",
      } as NoteTurn;
      const liveAsk = {
        ...askFromStoredTurn(storedTurn, "conv-1", "Claude Code", "p1"),
        asked: { words: "Shorten this", quote: "Revenue was $10M.", selection },
      };

      // Even once cachedTurns holds the stored turn, resolveNoteAskLine keeps the live footAsk.
      const liveResolved = resolveNoteAskLine({
        cachedTurns: [storedTurn],
        footAsk: liveAsk,
        going: false,
        shownOpen: false,
        mindId: "mind-sel",
        conversationId: "conv-1",
        agent: "Claude Code",
        pairingId: "p1",
      });
      expect(liveResolved.lineAsk).toBe(liveAsk);

      const container = page.createElement("div", {}) as unknown as HTMLElement;
      page.body.append(container as unknown as Node);
      const root = createRoot(container);
      roots.push(root);
      containers.push(container);
      await act(async () =>
        root.render(
          createElement(FailureLine, {
            ask: liveAsk,
            mindId: "mind-sel",
            className: "note-ask-problem-line",
            turn: storedTurn,
          }),
        ),
      );

      const tryAgain = container.querySelector('[data-testid="note-ask-try-again"]') as
        | (Element & { click(): void })
        | null;
      expect(tryAgain?.textContent).toBe("Try again");
      await act(async () => {
        tryAgain?.dispatchEvent(new view.Event("click", { bubbles: true }));
      });
      expect(bridge.askCalls).toHaveLength(1);
      expect(bridge.askCalls[0]).toMatchObject({
        mindId: "mind-sel",
        words: "Shorten this",
        quote: "Revenue was $10M.",
        selection,
        replacingTurnId: turnId,
      });
      expect(bridge.discarded).toEqual([["conv-1", turnId]]);

      // From the stored record alone (after restart), a quoted turn offers no Try again.
      const storedResolved = resolveNoteAskLine({
        cachedTurns: [storedTurn],
        footAsk: undefined,
        going: false,
        shownOpen: false,
        mindId: "mind-sel",
        conversationId: "conv-1",
        agent: "Claude Code",
        pairingId: "p1",
      });
      const storedLineAsk = storedResolved.lineAsk;
      expect(storedLineAsk).toBeDefined();
      if (!storedLineAsk) return;
      await act(async () =>
        root.render(
          createElement(FailureLine, {
            ask: storedLineAsk,
            mindId: "mind-sel",
            className: "note-ask-problem-line",
            turn: storedTurn,
          }),
        ),
      );
      expect(container.querySelector('[data-testid="note-ask-try-again"]')).toBeNull();
    },
  );

  // protects=restorePreflightDraft only puts plain whole-Note user-typed words back into the box, never quoted, fix, composed, reviseProposal, quoteCheck, or purpose turns; fails_when=a non-plain turn leaks generated prompt text or quote-stripped words into the input box
  test.each([
    ["plain whole-Note turn", {}, true],
    ["quoted selection", { quote: "Selected paragraph." }, false],
    [
      "fix request",
      {
        fix: {
          sentences: [{ sentence: "Claim one.", verdict: "contradicted" as const }],
          language: "en" as const,
        },
      },
      false,
    ],
    [
      "composed card follow-up",
      {
        composed: {
          kind: "card-followup" as const,
          change: "Added Q3 summary",
          request: "Keep it brief",
          language: "en" as const,
        },
      },
      false,
    ],
    [
      "composed citation update",
      {
        composed: {
          kind: "update-citation" as const,
          sentence: "Revenue rose 12%.",
          documentId: "doc-1",
          documentName: "Board pack.pdf",
          language: "en" as const,
        },
      },
      false,
    ],
    ["fixAsk flag", { fixAsk: true as const }, false],
    ["reviseProposal", { reviseProposal: { request: "req-1", ids: ["prop-1"] } }, false],
    ["quoteCheck", { quoteCheck: { kind: "unverifiable" as const } }, false],
    ["purpose (meeting notes)", { purpose: { kind: "meeting-notes" as const } }, false],
  ] as const)("restorePreflightDraft handles %s", (label, extra, shouldRestore) => {
    const mindId = `mind-restore-${label}`;
    const turn = {
      id: `turn-restore-${label}`,
      mindId,
      mindTitle: "Draft",
      mindDeleted: false,
      request: "Typed or generated request text",
      quote: "",
      reply: "",
      outcome: "unsent",
      problem: "signed-out",
      at: "2026-12-26T10:00:00.000Z",
      citations: [],
      checkDoc: null,
      questions: [],
      closed: [],
      mode: null,
      changedCount: 0,
      agent: "Claude Code",
      client: "claude-code",
      pairingId: "p1",
      ...extra,
    } as NoteTurn;

    restorePreflightDraft(mindId, turn, "conv-1");
    if (shouldRestore) {
      expect(useNoteColumns.getState().draftByMind[mindId]).toBe("Typed or generated request text");
      expect(useNoteAsks.getState().restoredDraftByMind[mindId]).toEqual({
        turnId: turn.id,
        conversationId: "conv-1",
        words: "Typed or generated request text",
        unsent: true,
      });
    } else {
      expect(useNoteColumns.getState().draftByMind[mindId]).toBeUndefined();
      expect(useNoteAsks.getState().restoredDraftByMind[mindId]).toBeUndefined();
    }
  });
});

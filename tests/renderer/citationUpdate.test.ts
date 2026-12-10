import { beforeEach, describe, expect, test, vi } from "vitest";
import type { EndedNoteTurn } from "../../src/renderer/src/ownAiInNote";

const {
  requestEdit,
  noteBusy,
  pending,
  binding,
  noModelMock,
  noteAskShownNow,
  backgroundAgentNow,
  askInNote,
  askFirstAgent,
  setColumnOpen,
  tellUndo,
  reportError,
  openCited,
  noteAsksState,
  listeners,
} = vi.hoisted(() => {
  const listeners = new Set<(state: unknown) => void>();
  const noteAsksState: {
    byConversation: Record<
      string,
      {
        turnId: string;
        mindId?: string;
        state: string;
        changed: number;
        waiting: unknown;
        held?: string[];
        queued?: string[];
      }
    >;
    lastByMind: Record<string, { conversationId: string; turnId: string }>;
    endedByTurn: Record<string, EndedNoteTurn>;
  } = {
    byConversation: {},
    lastByMind: {},
    endedByTurn: {},
  };
  return {
    requestEdit: vi.fn(),
    noteBusy: vi.fn(),
    pending: {} as Record<string, unknown>,
    binding: { doc: { id: "the-doc" } as unknown },
    noModelMock: vi.fn(() => false),
    noteAskShownNow: vi.fn(() => true),
    backgroundAgentNow: vi.fn(() => ({ id: "p1", name: "Claude Code", folderIds: ["all"] })),
    askInNote: vi.fn(),
    askFirstAgent: vi.fn(),
    setColumnOpen: vi.fn(),
    tellUndo: vi.fn(),
    reportError: vi.fn(),
    openCited: vi.fn(),
    noteAsksState,
    listeners,
  };
});

vi.mock("../../src/renderer/src/core", () => ({
  core: {},
}));
vi.mock("../../src/renderer/src/editWithAi", () => ({
  requestEdit,
  noteBusy,
  useEdits: { getState: () => ({ pending }) },
}));
vi.mock("@tiptap/y-tiptap", () => ({
  ySyncPluginKey: { getState: () => ({ binding }) },
}));
vi.mock("../../src/renderer/src/askYourAi", () => ({
  noModel: noModelMock,
  askFirstAgent,
}));
vi.mock("../../src/renderer/src/citationFormatting", () => ({
  mindTextLanguageOf: () => "en",
}));
vi.mock("../../src/renderer/src/handedFiles", () => ({
  checksHandedFile: () => false,
}));
vi.mock("../../src/renderer/src/layoutSlice", () => ({
  groupsMerged: () => false,
}));
vi.mock("../../src/renderer/src/undo", () => ({
  useUndo: { getState: () => ({ tell: tellUndo }) },
}));
vi.mock("../../src/renderer/src/openCited", () => ({
  openCited,
}));
vi.mock("../../src/renderer/src/ownAiInNote", () => ({
  askInNote,
  backgroundAgentNow,
  isGoing: (ask?: { state?: string }) => ask?.state === "working",
  noteAskShownNow,
  setColumnOpen,
  useNoteAsks: {
    getState: () => noteAsksState,
    subscribe: (fn: (state: unknown) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  },
}));
vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: {
    getState: () => ({
      library: { groups: [], links: [] },
      documents: [{ id: "doc-1", name: "Amendment" }],
      minds: [{ id: "mind", folderId: null }],
      reportError,
    }),
  },
}));
vi.mock("../../src/renderer/src/walls", () => ({
  rendererAgentReach: () => undefined,
  rendererWallGate: () => ({ seesAllDocuments: true }),
}));

const { citationQuoteGone, citationUpdateKey, followNewVersion } = await import(
  "../../src/renderer/src/citationUpdate"
);
const { finishCitationUpdate, startCitationUpdate } = await import(
  "../../src/renderer/src/citationUpdateState"
);
const { goneCitationPositions, showLook } = await import(
  "../../src/renderer/src/editor/citationLooks"
);
const { deriveCardFollowUpState } = await import(
  "../../src/renderer/src/editor/changeCardFollowUp"
);
const { patchDiscardedTurn } = await import("../../src/renderer/src/ownAiTurnApply");

const textBetweenMock = vi.fn(() => "The closing period is sixty (60) days from signing.");
const editor = {
  isDestroyed: false,
  view: { focus: vi.fn() },
  state: {
    doc: {
      textBetween: textBetweenMock,
    },
  },
} as never;
const RANGE = { from: 3, to: 40 };
const switchCitation = vi.fn();
const dismissCard = vi.fn();
const openNewVersion = vi.fn();
const OWN_AI = {
  documentId: "doc-1",
  documentName: "Amendment",
  newQuote: "The closing period is forty-five (45) days from signing.",
};

const emitTurnEnd = (turnId: string, ended: EndedNoteTurn) => {
  noteAsksState.endedByTurn[turnId] = ended;
  for (const listener of listeners) listener(noteAsksState);
};

const update = (
  over: {
    wordsChanged?: boolean;
    range?: typeof RANGE | null;
    ownAi?:
      | typeof OWN_AI
      | {
          documentId: string;
          documentName: string;
          newQuote: string | null;
          updatingKey?: string | null;
        };
  } = {},
) =>
  followNewVersion({
    editor,
    mindId: "mind",
    range: RANGE,
    wordsChanged: true,
    switchCitation,
    dismissCard,
    openNewVersion,
    ...over,
  });

beforeEach(() => {
  requestEdit.mockReset();
  noteBusy.mockReset();
  switchCitation.mockReset();
  dismissCard.mockReset();
  openNewVersion.mockReset();
  noModelMock.mockReset().mockReturnValue(false);
  noteAskShownNow.mockReset().mockReturnValue(true);
  askInNote.mockReset();
  askFirstAgent.mockReset();
  setColumnOpen.mockReset();
  tellUndo.mockReset();
  reportError.mockReset();
  for (const key of Object.keys(pending)) delete pending[key];
  for (const key of Object.keys(noteAsksState.endedByTurn)) delete noteAsksState.endedByTurn[key];
  for (const key of Object.keys(noteAsksState.byConversation))
    delete noteAsksState.byConversation[key];
  for (const key of Object.keys(noteAsksState.lastByMind)) delete noteAsksState.lastByMind[key];
  listeners.clear();
  binding.doc = { id: "the-doc" };
});

describe("Update the sentence… follows the Citation's new version (model in the app)", () => {
  test("switches the Citation and asks Edit with AI for the sentence's range, with no instruction of its own", () => {
    expect(update({ ownAi: OWN_AI })).toBe(true);
    expect(switchCitation).toHaveBeenCalledOnce();
    expect(requestEdit).toHaveBeenCalledWith(
      editor,
      "mind",
      binding.doc,
      "follow-citation",
      undefined,
      RANGE,
    );
    expect(noteBusy).not.toHaveBeenCalled();
    expect(askInNote).not.toHaveBeenCalled();
  });

  test("while another edit runs and the words changed, says the Note is busy and leaves the Citation as it was", () => {
    pending.mind = { requestId: "running" };
    expect(update({ ownAi: OWN_AI })).toBe(false);
    expect(noteBusy).toHaveBeenCalledWith("mind");
    expect(switchCitation).not.toHaveBeenCalled();
    expect(requestEdit).not.toHaveBeenCalled();
  });

  test("a quote that only moved switches the Citation with no model, even while an edit runs", () => {
    pending.mind = { requestId: "running" };
    expect(update({ wordsChanged: false, ownAi: OWN_AI })).toBe(true);
    expect(switchCitation).toHaveBeenCalledOnce();
    expect(requestEdit).not.toHaveBeenCalled();
    expect(noteBusy).not.toHaveBeenCalled();
  });

  test("a Citation with no sentence around it switches and asks nothing", () => {
    expect(update({ range: null, ownAi: OWN_AI })).toBe(true);
    expect(switchCitation).toHaveBeenCalledOnce();
    expect(requestEdit).not.toHaveBeenCalled();
  });

  test("asks nothing of a Note whose text isn't open to edit", () => {
    binding.doc = undefined;
    expect(update({ ownAi: OWN_AI })).toBe(true);
    expect(requestEdit).not.toHaveBeenCalled();
  });
});

describe("Update the sentence… on the User's own AI with no model in the app (#4285)", () => {
  beforeEach(() => {
    noModelMock.mockReturnValue(true);
  });

  test("asks the User's own AI in the Note conversation without switching the Citation up front", async () => {
    askInNote.mockImplementation(async (_mindId, _asked, opts) => {
      opts?.onTurn?.({ conversationId: "conv-1", turnId: "turn-1", status: "working" });
      return "started";
    });
    expect(update({ ownAi: OWN_AI })).toBe(true);
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    expect(switchCitation).not.toHaveBeenCalled();
    expect(requestEdit).not.toHaveBeenCalled();
    expect(dismissCard).toHaveBeenCalledOnce();
    expect(openNewVersion).toHaveBeenCalledOnce();
    expect(textBetweenMock).toHaveBeenCalledWith(RANGE.from, RANGE.to, " ", "");
    const [, asked, opts] = askInNote.mock.calls[0] ?? [];
    expect(asked.fixAsk).toBe(true);
    expect(asked.purpose).toEqual({ kind: "update-citation" });
    expect(asked.words).toContain("Amendment");
    expect(asked.words).toContain("sixty (60)");
    expect(asked.words).toContain("forty-five (45)");
    expect(asked.words).not.toContain("or remove");
    expect(opts).toEqual(expect.objectContaining({ pairingId: "p1" }));

    emitTurnEnd("turn-1", { state: "landed", changed: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tellUndo).not.toHaveBeenCalled();
  });

  test("binds askInNote to the selected pairing whose Folder reach visibleNewQuote checked", async () => {
    backgroundAgentNow.mockReturnValueOnce({
      id: "selected-pairing-2",
      name: "Codex",
      folderIds: ["folder-a"],
    });
    askInNote.mockResolvedValue("started");
    update({ ownAi: OWN_AI });
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    const [, , opts] = askInNote.mock.calls[0] ?? [];
    expect(opts).toEqual(expect.objectContaining({ pairingId: "selected-pairing-2" }));
  });

  test.each([
    ["changed nothing", { state: "landed", changed: 0 } as EndedNoteTurn],
    ["failed", { state: "failed", changed: 0 } as EndedNoteTurn],
    ["stopped", { state: "stopped", changed: 0 } as EndedNoteTurn],
  ])("says the sentence was not updated when the turn %s", async (_label, outcome) => {
    askInNote.mockImplementation(async (_mindId, _asked, opts) => {
      opts?.onTurn?.({ conversationId: "conv-1", turnId: "turn-2", status: "working" });
      return "started";
    });
    update({ ownAi: OWN_AI });
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    emitTurnEnd("turn-2", outcome);
    await vi.waitFor(() => expect(tellUndo).toHaveBeenCalledOnce());
    const told = tellUndo.mock.calls[0]?.[0];
    expect(told.says((key: string) => key)).toBe("citation.notUpdated");
    expect(switchCitation).not.toHaveBeenCalled();
  });

  test.each(["problem", "kept-unsent"] as const)(
    "says the sentence was not updated when askInNote returns %s immediately",
    async (status) => {
      askInNote.mockResolvedValue(status);
      update({ ownAi: OWN_AI });
      await vi.waitFor(() => expect(tellUndo).toHaveBeenCalledOnce());
      const told = tellUndo.mock.calls[0]?.[0];
      expect(told.says((key: string) => key)).toBe("citation.notUpdated");
      expect(switchCitation).not.toHaveBeenCalled();
      expect(openNewVersion).not.toHaveBeenCalled();
    },
  );

  test("with no AI connected, reports connect-AI and neither switches the Citation nor opens the viewer", async () => {
    noteAskShownNow.mockReturnValue(false);
    askFirstAgent.mockResolvedValue("none");
    update({ ownAi: OWN_AI });
    await vi.waitFor(() => expect(askFirstAgent).toHaveBeenCalledOnce());
    expect(askFirstAgent).toHaveBeenCalledWith(
      "mind",
      expect.objectContaining({ kind: "question" }),
      { documentId: "doc-1", reportNone: true },
    );
    expect(switchCitation).not.toHaveBeenCalled();
    expect(openNewVersion).not.toHaveBeenCalled();
  });

  test("when newQuote is hidden behind a Folder wall, asks to update without saying or remove", async () => {
    askInNote.mockImplementation(async (_mindId, _asked, opts) => {
      opts?.onTurn?.({ conversationId: "conv-1", turnId: "turn-3", status: "working" });
      return "started";
    });
    update({
      ownAi: { documentId: "doc-1", documentName: "Amendment", newQuote: null },
    });
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    const [, asked] = askInNote.mock.calls[0] ?? [];
    expect(asked.words).toContain("Amendment");
    expect(asked.words).toContain("update only this sentence");
    expect(asked.words).toContain("never delete this sentence");
    expect(asked.words).not.toContain("or remove");
    expect(asked.words).not.toContain("The new version says:");
  });

  test("ignores a second Update press while a request for that Citation is running, and re-enables after it finishes", async () => {
    askInNote.mockImplementation(async (_mindId, _asked, opts) => {
      opts?.onTurn?.({ conversationId: "conv-1", turnId: "turn-busy", status: "working" });
      return "started";
    });
    const key = citationUpdateKey("mind", { id: "cit-busy", documentId: "doc-1" });
    update({ ownAi: { ...OWN_AI, updatingKey: key } });
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    // Second press for the same Citation while running is ignored
    expect(startCitationUpdate(key)).toBe(false);
    update({ ownAi: { ...OWN_AI, updatingKey: key } });
    expect(askInNote).toHaveBeenCalledOnce();
    // Turn fails -> Citation update key is cleared so retry is allowed
    emitTurnEnd("turn-busy", { state: "failed", changed: 0 });
    await vi.waitFor(() => expect(tellUndo).toHaveBeenCalledOnce());
    expect(startCitationUpdate(key)).toBe(true);
    finishCitationUpdate(key);
  });

  test("discarding a queued Update settles the wait and re-enables Update for that Citation", async () => {
    const key = citationUpdateKey("mind", { id: "cit-queued", documentId: "doc-1" });
    noteAsksState.byConversation["conv-1"] = {
      turnId: "turn-running",
      mindId: "mind",
      state: "working",
      changed: 0,
      waiting: [],
      held: ["turn-queued"],
      queued: [],
    };
    askInNote.mockImplementation(async (_mindId, _asked, opts) => {
      opts?.onTurn?.({ conversationId: "conv-1", turnId: "turn-queued", status: "queued" });
      return "sent";
    });
    update({ ownAi: { ...OWN_AI, updatingKey: key } });
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    // While queued, a duplicate press is ignored.
    expect(startCitationUpdate(key)).toBe(false);

    // Simulating cross-window discard (removed from held while the earlier turn is still working):
    noteAsksState.byConversation["conv-1"] = {
      ...noteAsksState.byConversation["conv-1"],
      held: [],
    };
    for (const listener of listeners) listener(noteAsksState);
    await vi.waitFor(() => expect(tellUndo).toHaveBeenCalledOnce());
    // Key is released so pressing Update again succeeds.
    expect(startCitationUpdate(key)).toBe(true);
    finishCitationUpdate(key);
  });

  test("does not report notUpdated when a stopped turn already committed a valid rewrite (ADR-0034)", async () => {
    askInNote.mockImplementation(async (_mindId, _asked, opts) => {
      opts?.onTurn?.({
        conversationId: "conv-1",
        turnId: "turn-stop-after-write",
        status: "working",
      });
      return "started";
    });
    update({ ownAi: OWN_AI });
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    emitTurnEnd("turn-stop-after-write", { state: "stopped", changed: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tellUndo).not.toHaveBeenCalled();
  });

  test("a quote that only moved still switches directly with no AI", () => {
    expect(update({ wordsChanged: false, ownAi: OWN_AI })).toBe(true);
    expect(switchCitation).toHaveBeenCalledOnce();
    expect(askInNote).not.toHaveBeenCalled();
  });
});

describe("citationQuoteGone & live goneCitationPositions (#4285 B2, #4292)", () => {
  test("stays needs-a-look while a whole-version look is pending or fails, and clears once moved", () => {
    const pdfCited = {
      pageFrom: 2,
      pageTo: 2,
      location: { kind: "page" as const, from: 2, to: 2 },
    };
    const notAtPlace = {
      check: "not-found" as const,
      checkReason: "quote-not-on-pages" as const,
      contentHash: "v2",
      pageFrom: 2,
      pageTo: 2,
      location: null,
      passageId: null,
      changed: null,
    };

    // Pending look (said === null) or failed look (said === "failed") on a quote not at its place
    // with no changed-words match: stays gone / needs-a-look (never drops to not-checked).
    expect(citationQuoteGone(pdfCited, notAtPlace, null, "v2")).toBe(true);
    expect(citationQuoteGone(pdfCited, notAtPlace, "failed", "v2")).toBe(true);

    // Changed-words recheck (changed !== null) is NOT gone while look is pending or closed.
    expect(
      citationQuoteGone(
        pdfCited,
        {
          ...notAtPlace,
          changed: {
            parts: [{ kind: "same", text: "days" }],
            now: {
              check: "found",
              checkReason: null,
              passageId: "p2",
              contentHash: "v2",
              pageFrom: 2,
              pageTo: 2,
              location: null,
              quote: "forty-five days",
            },
          },
        },
        null,
        "v2",
      ),
    ).toBe(false);

    // PDF: page added before it (moved to p. 3, checkReason: quoted-words-not-on-pages)
    expect(
      citationQuoteGone(
        pdfCited,
        notAtPlace,
        {
          check: "not-found",
          checkReason: "quoted-words-not-on-pages",
          contentHash: "v2",
          pageFrom: 3,
          pageTo: 3,
          location: { kind: "page", from: 3, to: 3 },
          passageId: "p3",
        },
        "v2",
      ),
    ).toBe(false);

    // PDF: split across a page break (found elsewhere on pp. 3-4)
    expect(
      citationQuoteGone(
        pdfCited,
        notAtPlace,
        {
          check: "not-found",
          checkReason: null,
          contentHash: "v2",
          pageFrom: 2,
          pageTo: 2,
          location: null,
          passageId: null,
          elsewhere: {
            location: { kind: "page", from: 3, to: 4 },
          },
        },
        "v2",
      ),
    ).toBe(false);

    // Word: clause moved under another heading
    expect(
      citationQuoteGone(
        {
          pageFrom: 1,
          pageTo: 1,
          location: { kind: "section", heading: "Section 2", paragraphs: { from: 4, to: 4 } },
        },
        notAtPlace,
        {
          check: "not-found",
          checkReason: null,
          contentHash: "v2",
          pageFrom: 1,
          pageTo: 1,
          location: null,
          passageId: null,
          elsewhere: {
            location: { kind: "section", heading: "Section 5", paragraphs: { from: 9, to: 9 } },
          },
        },
        "v2",
      ),
    ).toBe(false);

    // Truly gone (elsewhere === null, no changed wording) -> gone!
    expect(
      citationQuoteGone(
        pdfCited,
        notAtPlace,
        {
          check: "not-found",
          checkReason: null,
          contentHash: "v2",
          pageFrom: 2,
          pageTo: 2,
          location: null,
          passageId: null,
          elsewhere: null,
        },
        "v2",
      ),
    ).toBe(true);
  });

  test("goneCitationPositions reads live getPos across typing and deleting above the Citation", () => {
    const fakeView = {} as never;
    let livePos = 42;
    const stop = showLook(fakeView, {
      key: "view:gone-1",
      check: "found",
      recheck: true,
      getPos: () => livePos,
      gone: true,
      badge: "Needs re-check",
      quote: "Removed clause.",
      pageFrom: 1,
      pageTo: 1,
      changed: null,
      here: () => ({}),
      fix: null,
    });
    try {
      expect([...goneCitationPositions(fakeView)]).toEqual([42]);
      // Typing characters above shifts the Citation's live position forward
      livePos = 47;
      expect([...goneCitationPositions(fakeView)]).toEqual([47]);
      // Deleting characters above shifts it back
      livePos = 40;
      expect([...goneCitationPositions(fakeView)]).toEqual([40]);
    } finally {
      stop();
    }
    expect([...goneCitationPositions(fakeView)]).toEqual([]);
  });
});

describe("patchDiscardedTurn & promote-instant discard race (#4285 B2)", () => {
  test("removes a held turn and records stopped, and clears the record on restore", () => {
    const initial = {
      byConversation: {
        "conv-1": { turnId: "turn-a", state: "working" as const, held: ["turn-b"], queued: [] },
      },
      endedByTurn: {} as Record<string, EndedNoteTurn>,
    };
    const afterDiscard = patchDiscardedTurn(initial, "conv-1", "turn-b");
    expect(afterDiscard.endedByTurn["turn-b"]).toEqual({ state: "stopped", changed: 0 });
    expect(afterDiscard.byConversation?.["conv-1"]?.held).toEqual([]);

    const merged = {
      byConversation: afterDiscard.byConversation ?? initial.byConversation,
      endedByTurn: afterDiscard.endedByTurn,
    };
    const afterRestore = patchDiscardedTurn(merged, "conv-1", "turn-b", true);
    expect(afterRestore.endedByTurn["turn-b"]).toBeUndefined();
  });

  test("does not record endedByTurn or re-enable Change Card Accept when Discard lands at the promote instant", () => {
    // Core just promoted the Change Card follow-up turn from held to running ("working"), so
    // core.discardInNote is a no-op; a late Discard press must leave state untouched and keep
    // Change Card Accept/Reject disabled (phase === "working", clear === false).
    const ask = {
      conversationId: "conv-1",
      mindId: "mind",
      turnId: "turn-followup",
      pairingId: "p1",
      agent: "Claude Code",
      state: "working" as const,
      doing: null,
      startedAt: "2026-12-10T00:00:00.000Z",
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
      asked: { words: "Make shorter", quote: "", selection: null },
    };
    const state = {
      byConversation: { "conv-1": ask },
      endedByTurn: {} as Record<string, EndedNoteTurn>,
    };
    const patched = patchDiscardedTurn(state, "conv-1", "turn-followup");
    expect(patched).toBe(state);
    expect(patched.endedByTurn["turn-followup"]).toBeUndefined();

    const followUp = deriveCardFollowUpState(
      {
        mindId: "mind",
        cardId: "card-1",
        ids: ["prop-1"],
        request: "req-1",
        words: "Make shorter",
        conversationId: "conv-1",
        turnId: "turn-followup",
        agent: "Claude Code",
        phase: "waiting",
        problem: null,
      },
      (patched.byConversation ?? state.byConversation)["conv-1"],
      patched.endedByTurn["turn-followup"],
      undefined,
    );
    expect(followUp).toEqual({
      view: { phase: "working", agent: "Claude Code", problem: null },
      clear: false,
    });
  });
});

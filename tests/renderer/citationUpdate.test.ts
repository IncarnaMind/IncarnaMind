import { getSchema, type JSONContent } from "@tiptap/core";
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createNoteQuoteGate } from "../../src/core/agents/noteQuoteGate";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import {
  CITATION_NODE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../../src/core/api";
import { sentenceForUpdate } from "../../src/renderer/src/editor/citationSentence";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import type { EndedNoteTurn } from "../../src/renderer/src/ownAiInNote";
import { FORMULA_VERSION } from "../../src/shared/formula";

const schema = getSchema(noteExtensions());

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
  turnAppliedMock,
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
    turnAppliedMock: vi.fn(() => Promise.resolve()),
    tellUndo: vi.fn(),
    reportError: vi.fn(),
    openCited: vi.fn(),
    noteAsksState,
    listeners,
  };
});

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: vi.fn() },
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
  turnApplied: turnAppliedMock,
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

const {
  canUpdateCitedSentence,
  citationQuoteGone,
  citationUpdateKey,
  followNewVersion,
  openUpdatedCitationTarget,
} = await import("../../src/renderer/src/citationUpdate");
const { finishCitationUpdate, ownAiUpdateOf, startCitationUpdate, TURN_APPLY_WAIT_MS } =
  await import("../../src/renderer/src/citationUpdateState");
const { goneCitationPositions, showLook } = await import(
  "../../src/renderer/src/editor/citationLooks"
);
const { deriveCardFollowUpState } = await import(
  "../../src/renderer/src/editor/changeCardFollowUp"
);
const { patchDiscardedTurn } = await import("../../src/renderer/src/ownAiTurnApply");

const sampleWords = "The closing period is sixty (60) days from signing.";
const sampleDoc = schema.nodeFromJSON({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: sampleWords }] }],
});
const editor = {
  isDestroyed: false,
  view: { focus: vi.fn() },
  state: {
    doc: sampleDoc,
  },
} as never;
const RANGE = { from: 1, to: sampleWords.length + 1 };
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
  turnAppliedMock.mockReset().mockImplementation(() => Promise.resolve());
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

  test("never bare-switches a changed-words Citation with no sentence around it, while moved-only quotes still switch (#4292 B2)", () => {
    expect(update({ range: null, wordsChanged: true, ownAi: OWN_AI })).toBe(false);
    expect(switchCitation).not.toHaveBeenCalled();
    expect(requestEdit).not.toHaveBeenCalled();
    expect(askInNote).not.toHaveBeenCalled();

    noModelMock.mockReturnValue(true);
    expect(update({ range: null, wordsChanged: true, ownAi: OWN_AI })).toBe(false);
    expect(switchCitation).not.toHaveBeenCalled();
    expect(askInNote).not.toHaveBeenCalled();

    expect(update({ range: null, wordsChanged: false, ownAi: OWN_AI })).toBe(true);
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
    const [, asked, opts] = askInNote.mock.calls[0] ?? [];
    expect(asked.fixAsk).toBe(true);
    expect(asked.purpose).toEqual({ kind: "update-citation" });
    expect(asked.composed).toEqual(
      expect.objectContaining({ kind: "update-citation", documentId: "doc-1" }),
    );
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

  // protects=askOwnAiToUpdate waits for turnApplied(turnId) before calling finishCitationUpdate so the outgoing CitationView does not re-render while its Proposal is still being accepted (#1741); fails_when=finishCitationUpdate runs before turnApplied settles
  test("keeps Update active until turnApplied settles after a landed turn (#1741)", async () => {
    let settleApply: () => void = () => undefined;
    const applyPending = new Promise<void>((resolve) => {
      settleApply = resolve;
    });
    turnAppliedMock.mockReturnValueOnce(applyPending);
    askInNote.mockImplementation(async (_mindId, _asked, opts) => {
      opts?.onTurn?.({ conversationId: "conv-1", turnId: "turn-apply", status: "working" });
      return "started";
    });
    const key = citationUpdateKey("mind", { id: "cit-apply", documentId: "doc-1" });
    update({ ownAi: { ...OWN_AI, updatingKey: key } });
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    expect(startCitationUpdate(key)).toBe(false);

    emitTurnEnd("turn-apply", { state: "landed", changed: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(turnAppliedMock).toHaveBeenCalledWith("turn-apply");
    expect(startCitationUpdate(key)).toBe(false);

    settleApply();
    await vi.waitFor(() => expect(startCitationUpdate(key)).toBe(true));
    finishCitationUpdate(key);
  });

  // protects=askOwnAiToUpdate bounds the wait on turnApplied at TURN_APPLY_WAIT_MS (10 s) so an apply that never settles finishes Update and allows a second Update (#1741); fails_when=a never-settling turnApplied keeps activeUpdates locked until reload
  test("finishes Update after TURN_APPLY_WAIT_MS when turnApplied never settles and accepts a second Update (#1741)", async () => {
    turnAppliedMock.mockReturnValueOnce(new Promise<void>(() => undefined));
    let call = 0;
    askInNote.mockImplementation(async (_mindId, _asked, opts) => {
      call += 1;
      opts?.onTurn?.({ conversationId: "conv-1", turnId: `turn-hung-${call}`, status: "working" });
      return "started";
    });
    const key = citationUpdateKey("mind", { id: "cit-hung", documentId: "doc-1" });
    update({ ownAi: { ...OWN_AI, updatingKey: key } });
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    expect(startCitationUpdate(key)).toBe(false);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      emitTurnEnd("turn-hung-1", { state: "landed", changed: 1 });
      await vi.advanceTimersByTimeAsync(TURN_APPLY_WAIT_MS - 1);
      expect(turnAppliedMock).toHaveBeenCalledWith("turn-hung-1");
      expect(startCitationUpdate(key)).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
    } finally {
      vi.useRealTimers();
    }

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(update({ ownAi: { ...OWN_AI, updatingKey: key } })).toBe(true);
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledTimes(2));
    emitTurnEnd("turn-hung-2", { state: "landed", changed: 1 });
    await vi.waitFor(() => expect(startCitationUpdate(key)).toBe(true));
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

describe("ownAiUpdateOf context clipping and canUpdateCitedSentence (#4292)", () => {
  const findCitePos = (pmDoc: ReturnType<typeof schema.nodeFromJSON>, citeId: string): number => {
    let found: number | undefined;
    pmDoc.descendants((node, pos) => {
      if (node.type.name === CITATION_NODE && node.attrs.id === citeId) {
        found = pos;
        return false;
      }
      return true;
    });
    if (found === undefined) throw new Error(`Citation ${citeId} not found.`);
    return found;
  };

  const makeCite = (id: string): JSONContent => ({
    type: "citation",
    attrs: {
      id,
      documentId: "doc-1",
      documentName: "Terms.md",
      contentHash: "v1",
      quote: "The fee is 5 per cent.",
      check: "found",
    },
  });

  const hasLoneSurrogate = (text: string): boolean => {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(i + 1);
        if (next < 0xdc00 || next > 0xdfff) return true;
        i += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true;
      }
    }
    return false;
  };

  test("clips before and after independently past 20,000 chars to 2,000-unit whole-character anchors and leaves shorter Blocks unclipped", () => {
    const longBefore = `${"Before clause stays. ".repeat(1_050)}Tail anchor. `;
    const longAfter = ` Head anchor.${" After clause stays.".repeat(1_050)}`;
    expect(longBefore.length).toBeGreaterThan(20_000);
    expect(longAfter.length).toBeGreaterThan(20_000);

    const runCase = (before: string, after: string) => {
      const pmDoc = schema.nodeFromJSON({
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "p-clip" },
            content: [
              ...(before ? [{ type: "text", text: before }] : []),
              { type: "text", text: "The fee is 5 per cent" },
              makeCite("c-clip"),
              { type: "text", text: `.${after}` },
            ],
          },
        ],
      });
      return ownAiUpdateOf({
        editor: { state: { doc: pmDoc } } as never,
        mindId: "mind-1",
        pos: findCitePos(pmDoc, "c-clip"),
        attributes: { id: "c-clip", documentId: "doc-1", contentHash: "v1" } as never,
        documentId: "doc-1",
        documentName: "Terms.md",
        newQuote: "The fee is 7 per cent.",
        lookedAt: "v2",
      }).target;
    };

    // Unclipped short Block
    const shortTarget = runCase("Intro. ", " Outro.");
    expect(shortTarget).toMatchObject({
      before: "Intro. ",
      sentence: "The fee is 5 per cent.",
      after: " Outro.",
    });
    expect(shortTarget?.beforeClipped).toBeUndefined();
    expect(shortTarget?.afterClipped).toBeUndefined();

    // Only before > 20,000 -> clips before to 2,000 tail and sets beforeClipped only
    const beforeTarget = runCase(longBefore, " Short after.");
    expect(beforeTarget?.beforeClipped).toBe(true);
    expect(beforeTarget?.afterClipped).toBeUndefined();
    expect(beforeTarget?.before).toBe(longBefore.slice(-2_000));
    expect(beforeTarget?.after).toBe(" Short after.");

    // Only after > 20,000 -> clips after to 2,000 head and sets afterClipped only
    const afterTarget = runCase("Short before. ", longAfter);
    expect(afterTarget?.beforeClipped).toBeUndefined();
    expect(afterTarget?.afterClipped).toBe(true);
    expect(afterTarget?.before).toBe("Short before. ");
    expect(afterTarget?.after).toBe(longAfter.slice(0, 2_000));

    // Surrogate pairs right at the 2,000-unit cut never leave unpaired UTF-16 surrogates
    const emojiBefore = `${"🚀".repeat(10_500)}x. `;
    const emojiAfter = ` X${"📄".repeat(10_500)}`;
    const emojiTarget = runCase(emojiBefore, emojiAfter);
    expect(emojiTarget?.beforeClipped).toBe(true);
    expect(emojiTarget?.afterClipped).toBe(true);
    expect(hasLoneSurrogate(emojiTarget?.before ?? "")).toBe(false);
    expect(hasLoneSurrogate(emojiTarget?.after ?? "")).toBe(false);
    expect(emojiBefore.endsWith(emojiTarget?.before ?? "")).toBe(true);
    expect(emojiAfter.startsWith(emojiTarget?.after ?? "")).toBe(true);
  });

  test("canUpdateCitedSentence refuses changed-words Update on a textless Block and allows hard-break line Citations (#4292 B2)", () => {
    const textlessDoc = schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p-only" }, content: [makeCite("c-only")] }],
    });
    const onlyPos = findCitePos(textlessDoc, "c-only");
    const textlessEditor = { state: { doc: textlessDoc } } as never;
    expect(canUpdateCitedSentence(textlessEditor, "mind-1", onlyPos, true)).toBe(false);
    expect(canUpdateCitedSentence(textlessEditor, "mind-1", onlyPos, false)).toBe(true);

    const hbDoc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p-hb" },
          content: [
            { type: "text", text: "The fee is 5 per cent." },
            { type: "hardBreak" },
            makeCite("c-hb"),
          ],
        },
      ],
    });
    const hbPos = findCitePos(hbDoc, "c-hb");
    const hbEditor = { state: { doc: hbDoc } } as never;
    expect(canUpdateCitedSentence(hbEditor, "mind-1", hbPos, true)).toBe(true);
    expect(canUpdateCitedSentence(hbEditor, null, hbPos, true)).toBe(false);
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

describe("the new version opened beside the Note on Update the sentence… (#4392)", () => {
  const opened = (marked: boolean) => {
    openCited.mockReset();
    openUpdatedCitationTarget({
      attributes: {
        documentId: "doc-1",
        documentName: "Amendment",
        contentHash: "v1",
        quote: "The closing period is sixty (60) days from signing.",
        check: "found",
      } as never,
      newVersion: {
        contentHash: "v2",
        quote: "The closing period is forty-five (45) days from signing.",
        check: "found",
        location: { kind: "section", heading: "Notice" },
      } as never,
      documentId: "doc-1",
      lookedAt: "v2",
      origin: { kind: "mind", mindId: "mind" } as never,
      number: 1,
      from: undefined,
      speakers: null,
      t: ((key: string) => key) as never,
      marked,
    });
    return openCited.mock.calls[0]?.[1] as { number?: number; label?: string | null };
  };

  // protects=a rewrite asked of the User's AI opens the new words with no Citation mark, as it may end with no Citation there (the conversation-files path always does); a Citation switched to the new version keeps its numbered mark; fails_when=the viewer shows a found Citation 1 beside words no Citation of the Note quotes
  test("marks the new words with the Citation only once the Citation is on them", () => {
    expect(opened(false)).toMatchObject({ label: null });
    expect(opened(false)).not.toHaveProperty("number");
    expect(opened(true)).toMatchObject({ number: 1 });
    expect(opened(true).label).not.toBeNull();
  });
});

const requestCite = (documentId = "open"): JSONContent => ({
  type: "citation",
  attrs: {
    id: "request-cite",
    documentId,
    documentName: documentId === "open" ? "Open" : "Private",
    contentHash: "h",
    passageId: "p",
    quote: "Evidence",
    pageFrom: 1,
    pageTo: 1,
    check: "found",
  },
});
const requestText = (text: string): JSONContent => ({ type: "text", text });
const requestFigure = (documentId = "open"): JSONContent => ({
  type: "calculatedFigure",
  attrs: {
    id: "figure",
    figure: {
      label: "Rent",
      formula: "",
      inputs: [],
      value: "42",
      unit: { kind: "plain" },
      approximate: false,
      shown: "42",
      show: { language: "en", as: null, decimals: null, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
      workbook: {
        cell: { sheet: "S", ref: "A1", label: "Rent", formula: "", value: "42", input: null },
        steps: [],
        formulaCells: 0,
        moreInputs: 0,
        saved: "42",
        savedShown: "42",
        text: {
          value: "42",
          citation: {
            documentId,
            documentName: documentId === "open" ? "Open" : "Private",
            contentHash: "h",
            passageId: "p",
            quote: "Evidence",
            check: "found",
            checkReason: null,
            location: { kind: "page", from: 1, to: 1 },
            pageFrom: 1,
            pageTo: 1,
          },
        },
        changes: [],
        kept: [],
        engine: 1,
      },
    },
  },
});
const requestParagraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: "line" },
  content,
});

async function updateWordsThroughGate(
  content: JSONContent[],
  action: "update" | "search" = "update",
) {
  const footnote = content[0]?.content?.find((node) => node.type === "footnote");
  const pm = schema.nodeFromJSON({
    type: "doc",
    content: footnote ? [requestParagraph(...(footnote.content ?? []))] : content,
  });
  let pos: number | undefined;
  pm.descendants((node, at) => {
    if (node.type.name === "citation" && pos === undefined) pos = at;
  });
  if (pos === undefined) throw new Error("Citation missing");
  const range = sentenceForUpdate(pm, pos);
  if (!range) throw new Error("Sentence missing");
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  blocks.insert(
    0,
    content.map((each) => createElement(each as NodeJSON)),
  );
  noModelMock.mockReturnValue(true);
  askInNote.mockResolvedValue("started");
  const renderedEditor = {
    state: { doc: pm },
    view: { focus: vi.fn() },
    isDestroyed: false,
  } as never;
  let composed: { sentence: string };
  if (action === "search") {
    const { claimPlaces } = await import("../../src/renderer/src/editor/claimChecks");
    const { sentenceOf } = await import("../../src/renderer/src/unsupportedFixes");
    const { searchWebWithOwnAi } = await import("../../src/renderer/src/askAboutNote");
    const place = pm.resolve(range.from);
    const sentence = claimPlaces(place.parent, place.before()).sentences.find(
      (each) => each.from < range.to && each.to > range.from,
    );
    if (!sentence) throw new Error("Check sentence missing");
    const words = sentenceOf(renderedEditor, { sentence } as never);
    askFirstAgent.mockResolvedValue("asked");
    await searchWebWithOwnAi("mind", words);
    composed = askFirstAgent.mock.calls[0]?.[1].composed;
  } else {
    expect(
      followNewVersion({
        editor: renderedEditor,
        mindId: "mind",
        range,
        wordsChanged: true,
        switchCitation,
        ownAi: OWN_AI,
      }),
    ).toBe(true);
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    composed = askInNote.mock.calls[0]?.[1].composed;
  }
  const gate = createNoteQuoteGate({
    liveDocuments: () => [
      { id: "open", name: "Open", contentHash: "h" },
      { id: "private", name: "Private", contentHash: "h" },
    ],
    readableDocumentIds: () => ["open"],
    mayRecheckIn: (_, id) => id === "open",
    walledFolderName: () => "Vault",
    hasWallOutside: () => true,
    peekMind: (_, read) => read(blocks),
  });
  const result = gate.sentenceGateFor("pair", "mind", [
    { sentence: composed.sentence, verdict: "not-found" },
  ])[0];
  y.destroy();
  return { sent: composed.sentence as string, gated: result?.sentence };
}

describe("Citation request words follow the sentence and its Folder", () => {
  const cite = requestCite();
  const removed = {
    type: "text",
    text: "old ",
    marks: [
      {
        type: PROPOSAL_DELETE_MARK,
        attrs: { id: `${WORD_CHANGE_ID}word:delete#0`, request: "r", target: "" },
      },
    ],
  };
  const cases: [string, JSONContent[], string][] = [
    [
      "space before stop",
      [requestParagraph(requestText("Rent is 42 "), cite, requestText("."))],
      "Rent is 42.",
    ],
    [
      "no space before stop",
      [requestParagraph(requestText("Rent is 42"), cite, requestText("."))],
      "Rent is 42.",
    ],
    [
      "space before comma",
      [requestParagraph(requestText("Rent is 42 "), cite, requestText(", due in May."))],
      "Rent is 42, due in May.",
    ],
    [
      "after stop",
      [requestParagraph(requestText("Rent is 42."), cite, requestText(" Next sentence."))],
      "Rent is 42.",
    ],
    [
      "figure",
      [
        requestParagraph(
          requestText("Rent is "),
          requestFigure(),
          requestText(" a year "),
          cite,
          requestText("."),
        ),
      ],
      "Rent is 42 a year.",
    ],
    [
      "document chip",
      [
        requestParagraph(
          requestText("See "),
          { type: "documentChip", attrs: { documentId: "open", name: "Open" } },
          requestText(" for rent "),
          cite,
          requestText("."),
        ),
      ],
      "See Open for rent.",
    ],
    [
      "heading",
      [
        {
          type: "heading",
          attrs: { id: "head", level: 2 },
          content: [requestText("Rent is 42 pounds "), cite],
        },
      ],
      "Rent is 42 pounds",
    ],
    [
      "line break",
      [
        requestParagraph(
          requestText("Rent is a"),
          { type: "hardBreak" },
          requestText("yearly 42 pounds "),
          cite,
          requestText("."),
        ),
      ],
      "Rent is a yearly 42 pounds.",
    ],
    ["no stop", [requestParagraph(requestText("Rent is 42 pounds "), cite)], "Rent is 42 pounds"],
    [
      "Chinese",
      [requestParagraph(requestText("租金为42万元"), cite, requestText("。"))],
      "租金为42万元。",
    ],
    [
      "removed words",
      [
        requestParagraph(
          requestText("Rent is "),
          removed,
          requestText("42 "),
          cite,
          requestText("."),
        ),
      ],
      "Rent is 42.",
    ],
    [
      "waiting change",
      [
        requestParagraph(
          requestText("Rent is "),
          {
            type: "text",
            text: "42 ",
            marks: [
              { type: PROPOSAL_INSERT_MARK, attrs: { id: "pending", request: "r", target: "" } },
            ],
          },
          cite,
          requestText("."),
        ),
      ],
      "Rent is 42.",
    ],
    [
      "list item",
      [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [requestParagraph(requestText("Rent is 42 "), cite, requestText("."))],
            },
          ],
        },
      ],
      "Rent is 42.",
    ],
    [
      "quote",
      [
        {
          type: "blockquote",
          content: [requestParagraph(requestText("Rent is 42 "), cite, requestText("."))],
        },
      ],
      "Rent is 42.",
    ],
    [
      "table cell",
      [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [requestParagraph(requestText("Rent is 42 "), cite, requestText("."))],
                },
              ],
            },
          ],
        },
      ],
      "Rent is 42.",
    ],
    [
      "table caption",
      [
        requestParagraph(requestText("Rent is 42 "), cite, requestText("."), {
          type: "analysisTable",
          attrs: { id: "table-caption" },
        }),
      ],
      "Rent is 42.",
    ],
    [
      "footnote",
      [
        requestParagraph(requestText("Footnote"), {
          type: "footnote",
          content: [requestText("Rent is 42 "), cite, requestText(".")],
        }),
      ],
      "Rent is 42.",
    ],
  ];
  test.each(cases)("%s", async (_name, content, expected) => {
    const { sent, gated } = await updateWordsThroughGate(content);
    expect(sent).toBe(expected);
    expect(gated).toBe(expected);
  });
  test.each(cases.filter(([name]) => name === "heading" || name === "figure"))(
    "Search the web: %s",
    async (_name, content) => {
      const { sent, gated } = await updateWordsThroughGate(content, "search");
      expect(gated).toBe(sent);
      expect(gated).not.toContain("Kept inside");
    },
  );
  test.each(["figure", "citation"] as const)("withholds a %s in the sentence", async (kind) => {
    const { sent, gated } = await updateWordsThroughGate([
      requestParagraph(
        requestText("Rent is "),
        ...(kind === "figure"
          ? [requestFigure("private"), requestText(" "), cite]
          : [requestText("42 "), requestCite("private")]),
        requestText("."),
      ),
    ]);
    expect(sent).toBe("Rent is 42.");
    expect(gated).toContain("Kept inside");
    if (kind === "figure") expect(gated).not.toContain("42");
  });
  test("withholds a Document chip in the sentence", async () => {
    const { sent, gated } = await updateWordsThroughGate([
      requestParagraph(
        requestText("See "),
        { type: "documentChip", attrs: { documentId: "private", name: "Private" } },
        requestText(" for rent "),
        cite,
        requestText("."),
      ),
    ]);
    expect(sent).toBe("See Private for rent.");
    expect(gated).toContain("Kept inside");
    expect(gated).not.toContain("Private");
  });
  test.each(
    cases.flatMap(([name, content]) =>
      (["figure", "citation"] as const).map((kind) => [name, content, kind] as const),
    ),
  )("%s with a withheld %s", async (_name, original, kind) => {
    const content = structuredClone(original);
    const insert = (node: JSONContent): boolean => {
      const children = node.content ?? [];
      const at = children.findIndex((child) => child.type === "citation");
      if (at < 0) return children.some(insert);
      const extra = kind === "figure" ? requestFigure("private") : requestCite("private");
      const before = children[at - 1];
      const stop = before?.type === "text" ? before.text?.match(/[.!?。！？]$/u)?.[0] : undefined;
      if (before && stop && before.text) {
        before.text = before.text.slice(0, -stop.length);
        children.splice(at, 0, extra, requestText(stop));
      } else children.splice(at, 0, extra);
      return true;
    };
    expect(content.some(insert)).toBe(true);
    const { gated } = await updateWordsThroughGate(content);
    expect(gated).toContain("Kept inside");
  });
});

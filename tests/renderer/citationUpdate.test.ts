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
      { turnId: string; state: string; changed: number; waiting: unknown }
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

const { followNewVersion } = await import("../../src/renderer/src/citationUpdate");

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
      | { documentId: string; documentName: string; newQuote: string | null; quoteGone?: boolean };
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

  test("when the cited clause was removed in the new version (quoteGone), never asks the AI and says the quote is gone", async () => {
    update({
      ownAi: { documentId: "doc-1", documentName: "Amendment", newQuote: null, quoteGone: true },
    });
    await vi.waitFor(() => expect(tellUndo).toHaveBeenCalledOnce());
    const told = tellUndo.mock.calls[0]?.[0];
    expect(told.says((key: string) => key)).toBe("citation.changed.gone");
    expect(askInNote).not.toHaveBeenCalled();
    expect(askFirstAgent).not.toHaveBeenCalled();
    expect(switchCitation).not.toHaveBeenCalled();
    expect(openNewVersion).not.toHaveBeenCalled();
  });

  test("when newQuote is hidden behind a Folder wall (quoteGone false), asks to update without saying or remove", async () => {
    askInNote.mockImplementation(async (_mindId, _asked, opts) => {
      opts?.onTurn?.({ conversationId: "conv-1", turnId: "turn-3", status: "working" });
      return "started";
    });
    update({
      ownAi: { documentId: "doc-1", documentName: "Amendment", newQuote: null, quoteGone: false },
    });
    await vi.waitFor(() => expect(askInNote).toHaveBeenCalledOnce());
    const [, asked] = askInNote.mock.calls[0] ?? [];
    expect(asked.words).toContain("Amendment");
    expect(asked.words).toContain("update only this sentence");
    expect(asked.words).toContain("never delete this sentence");
    expect(asked.words).not.toContain("or remove");
    expect(asked.words).not.toContain("The new version says:");
  });

  test("a quote that only moved still switches directly with no AI", () => {
    expect(update({ wordsChanged: false, ownAi: OWN_AI })).toBe(true);
    expect(switchCitation).toHaveBeenCalledOnce();
    expect(askInNote).not.toHaveBeenCalled();
  });
});

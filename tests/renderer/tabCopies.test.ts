import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createOwnChanges } from "../../src/core/agents/ownChanges";
import {
  type AgentChangeStep,
  type AgentNoteChange,
  CITATION_NODE,
  DEFAULT_ASSISTANT,
  type EditWithAiResult,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type WindowLayout,
} from "../../src/core/api";
import { setProposal } from "../../src/core/proposals/write";
import { appliedChangeRecordOf } from "../../src/shared/appliedChangeRecord";
import { fingerprintOfMind } from "../../src/shared/mindState";
import { recordProposalRequest, resolveProposals } from "../../src/shared/proposals";
import { stubEditorDom } from "../helpers/editorDom";

/*
 * Each tab's copy of its Note and the Undo history its editors share (#3115): editors bound to the
 * copies a tab keeps, kept in step through a stand-in for the core that keeps the Note's document
 * and sends every change to every copy, as the core does.
 */

const MIND = "note";

type MindUpdate = { mindId: string; update: Uint8Array; cause?: unknown };

const bridge = vi.hoisted(() => ({
  listeners: new Set<(payload: MindUpdate) => void>(),
  noteChangedListeners: new Set<(payload: AgentNoteChange) => void>(),
  openMind: async (_mindId: string): Promise<unknown> => null,
  applyMindUpdate: async (_mindId: string, _update: Uint8Array): Promise<void> => undefined,
  claimAgentChange: async (_step: string): Promise<boolean> => true,
  undoAgentChange: async (_step: string): Promise<AgentChangeStep> => "unavailable",
  redoAgentChange: async (_step: string): Promise<AgentChangeStep> => "unavailable",
  opened: 0,
  closed: 0,
  /** What else was asked of the core, in order. */
  calls: [] as string[],
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: (name: string, listener: (payload: never) => void) => {
      if (name === "mind.update") {
        bridge.listeners.add(listener as (payload: MindUpdate) => void);
        return () => bridge.listeners.delete(listener as (payload: MindUpdate) => void);
      }
      if (name === "agents.noteChanged") {
        bridge.noteChangedListeners.add(listener as (payload: AgentNoteChange) => void);
        return () =>
          bridge.noteChangedListeners.delete(listener as (payload: AgentNoteChange) => void);
      }
      return () => undefined;
    },
    openMind: (mindId: string) => {
      bridge.opened++;
      return bridge.openMind(mindId);
    },
    applyMindUpdate: (mindId: string, update: Uint8Array) => bridge.applyMindUpdate(mindId, update),
    closeMind: async () => {
      bridge.closed++;
    },
    claimAgentChange: (step: string) => bridge.claimAgentChange(step),
    undoAgentChange: (step: string) => bridge.undoAgentChange(step),
    redoAgentChange: (step: string) => bridge.redoAgentChange(step),
    settleUnfinished: async (mindId: string) => {
      bridge.calls.push(`settleUnfinished:${mindId}`);
    },
    undoAskedChanges: async (undoId: string) => {
      bridge.calls.push(`undoAskedChanges:${undoId}`);
      return null;
    },
    redoAskedChanges: async () => null,
    releaseAskedChanges: async (undoId: string) => {
      bridge.calls.push(`releaseAskedChanges:${undoId}`);
    },
    recordAiUse: async () => undefined,
    saveCheckpoint: async (mindId: string, reason: string) => {
      bridge.calls.push(`saveCheckpoint:${mindId}:${reason}`);
    },
  },
}));

const { flushMindUpdates, openMindCopy } = await import("../../src/renderer/src/mindCopies");
const { holdTabCopy, tabCopyNow } = await import("../../src/renderer/src/tabCopies");
const { drawHistory, keptHistory } = await import("../../src/renderer/src/editor/keptHistories");
const { followSteps, offerEditorUndo } = await import("../../src/renderer/src/editor/editorUndo");
const { cursorAtLeaving, cursorToKeep, shownSelection } = await import(
  "../../src/renderer/src/editor/shownSelection"
);
const { useUndo, nextToUndo } = await import("../../src/renderer/src/undo");
const { redoInNote, undoInNote } = await import("../../src/renderer/src/editor/noteUndoKeys");
const { useAppStore } = await import("../../src/renderer/src/store");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { ProposalReview, proposalsIn } = await import(
  "../../src/renderer/src/editor/proposalReview"
);
const { AppliedEditLine, appliedLineIn } = await import(
  "../../src/renderer/src/editor/appliedEditLine"
);
const { applyArrived, applyArrivedInHistory, finishApplying, heldReasonOf, startApplying } =
  await import("../../src/renderer/src/appliedEdits");
const { resolveProposalsIn } = await import("../../src/renderer/src/editWithAi");
const { bindCapturedAgentStep } = await import("../../src/renderer/src/editor/agentOwnUndo");
await import("../../src/renderer/src/agentNotes");
const { agentOwnChangeRequestId } = await import("../../src/shared/agentOwnChanges");

let server: Y.Doc;
const cleanups: (() => void)[] = [];

/** The core sends an update to every copy, with `cause` for an edit asked for. */
function send(update: Uint8Array, cause?: unknown): void {
  for (const listener of [...bridge.listeners]) {
    listener({ mindId: MIND, update, ...(cause !== undefined && { cause }) });
  }
}

beforeEach(() => {
  stubEditorDom();
  server = new Y.Doc();
  server.getXmlFragment(MIND_CONTENT_FIELD).push([paragraph("Mine:"), paragraph("Theirs:")]);
  bridge.opened = 0;
  bridge.closed = 0;
  bridge.calls = [];
  bridge.openMind = async () => ({ state: Y.encodeStateAsUpdate(server), access: "edit" });
  bridge.applyMindUpdate = async (_mindId, update) => {
    Y.applyUpdate(server, update);
    send(update);
  };
  const claimedSteps = new Set<string>();
  bridge.claimAgentChange = async (step) => {
    if (claimedSteps.has(step)) return false;
    claimedSteps.add(step);
    return true;
  };
  bridge.undoAgentChange = async () => "unavailable";
  bridge.redoAgentChange = async () => "unavailable";
  useUndo.setState({ done: [], undone: [], aside: [], line: null });
  showTabs(["tab-1", "tab-2"]);
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  showTabs([]);
  bridge.listeners.clear();
  vi.unstubAllGlobals();
});

function paragraph(text: string): Y.XmlElement {
  const node = new Y.XmlElement("paragraph");
  node.insert(0, [new Y.XmlText(text)]);
  return node;
}

/** The window's tabs, each showing the Note, in one group. */
function showTabs(tabIds: readonly string[]): void {
  useAppStore.setState({
    layout: {
      groups: [
        {
          id: "group",
          tabs: tabIds.map((id) => ({
            id,
            item: { kind: "mind", mindId: MIND },
            preview: false,
            pinned: false,
            place: null,
            opened: 0,
          })),
          activeTabId: tabIds[0] ?? null,
          width: 1,
        },
      ],
      focusedGroupId: "group",
      reopenable: 0,
      conversationId: null,
      assistant: DEFAULT_ASSISTANT,
    } satisfies WindowLayout,
  });
}

/** The tab's copy of the Note and the history it keeps. */
function tabCopy(tabId: string): Promise<{ doc: Y.Doc; history: Y.UndoManager }> {
  return new Promise((resolve, reject) => {
    const stop = holdTabCopy(
      tabId,
      MIND,
      ({ copy, history }) =>
        copy.doc && history ? resolve({ doc: copy.doc, history }) : reject(new Error("No copy.")),
      reject,
    );
    cleanups.push(stop);
  });
}

/** An editor of the Note; `review` draws Proposals and the line under an edit, as the window does. */
function editorOn(doc: Y.Doc, history: Y.UndoManager | null, review = false): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({
        document: doc,
        field: MIND_CONTENT_FIELD,
        ...(history && { yUndoOptions: { undoManager: history } }),
      }),
      ...(review
        ? [
            ProposalReview,
            AppliedEditLine.configure({ translate: (key: string) => key, undoKeys: () => "" }),
          ]
        : []),
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  return editor;
}

/**
 * The Note shown in a tab: an editor drawn there, and what ends it as a tab switch does: `hide` at
 * once, `away` as the window does, the editor ending after the tab has heard it no longer shows.
 */
async function showInTab(tabId: string, review = false) {
  const { doc, history } = await tabCopy(tabId);
  const editor = editorOn(doc, history, review);
  const undraw = drawHistory(history, editor);
  let shown = true;
  const hide = () => {
    if (!shown) return;
    shown = false;
    undraw();
    editor.destroy();
  };
  const away = async () => {
    if (!shown) return;
    shown = false;
    undraw();
    await ticked();
    editor.destroy();
  };
  cleanups.push(hide);
  return { editor, doc, history, hide, away };
}

/** A window of its own showing the Note: a copy that is no tab's here. */
async function anotherWindow(): Promise<Editor> {
  const doc = await new Promise<Y.Doc>((resolve, reject) => {
    cleanups.push(openMindCopy(MIND, (copy) => (copy.doc ? resolve(copy.doc) : reject()), reject));
  });
  const editor = editorOn(doc, null);
  cleanups.push(() => editor.destroy());
  return editor;
}

/** Lets the window's own changes run, as after a tab switch's frame. */
const ticked = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Types at the end of the line that starts with `line`. */
function typeIn(editor: Editor, line: string, typed: string): void {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isTextblock && node.textContent.startsWith(line))
      at = pos + node.nodeSize - 1;
  });
  if (at < 0) throw new Error(`No line "${line}".`);
  editor.view.dispatch(editor.state.tr.insertText(typed, at));
}

const linesOf = (editor: Editor): string[] => {
  const lines: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isTextblock) lines.push(node.textContent);
  });
  return lines;
};

async function settled(editor: Editor, lines: readonly string[]): Promise<void> {
  await flushMindUpdates(MIND);
  await vi.waitFor(() => expect(linesOf(editor)).toEqual(lines));
}

/** The core writes into the Note, as one update it sends every copy. */
function fromCore(change: (note: Y.XmlFragment) => void, cause?: unknown): void {
  let update: Uint8Array | null = null;
  const take = (each: Uint8Array) => {
    update = each;
  };
  server.on("update", take);
  server.transact(() => change(server.getXmlFragment(MIND_CONTENT_FIELD)));
  server.off("update", take);
  if (!update) throw new Error("The core changed nothing.");
  send(update, cause);
}

const firstText = (note: Y.XmlFragment, index: number): Y.XmlText => {
  const element = note.get(index);
  const text = element instanceof Y.XmlElement ? element.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("No text there.");
  return text;
};

describe("a tab's copy of its Note", () => {
  // protects=a tab switch ends only the editor: the editor drawn when the Note shows again binds the same copy and history, so its ⌘Z takes back what was typed before, ⇧⌘Z puts it back, through several switches, and the Note isn't asked of the core again (#3115); fails_when=the next editor starts with an empty history, or the copy is opened again; no_claim=the window's drawing, which the smoke spec shows.
  test("the editor drawn when the Note shows again takes back what was typed before, through several switches", async () => {
    const first = await showInTab("tab-1");
    typeIn(first.editor, "Mine:", " one");
    first.history.stopCapturing();
    first.hide();
    const second = await showInTab("tab-1");
    expect(second.history).toBe(first.history);
    typeIn(second.editor, "Mine:", " two");
    second.history.stopCapturing();
    second.hide();
    const third = await showInTab("tab-1");
    await settled(third.editor, ["Mine: one two", "Theirs:"]);
    expect(bridge.opened).toBe(1);
    expect(bridge.closed).toBe(0);

    expect(third.editor.commands.undo()).toBe(true);
    await settled(third.editor, ["Mine: one", "Theirs:"]);
    expect(third.editor.commands.undo()).toBe(true);
    await settled(third.editor, ["Mine:", "Theirs:"]);
    third.hide();
    const fourth = await showInTab("tab-1");
    expect(fourth.editor.commands.redo()).toBe(true);
    await settled(fourth.editor, ["Mine: one", "Theirs:"]);
    expect(linesOf(fourth.editor)).toEqual(["Mine: one", "Theirs:"]);
  });

  // protects=the history ends where a User would expect: the tab closing takes its copy and history with it, and a Note opened later in a tab starts with none (#3115); fails_when=a closed tab's history comes back, or its copy stays open; no_claim=Reopen closed tab, which opens a tab anew.
  test("a tab closed takes its copy and history with it; the Note opened later starts with none", async () => {
    const shown = await showInTab("tab-1");
    typeIn(shown.editor, "Mine:", " typed");
    await flushMindUpdates(MIND);
    shown.hide();
    showTabs(["tab-2"]);
    expect(keptHistory(shown.history)).toBeUndefined();
    expect(tabCopyNow("tab-1", MIND)).toBeNull();
    expect(bridge.closed).toBe(1);

    showTabs(["tab-1", "tab-2"]);
    const later = await showInTab("tab-1");
    expect(later.history).not.toBe(shown.history);
    await settled(later.editor, ["Mine: typed", "Theirs:"]);
    expect(later.editor.commands.undo()).toBe(false);
    expect(bridge.opened).toBe(2);
  });

  // protects=two tabs showing one Note each keep their own history: ⌘Z in one takes back only what was typed in it (#3115); fails_when=one tab's ⌘Z takes back the other's typing; no_claim=two windows, which the next test holds.
  test("two tabs of one Note keep a history each", async () => {
    const one = await showInTab("tab-1");
    const two = await showInTab("tab-2");
    typeIn(one.editor, "Mine:", " in one");
    await settled(two.editor, ["Mine: in one", "Theirs:"]);
    typeIn(two.editor, "Theirs:", " in two");
    await settled(one.editor, ["Mine: in one", "Theirs: in two"]);
    expect(one.history).not.toBe(two.history);

    expect(one.editor.commands.undo()).toBe(true);
    await settled(two.editor, ["Mine:", "Theirs: in two"]);
    expect(one.editor.commands.undo()).toBe(false);
    expect(two.editor.commands.undo()).toBe(true);
    await settled(one.editor, ["Mine:", "Theirs:"]);
  });

  // protects=an editor drawn for the tab before the last one ended, as a tab moved to another group or merged groups splitting again, records what is typed in it, and the history's listeners don't pile up over many switches: each ended editor takes off its own (#3115); fails_when=typing after a move isn't taken back, ⌘Z takes back the wrong step, or every switch leaves a listener holding an editor; no_claim=y-tiptap's own code, which tests/scripts/yTiptapPatch.test.ts reads.
  test("an editor drawn before the last one ended records its typing, and switches leave no listeners behind", async () => {
    const before = await showInTab("tab-1");
    typeIn(before.editor, "Mine:", " before");
    before.history.stopCapturing();
    const moved = await showInTab("tab-1");
    before.hide();
    typeIn(moved.editor, "Mine:", " after");
    moved.history.stopCapturing();
    expect(moved.editor.commands.undo()).toBe(true);
    await settled(moved.editor, ["Mine: before", "Theirs:"]);
    moved.hide();

    const observers = (moved.history as unknown as { _observers: Map<string, Set<unknown>> })
      ._observers;
    const counts = () =>
      ["stack-item-added", "stack-item-popped"].map((name) => observers.get(name)?.size ?? 0);
    const before10 = counts();
    for (let round = 0; round < 10; round++) (await showInTab("tab-1")).hide();
    expect(counts()).toEqual(before10);
    const last = await showInTab("tab-1");
    expect(last.editor.commands.undo()).toBe(true);
    await settled(last.editor, ["Mine:", "Theirs:"]);
  });

  // protects=a Note changed by someone else while its tab is hidden: another tab's or window's typing, the core's own write, an edit asked elsewhere and a check's mark are no steps of the hidden tab's history; back in the tab, ⌘Z takes back only what was typed there, never another's words, and nothing typed is lost (#3115); fails_when=⌘Z after coming back takes back or deletes what someone else wrote, or loses the tab's own typing; no_claim=the meeting fill's own rules, which tests/renderer/meetingFillUndo.test.ts holds.
  test("changes made elsewhere while the tab is hidden are no steps of its history", async () => {
    const shown = await showInTab("tab-1");
    typeIn(shown.editor, "Mine:", " mine");
    shown.history.stopCapturing();
    await flushMindUpdates(MIND);
    shown.hide();
    await ticked();

    const window = await anotherWindow();
    await settled(window, ["Mine: mine", "Theirs:"]);
    typeIn(window, "Mine:", " window");
    const other = await showInTab("tab-2");
    typeIn(other.editor, "Theirs:", " tab");
    await flushMindUpdates(MIND);
    fromCore((note) => note.push([paragraph("Core wrote this")]));
    fromCore((note) => note.push([paragraph("Asked elsewhere")]), {
      requestId: "elsewhere",
      request: "elsewhere",
    });
    fromCore((note) => firstText(note, 1).format(0, 3, { bold: {} }));
    const steps = shown.history.undoStack.length;

    const back = await showInTab("tab-1");
    const everyone = ["Mine: mine window", "Theirs: tab", "Core wrote this", "Asked elsewhere"];
    await settled(back.editor, everyone);
    expect(back.history.undoStack.length).toBe(steps);
    expect(back.editor.commands.undo()).toBe(true);
    await settled(back.editor, [
      "Mine: window",
      "Theirs: tab",
      "Core wrote this",
      "Asked elsewhere",
    ]);
    expect(back.editor.commands.undo()).toBe(false);
    await settled(window, ["Mine: window", "Theirs: tab", "Core wrote this", "Asked elsewhere"]);
    expect(back.editor.commands.redo()).toBe(true);
    await settled(window, everyone);
  });

  // protects=a change offered on the app's Undo from a tab's editor keeps its place through a tab switch: while no editor of the tab shows, ⌘Z passes over it and its line goes; the tab's next editor reaches it again, and ⌘Z there takes it back in the Note; the tab closing takes it off the stack (#3115); fails_when=⌘Z takes it back out of sight, its line stays, it isn't reached again, or a closed tab leaves it on the stack; no_claim=the edit's own line in the page, which the smoke spec shows.
  test("an editor's change on the app's Undo keeps its place through a switch, and goes with its tab", async () => {
    const shown = await showInTab("tab-1");
    typeIn(shown.editor, "Mine:", " changed");
    const offer = offerEditorUndo(shown.editor, (t) => t("aiText.markedAsMine"));
    const change = offer.change;
    expect(useUndo.getState().line?.change).toBe(change);
    shown.hide();
    await ticked();
    expect(useUndo.getState().done).toEqual([change]);
    expect(useUndo.getState().aside).toEqual([change]);
    expect(useUndo.getState().line).toBeNull();
    expect(nextToUndo(useUndo.getState())).toBeUndefined();

    const back = await showInTab("tab-1");
    await ticked();
    expect(useUndo.getState().aside).toEqual([]);
    expect(nextToUndo(useUndo.getState())).toBe(change);
    await useUndo.getState().undo();
    await settled(back.editor, ["Mine:", "Theirs:"]);
    expect(useUndo.getState().undone).toEqual([change]);
    await useUndo.getState().redo();
    await settled(back.editor, ["Mine: changed", "Theirs:"]);

    showTabs(["tab-2"]);
    expect(useUndo.getState().done).toEqual([]);
    expect(useUndo.getState().undone).toEqual([]);
  });

  // protects=a step the User makes in the Note ends the app's Redo, as any new change does, so ⇧⌘Z in the Note's text pressed once too many never does again an app change taken back before the typing; the Note's own Undo and Redo leave the app's Redo as it was (#3115); fails_when=typing in a Note leaves the app's Redo list as it was, or the Note's own ⌘Z or ⇧⌘Z empties it; no_claim=the keys in a real window, which the smoke spec presses.
  test("typing in the Note ends the app's Redo: ⇧⌘Z there never does again an app change taken back before", async () => {
    const shown = await showInTab("tab-1");
    typeIn(shown.editor, "Mine:", " one");
    shown.history.stopCapturing();
    let moved = 0;
    const move = {
      said: () => "Moved 3 Documents",
      undo: async () => {
        moved -= 1;
      },
      redo: async () => {
        moved += 1;
      },
      takenBack: () => () => "Moved 3 Documents back",
    };
    const offersRedo = () => {
      const { line } = useUndo.getState();
      return line?.told ? line.redoes : undefined;
    };
    moved += 1;
    useUndo.getState().push(move);
    await useUndo.getState().undo();
    expect(moved).toBe(0);
    expect(useUndo.getState().undone).toEqual([move]);
    expect(offersRedo()).toBe(move);

    expect(undoInNote(shown.editor)).toBeUndefined();
    await settled(shown.editor, ["Mine:", "Theirs:"]);
    expect(redoInNote(shown.editor)).toBeUndefined();
    await settled(shown.editor, ["Mine: one", "Theirs:"]);
    expect(useUndo.getState().undone).toEqual([move]);
    expect(offersRedo()).toBe(move);

    typeIn(shown.editor, "Mine:", " two");
    expect(useUndo.getState().undone).toEqual([]);
    expect(useUndo.getState().line).toBeNull();
    typeIn(shown.editor, "Mine:", " three");
    await redoInNote(shown.editor);
    expect(moved).toBe(0);
    await settled(shown.editor, ["Mine: one two three", "Theirs:"]);
  });

  // protects=a step the app's own Undo writes into the Note is part of that change, not a new one: the changes taken back before it stay on the app's Redo (#3115); fails_when=an app change whose Undo writes in the Note empties the app's Redo of the changes taken back before it; no_claim=which app changes write in a Note as they are taken back.
  test("a step the app's Undo writes into the Note leaves the app's Redo as it was", async () => {
    const shown = await showInTab("tab-1");
    let movedAgain = 0;
    const earlier = {
      said: () => "Moved 3 Documents",
      undo: async () => undefined,
      redo: async () => {
        movedAgain += 1;
      },
    };
    const writes = {
      said: () => "Changed the Note",
      undo: async () => typeIn(shown.editor, "Mine:", " as before"),
      redo: async () => undefined,
    };
    useUndo.getState().push(earlier);
    useUndo.getState().push(writes);
    await useUndo.getState().undo(earlier);
    await useUndo.getState().undo(writes);
    await settled(shown.editor, ["Mine: as before", "Theirs:"]);
    expect(useUndo.getState().undone).toEqual([earlier, writes]);
    await useUndo.getState().redo(earlier);
    expect(movedAgain).toBe(1);
  });
});

/** Writes the Note's Blocks as `content`, as an editor's binding writes them: only what differs. */
function writeAs(note: Y.XmlFragment, content: JSONContent[]): void {
  const source = new Editor({
    element: null,
    extensions: noteExtensions(),
    content: { type: "doc", content },
  });
  prosemirrorToYXmlFragment(source.state.doc, note);
  source.destroy();
}

/** The Note as the core keeps it, with an edit asked for (`request`). */
function serverWith(content: JSONContent[]): void {
  server = new Y.Doc();
  writeAs(server.getXmlFragment(MIND_CONTENT_FIELD), content);
  recordProposalRequest(server, "request", {
    source: "edit-with-ai",
    requested: "edit",
    providerId: "local",
    modelId: "local",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
}

const ORIGINAL: JSONContent = {
  type: "paragraph",
  attrs: { id: "original" },
  content: [{ type: "text", text: "Original" }],
};

/** A paragraph an edit asked for wrote, waiting as a Proposal. */
const PROPOSED: JSONContent = {
  type: "paragraph",
  attrs: {
    id: "added",
    [PROPOSAL_ATTRIBUTE]: { id: "change", request: "request", kind: "insert" },
  },
  content: [{ type: "text", text: "AI text" }],
};

const WROTE_ONE = { created: false, changed: 0, wrote: 1, tables: 0 };

const proposed = (held: boolean): EditWithAiResult => ({
  kind: "proposed",
  request: "request",
  proposals: 1,
  droppedCitations: 0,
  outOfDate: 0,
  ...(held && { held: true }),
  stateVector: Y.encodeStateVector(server),
});

describe("an edit through a tab switch", () => {
  // protects=a change the core applied for the assistant in a tab's Note keeps its place on the app's Undo through a tab switch: while no editor of the tab shows the Note, ⌘Z passes over it and asks the core nothing, its line goes, and the tab's next editor draws its line again and reaches it (#3115); fails_when=⌘Z on another tab takes it back unseen, it is released, or it isn't reached again; no_claim=the core's own Undo, which tests/renderer/coreApplied.test.ts holds.
  test("a change the core applied keeps its place on the app's Undo, out of reach while its tab is hidden", async () => {
    serverWith([ORIGINAL, PROPOSED]);
    const reviewBefore = Y.encodeStateAsUpdate(server);
    resolveProposals(server.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept");
    const application = {
      undoId: "core-undo",
      reviewBefore,
      afterVector: Y.encodeStateVector(server),
      afterFingerprint: fingerprintOfMind(server),
      accepted: ["change"],
      requests: ["request"],
      held: false,
    };
    const shown = await showInTab("tab-1", true);
    expect(applyArrived(shown.editor, MIND, new Set(["request"]), WROTE_ONE, { application })).toBe(
      "applied",
    );
    const [change] = useUndo.getState().done;
    expect(change).toBeDefined();

    await shown.away();
    expect(useUndo.getState().done).toEqual([change]);
    expect(useUndo.getState().aside).toEqual([change]);
    expect(nextToUndo(useUndo.getState())).toBeUndefined();
    await useUndo.getState().undo();
    expect(bridge.calls).toEqual([]);

    const back = await showInTab("tab-1", true);
    await ticked();
    expect(useUndo.getState().aside).toEqual([]);
    expect(appliedLineIn(back.editor.state)?.kind).toBe("applied");
    expect(nextToUndo(useUndo.getState())).toBe(change);
    expect(bridge.calls).toEqual([`settleUnfinished:${MIND}`]);
    await useUndo.getState().undo();
    expect(bridge.calls).toContain("undoAskedChanges:core-undo");
  });

  // protects=an edit held back keeps its held reason through a tab switch with no separate held line, and accepting it on the change in the tab's next editor accepts it as one Undo step (#3115); fails_when=the held reason is lost across the switch or Undo fails to return the waiting change; no_claim=whether an edit is held, the core's call.
  test("an edit held back keeps its held reason through a tab switch and accepts on the change with Undo", async () => {
    serverWith([ORIGINAL, PROPOSED]);
    const first = await showInTab("tab-1", true);
    const edit = startApplying(first.editor, MIND, "req-1");
    if (!edit) throw new Error("The edit didn't start.");
    expect(await finishApplying(edit, proposed(true))).toBe("held");
    await first.away();

    const second = await showInTab("tab-1", true);
    await ticked();
    expect(appliedLineIn(second.editor.state)).toBeNull();
    const [waiting] = proposalsIn(second.editor.state.doc);
    if (!waiting) throw new Error("Expected a waiting proposal.");
    expect(heldReasonOf(second.editor, waiting, MIND)).toBe("selection");
    resolveProposalsIn(second.editor, MIND, [waiting.id], "accept");
    expect(proposalsIn(second.editor.state.doc)).toHaveLength(0);
    expect(useUndo.getState().done).toHaveLength(1);
    await useUndo.getState().undo();
    expect(proposalsIn(second.editor.state.doc)).toHaveLength(1);
  });

  // protects=an edit still being written as its tab is hidden goes on writing into the tab's copy, as one step, and applies in the tab's next editor with its line and its Undo; one that comes back while the tab shows something else waits to be reviewed, with no step of Undo that would take it out unseen (#3115); fails_when=the edit is lost, applies with no line or Undo, or ⌘Z takes its changes out while they wait; no_claim=the edit's words, the model's.
  test("an edit written while its tab is hidden applies once the tab shows it, or waits to be reviewed", async () => {
    serverWith([ORIGINAL]);
    const cause = { requestId: "req-1", request: "request", apply: true };
    const first = await showInTab("tab-1", true);
    const edit = startApplying(first.editor, MIND, "req-1");
    if (!edit) throw new Error("The edit didn't start.");
    fromCore((note) => writeAs(note, [ORIGINAL, PROPOSED]), cause);
    await first.away();
    fromCore((note) => firstText(note, 1).insert(7, ", more"), cause);
    const second = await showInTab("tab-1", true);
    await ticked();
    expect(await finishApplying(edit, proposed(false))).toMatchObject({
      applied: { paragraphs: 1, tables: 0 },
    });
    expect(linesOf(second.editor)).toEqual(["Original", "AI text, more"]);
    expect(appliedLineIn(second.editor.state)?.kind).toBe("applied");
    expect(useUndo.getState().done).toHaveLength(1);
    await useUndo.getState().undo();
    await settled(second.editor, ["Original"]);

    const later = startApplying(second.editor, MIND, "req-2");
    if (!later) throw new Error("The edit didn't start.");
    fromCore((note) => writeAs(note, [ORIGINAL, PROPOSED]), { ...cause, requestId: "req-2" });
    await second.away();
    expect(await finishApplying(later, proposed(false))).toBeNull();
    const third = await showInTab("tab-1", true);
    await settled(third.editor, ["Original", "AI text"]);
    expect(proposalsIn(third.editor.state.doc)).toHaveLength(1);
    expect(third.editor.commands.undo()).toBe(false);
    expect(proposalsIn(third.editor.state.doc)).toHaveLength(1);
  });
});

const made = (text: string): JSONContent => ({ type: "text", text });
const inParagraph = (text: string): JSONContent => ({ type: "paragraph", content: [made(text)] });
const heading = (text: string): JSONContent => ({
  type: "heading",
  attrs: { level: 2 },
  content: [made(text)],
});

/** Every kind of Block a step of the User's can insert with words in it, but a paragraph. */
const MADE: readonly (readonly [string, (text: string) => JSONContent])[] = [
  ["a heading", heading],
  [
    "a bullet",
    (text) => ({
      type: "bulletList",
      content: [{ type: "listItem", content: [inParagraph(text)] }],
    }),
  ],
  [
    "a numbered item",
    (text) => ({
      type: "orderedList",
      content: [{ type: "listItem", content: [inParagraph(text)] }],
    }),
  ],
  [
    "a checklist item",
    (text) => ({
      type: "taskList",
      content: [{ type: "taskItem", attrs: { checked: false }, content: [inParagraph(text)] }],
    }),
  ],
  ["a quote", (text) => ({ type: "blockquote", content: [inParagraph(text)] })],
  ["a code block", (text) => ({ type: "codeBlock", content: [made(text)] })],
  [
    "a table",
    (text) => ({
      type: "table",
      content: [
        { type: "tableRow", content: [{ type: "tableCell", content: [inParagraph(text)] }] },
      ],
    }),
  ],
  ["a Question", (text) => ({ type: "question", content: [made(text)] })],
];

/** Makes a Block at the Note's end, as a step of its own. */
function make(editor: Editor, history: Y.UndoManager, block: JSONContent): void {
  editor.commands.insertContentAt(editor.state.doc.content.size, block);
  history.stopCapturing();
}

/** The User's own change, then a Block they make after it. */
function earlierThenMade(editor: Editor, history: Y.UndoManager, block: JSONContent): void {
  typeIn(editor, "Mine:", " earlier");
  history.stopCapturing();
  make(editor, history, block);
}

describe("someone else's words in what the User made", () => {
  // protects=a Block the User made in one tab and another tab then typed in is no longer taken back by the first tab's ⌘Z, shown or hidden, whatever its kind but a paragraph: the other's words stay and ⌘Z goes on to the User's own change before it (#3115); fails_when=⌘Z deletes the other copy's words with the Block, or takes back nothing; no_claim=what Undo leaves of a Block no one else typed in, y-prosemirror's.
  test.each(MADE)("%s another tab typed in is no step of ⌘Z, shown or hidden", async (_, block) => {
    const one = await showInTab("tab-1");
    const two = await showInTab("tab-2");
    earlierThenMade(one.editor, one.history, block("Made"));
    await flushMindUpdates(MIND);
    await vi.waitFor(() => expect(linesOf(two.editor)).toContain("Made"));
    typeIn(two.editor, "Made", " by two");
    await settled(one.editor, ["Mine: earlier", "Theirs:", "Made by two"]);

    expect(one.editor.commands.undo()).toBe(true);
    await settled(two.editor, ["Mine:", "Theirs:", "Made by two"]);
    expect(one.editor.commands.undo()).toBe(false);

    await one.away();
    expect(one.history.redoStack).toHaveLength(1);
    const again = await showInTab("tab-1");
    expect(again.editor.commands.redo()).toBe(true);
    make(again.editor, again.history, block("Also"));
    await flushMindUpdates(MIND);
    await again.away();
    await vi.waitFor(() => expect(linesOf(two.editor)).toContain("Also"));
    typeIn(two.editor, "Also", " while hidden");
    await flushMindUpdates(MIND);
    const back = await showInTab("tab-1");
    const lines = ["Mine: earlier", "Theirs:", "Made by two", "Also while hidden"];
    await settled(back.editor, lines);
    expect(back.editor.commands.undo()).toBe(true);
    await settled(two.editor, ["Mine:", ...lines.slice(1)]);
    expect(back.editor.commands.undo()).toBe(false);
  });

  // protects=a paragraph the User made, which another tab then typed in, stays a step of the first tab's ⌘Z, which takes back only the User's own words in it, as Undo keeps a paragraph that isn't empty: the other tab's words stay, in the paragraph (#3115); fails_when=⌘Z takes the other tab's words, or takes back nothing of the User's; no_claim=Blocks of other kinds, which the test above holds.
  test("a paragraph another tab typed in: ⌘Z takes back the User's words in it and leaves the other's", async () => {
    const one = await showInTab("tab-1");
    const two = await showInTab("tab-2");
    earlierThenMade(one.editor, one.history, inParagraph("Made"));
    await flushMindUpdates(MIND);
    await vi.waitFor(() => expect(linesOf(two.editor)).toContain("Made"));
    typeIn(two.editor, "Made", " by two");
    await settled(one.editor, ["Mine: earlier", "Theirs:", "Made by two"]);
    expect(one.editor.commands.undo()).toBe(true);
    await settled(two.editor, ["Mine: earlier", "Theirs:", " by two"]);
    expect(one.editor.commands.undo()).toBe(true);
    await settled(two.editor, ["Mine:", "Theirs:", " by two"]);
  });

  // protects=another window's words in a Block the User made take its step out too, and with it its entry on the app's Undo, so the Edit menu's Undo can't take them out either (#3115); fails_when=the entry stays and takes the window's words back; no_claim=the tab's own Undo of its own words, which the test above holds.
  test("another window's words in a Block the User made take its Undo off the app's stack", async () => {
    const shown = await showInTab("tab-1");
    make(shown.editor, shown.history, heading("Made"));
    const offer = offerEditorUndo(shown.editor, (t) => t("aiText.markedAsMine"));
    expect(useUndo.getState().done).toEqual([offer.change]);
    const window = await anotherWindow();
    await settled(window, ["Mine:", "Theirs:", "Made"]);
    typeIn(window, "Made", " in the window");
    await settled(shown.editor, ["Mine:", "Theirs:", "Made in the window"]);
    expect(useUndo.getState().done).toEqual([]);
    expect(shown.editor.commands.undo()).toBe(false);
  });

  // protects=what someone else does outside a Block the User made, or a mark on its words as a check's result sets, leaves the User's step where it is: ⌘Z takes the Block back (#3115); fails_when=another copy's typing elsewhere, or a mark, takes the User's step out; no_claim=which marks a check sets.
  test("typing elsewhere, or a mark on its words, leaves the step that made a Block", async () => {
    const one = await showInTab("tab-1");
    const two = await showInTab("tab-2");
    earlierThenMade(one.editor, one.history, heading("Made"));
    await flushMindUpdates(MIND);
    await vi.waitFor(() => expect(linesOf(two.editor)).toContain("Made"));
    typeIn(two.editor, "Theirs:", " elsewhere");
    await flushMindUpdates(MIND);
    fromCore((note) => firstText(note, 2).format(0, 4, { bold: {} }));
    await settled(one.editor, ["Mine: earlier", "Theirs: elsewhere", "Made"]);
    expect(one.editor.commands.undo()).toBe(true);
    await settled(two.editor, ["Mine: earlier", "Theirs: elsewhere"]);
  });
});

describe("an Edit with AI on a Note with older Citations (#4200)", () => {
  // protects=giving the Note's older Citations their ids as an edit applies is no step of Undo of its own: one ⌘Z after the edit takes all of it back, and the next one what the User did before it; fails_when=a ⌘Z goes on the naming alone, or the edit and the User's typing go together; no_claim=which ids the Citations get.
  test("one Cmd+Z takes the edit back, the next what the User typed before it", async () => {
    serverWith([ORIGINAL]);
    const shown = await showInTab("tab-1", true);
    typeIn(shown.editor, "Original", " mine");
    shown.history.stopCapturing();
    await settled(shown.editor, ["Original mine"]);
    // A Citation from before Citations had ids, as another copy of the Note still writes it.
    fromCore((note) => {
      const paragraph = note.get(0);
      if (!(paragraph instanceof Y.XmlElement)) throw new Error("No paragraph.");
      const older = new Y.XmlElement(CITATION_NODE);
      older.setAttribute("documentId", "tides");
      older.setAttribute("quote", "Tides rise twice a day.");
      paragraph.insert(paragraph.length, [older]);
    });
    await flushMindUpdates(MIND);
    const citationIds = () => {
      const paragraph = shown.doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
      if (!(paragraph instanceof Y.XmlElement)) return [];
      return paragraph
        .toArray()
        .flatMap((child) =>
          child instanceof Y.XmlElement && child.nodeName === CITATION_NODE
            ? [child.getAttribute("id")]
            : [],
        );
    };
    await vi.waitFor(() => expect(citationIds()).toEqual([undefined]));

    const edit = startApplying(shown.editor, MIND, "req-1");
    if (!edit) throw new Error("The edit didn't start.");
    fromCore(
      (note) => {
        const added = new Y.XmlElement("paragraph");
        added.setAttribute("id", "added");
        setProposal(added, { id: "change", request: "request", kind: "insert" });
        added.insert(0, [new Y.XmlText("AI text")]);
        note.insert(note.length, [added]);
      },
      { requestId: "req-1", request: "request", apply: true },
    );
    expect(await finishApplying(edit, proposed(false))).toMatchObject({ applied: {} });
    await settled(shown.editor, ["Original mine", "AI text"]);
    expect(citationIds()).toEqual([expect.any(String)]);
    expect(appliedChangeRecordOf(shown.doc)?.revert).toHaveLength(1);

    expect(shown.editor.commands.undo()).toBe(true);
    await settled(shown.editor, ["Original mine"]);
    expect(shown.editor.commands.undo()).toBe(true);
    await settled(shown.editor, ["Original"]);
  });
});

/** A heading an edit asked for wrote, waiting as a Proposal. */
const PROPOSED_HEADING: JSONContent = {
  type: "heading",
  attrs: {
    level: 2,
    id: "added",
    [PROPOSAL_ATTRIBUTE]: { id: "change", request: "request", kind: "insert" },
  },
  content: [{ type: "text", text: "AI heading" }],
};

/** An edit asked for in the tab's editor, written by the core as `content` and applied there. */
async function appliedEdit(content: JSONContent[]) {
  const shown = await showInTab("tab-1", true);
  const edit = startApplying(shown.editor, MIND, "req-1");
  if (!edit) throw new Error("The edit didn't start.");
  fromCore((note) => writeAs(note, content), {
    requestId: "req-1",
    request: "request",
    apply: true,
  });
  expect(await finishApplying(edit, proposed(false))).toMatchObject({ applied: {} });
  expect(appliedLineIn(shown.editor.state)?.kind).toBe("applied");
  return shown;
}

/** The Note's lines as the core keeps them. */
function linesOfDoc(doc: Y.Doc): string[] {
  const lines: string[] = [];
  const walk = (element: Y.XmlElement | Y.XmlFragment) => {
    for (const child of element.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const texts = child.toArray().filter((each) => each instanceof Y.XmlText);
      if (texts.length > 0) lines.push(texts.map((each) => each.toString()).join(""));
      else walk(child);
    }
  };
  walk(doc.getXmlFragment(MIND_CONTENT_FIELD));
  return lines;
}

describe("the core writing in what an edit made", () => {
  // protects=words the core writes into a heading an applied edit made, in one change with a paragraph of its own, reach the editor and the Note whole, while the edit's step leaves the history and its line goes: the step is taken out once the editor has drawn the change, not in the middle of it, where redrawing the line would write the editor's older Note back over the change (#3115); fails_when=the core's paragraph or words are lost from the editor or written back out of the Note, or the step and its line stay; no_claim=which edits the core revises in place, the assistant's.
  test("the core's words in a heading an edit made, with a paragraph of its own, reach the Note whole and take the edit's step out", async () => {
    serverWith([ORIGINAL]);
    const shown = await appliedEdit([ORIGINAL, PROPOSED_HEADING]);
    const steps = shown.history.undoStack.length;
    fromCore((note) => {
      firstText(note, 1).insert("AI heading".length, " and more");
      note.push([paragraph("Core line")]);
    });
    const lines = ["Original", "AI heading and more", "Core line"];
    await settled(shown.editor, lines);
    await flushMindUpdates(MIND);
    expect(linesOfDoc(server)).toEqual(lines);
    expect(shown.history.undoStack).toHaveLength(steps - 1);
    expect(appliedLineIn(shown.editor.state)).toBeNull();
  });

  // protects=a Block an edit made, which the core then deletes whole, as it does writing a part again, leaves the edit's step where it is: nothing anyone wrote is inside it any more, so its Undo takes nothing of theirs, and ⌘Z still takes the edit back (#3115); fails_when=the core's deleting a Block an edit made takes the edit's step out of the history; no_claim=what Undo brings back of a Block the core deleted, Yjs's.
  test("a Block an edit made, deleted whole by the core, leaves the edit's step in the history", async () => {
    serverWith([ORIGINAL]);
    const shown = await appliedEdit([ORIGINAL, PROPOSED_HEADING, PROPOSED]);
    const steps = shown.history.undoStack.length;
    fromCore((note) => note.delete(1, 1));
    await settled(shown.editor, ["Original", "AI text"]);
    await flushMindUpdates(MIND);
    expect(linesOfDoc(server)).toEqual(["Original", "AI text"]);
    expect(shown.history.undoStack).toHaveLength(steps);
    expect(shown.editor.commands.undo()).toBe(true);
    await settled(shown.editor, ["Original"]);
  });
});

describe("what follows a tab's history", () => {
  // protects=what follows the steps of a tab's history listens through one set of listeners however many there are, and stops once its steps are off both stacks: twenty edits, each followed and offered, leave the history's listeners as they were after the first (#3115); fails_when=each edit adds listeners to the history for as long as the tab is open; no_claim=the memory the editors held, which the window's measurements report.
  test("twenty edits followed leave the history's listeners as they were", async () => {
    const shown = await showInTab("tab-1");
    const observers = (shown.history as unknown as { _observers: Map<string, Set<unknown>> })
      ._observers;
    const counts = () =>
      ["stack-item-added", "stack-item-popped", "stack-cleared"].map(
        (name) => observers.get(name)?.size ?? 0,
      );
    const edit = (round: number) => {
      typeIn(shown.editor, "Mine:", ` ${round}`);
      shown.history.stopCapturing();
      const top = shown.history.undoStack.at(-1);
      if (top) followSteps(shown.editor, [top]);
      offerEditorUndo(shown.editor, (t) => t("aiText.markedAsMine"));
    };
    edit(0);
    const first = counts();
    for (let round = 1; round <= 20; round++) edit(round);
    expect(counts()).toEqual(first);

    const undone = followSteps(shown.editor, shown.history.undoStack.slice(-1));
    expect(shown.editor.commands.undo()).toBe(true);
    expect(undone?.state()).toBe("undone");
    typeIn(shown.editor, "Theirs:", " new");
    expect(undone?.state()).toBe("undone");
  });
});

describe("the place a tab keeps", () => {
  // protects=the cursor kept for a Note's tab is where the page shows it: an arrow key moves the page's cursor at once and the editor's state a moment later, so a tab switch in between keeps the place after the last keys, not before them; outside the Note's text, the editor's own place counts (#3115); fails_when=the place kept is the editor's older one while the page's cursor has moved on; no_claim=how the browser moves its cursor.
  test("is the page's cursor when the editor's state hasn't caught up with it", async () => {
    const shown = await showInTab("tab-1");
    typeIn(shown.editor, "Mine:", " typed");
    const end = shown.editor.state.selection.anchor;
    const text = shown.editor.view.dom.querySelector("p")?.firstChild ?? null;
    if (!text) throw new Error("No text in the Note.");
    const at = (node: Node, offset: number) => () => ({
      anchorNode: node,
      anchorOffset: offset,
      focusNode: node,
      focusOffset: offset,
    });
    Object.assign(document, { getSelection: at(text, 4) });
    expect(shownSelection(shown.editor)).toEqual({ anchor: 1 + 4, head: 1 + 4 });
    expect(shown.editor.state.selection.anchor).toBe(end);
    Object.assign(document, { getSelection: at(document.body, 0) });
    expect(shownSelection(shown.editor)).toEqual({ anchor: end, head: end });
  });

  // protects=the focus leaving the editor, as ⌘T moves it to make a Note, takes the page's cursor along before the editor's state has caught up with the last keys: the place the page showed as the focus left is the one kept, and a change made to the editor's selection while it had no focus wins over it (#3115); fails_when=the place kept is the editor's older one after ⌘T, or an old place outlives a selection set since; no_claim=where ⌘T puts the focus.
  test("is the page's cursor as the focus left, unless the editor's selection moved since", async () => {
    const shown = await showInTab("tab-1");
    typeIn(shown.editor, "Mine:", " typed");
    const end = shown.editor.state.selection.anchor;
    const text = shown.editor.view.dom.querySelector("p")?.firstChild ?? null;
    if (!text) throw new Error("No text in the Note.");
    const at = (node: Node, offset: number) => () => ({
      anchorNode: node,
      anchorOffset: offset,
      focusNode: node,
      focusOffset: offset,
    });
    Object.assign(document, { getSelection: at(text, 4) });
    const left = cursorAtLeaving(shown.editor);
    Object.assign(document, { getSelection: at(document.body, 0) });
    expect(shown.editor.state.selection.anchor).toBe(end);
    expect(cursorToKeep(shown.editor, left)).toEqual({ anchor: 1 + 4, head: 1 + 4 });

    shown.editor.commands.setTextSelection(2);
    expect(cursorToKeep(shown.editor, left)).toEqual({ anchor: 2, head: 2 });
    expect(cursorToKeep(shown.editor, null)).toEqual({ anchor: 2, head: 2 });
  });
});

describe("AI writes into a kept tab history (#3839)", () => {
  // protects=an asked-for AI write that finishes while the Note's tab is hidden lands on that tab's kept history as one step with a Checkpoint before it, stays intact when the User undoes something unrelated elsewhere, and shows its applied line on return so ⌘Z takes back the AI write first and older typing second (#3839); fails_when=the hidden tab's step is lost, withdrawn by an unrelated Undo, skips Checkpoint, or reverses undo order
  test("a hidden-tab AI write lands on the kept history newest-first and survives an unrelated Undo", async () => {
    serverWith([ORIGINAL]);
    const first = await showInTab("tab-1", true);
    typeIn(first.editor, "Original", " typed");
    first.history.stopCapturing();
    await flushMindUpdates(MIND);
    await first.away();

    fromCore((note) => {
      writeAs(note, [{ ...ORIGINAL, content: [made("Original typed")] }, PROPOSED]);
      if (note.doc) {
        recordProposalRequest(note.doc, "request", {
          source: "outside-agent",
          agent: "Claude Code",
          pairingId: "pairing-1",
          createdAt: "2026-11-27T00:00:00.000Z",
          requested: "edit",
        });
      }
    });
    expect(
      applyArrivedInHistory(first.doc, first.history, MIND, new Set(["request"]), WROTE_ONE, {
        turn: "turn-1",
      }),
    ).toBe("applied");
    await flushMindUpdates(MIND);
    expect(bridge.calls).toContain(`saveCheckpoint:${MIND}:accept`);

    // An unrelated change done and undone elsewhere must not touch the hidden tab's step.
    let otherCount = 1;
    useUndo.getState().push({
      said: () => "Moved another note",
      undo: async () => {
        otherCount -= 1;
      },
      redo: async () => {
        otherCount += 1;
      },
    });
    await useUndo.getState().undo();
    expect(otherCount).toBe(0);

    const back = await showInTab("tab-1", true);
    await ticked();
    await settled(back.editor, ["Original typed", "AI text"]);
    expect(appliedLineIn(back.editor.state)?.kind).toBe("applied");

    expect(back.editor.commands.undo()).toBe(true);
    await settled(back.editor, ["Original typed"]);
    expect(appliedLineIn(back.editor.state)).toBeNull();
    expect(back.editor.commands.undo()).toBe(true);
    await settled(back.editor, ["Original"]);
    expect(back.editor.commands.redo()).toBe(true);
    await settled(back.editor, ["Original typed"]);
    expect(back.editor.commands.redo()).toBe(true);
    await settled(back.editor, ["Original typed", "AI text"]);
    expect(appliedLineIn(back.editor.state)?.kind).toBe("applied");
  });

  // protects=an outside agent's immediate change to its own Note lands on the tab's kept Undo stack as one step (newest-first across User typing and agent writes) and leaves the stack if another copy later writes into its Blocks (#3839); fails_when=⌘Z undoes older User typing before the newer agent change or leaves a conflicting step in history
  test("an outside agent's own-note change lands on the tab's kept history newest-first and drops on conflict", async () => {
    serverWith([ORIGINAL]);
    const shown = await showInTab("tab-1", true);
    typeIn(shown.editor, "Original", " by user");
    shown.history.stopCapturing();
    await flushMindUpdates(MIND);

    fromCore((note) => note.push([paragraph("Added by agent")]), {
      requestId: agentOwnChangeRequestId(MIND),
      request: "step-1",
    });
    await settled(shown.editor, ["Original by user", "Added by agent"]);

    expect(shown.editor.commands.undo()).toBe(true);
    await settled(shown.editor, ["Original by user"]);
    expect(shown.editor.commands.undo()).toBe(true);
    await settled(shown.editor, ["Original"]);
    expect(shown.editor.commands.redo()).toBe(true);
    await settled(shown.editor, ["Original by user"]);
    expect(shown.editor.commands.redo()).toBe(true);
    await settled(shown.editor, ["Original by user", "Added by agent"]);

    // Another copy writing into the agent's added Block takes that step out of this tab's history.
    fromCore((note) => firstText(note, 1).insert("Added by agent".length, " elsewhere"));
    await settled(shown.editor, ["Original by user", "Added by agent elsewhere"]);
    expect(shown.editor.commands.undo()).toBe(true);
    await settled(shown.editor, ["Original", "Added by agent elsewhere"]);
  });

  // protects=an out-of-date Proposal on a hidden tab returns null without saving a Checkpoint (#3839); fails_when=a stale Proposal saves an accept Checkpoint or reports applied
  test("a stale Proposal on a hidden tab returns null and saves no Checkpoint", async () => {
    serverWith([ORIGINAL]);
    const first = await showInTab("tab-1", true);
    await first.away();

    fromCore((note) =>
      writeAs(note, [
        {
          ...ORIGINAL,
          content: [
            {
              type: "text",
              text: "Original changed",
              marks: [
                {
                  type: PROPOSAL_DELETE_MARK,
                  attrs: { id: "stale-change", request: "request", target: "wrong-hash" },
                },
              ],
            },
            {
              type: "text",
              text: "Replacement",
              marks: [
                {
                  type: PROPOSAL_INSERT_MARK,
                  attrs: { id: "stale-change", request: "request", target: "wrong-hash" },
                },
              ],
            },
          ],
        },
      ]),
    );
    bridge.calls.length = 0;
    expect(
      applyArrivedInHistory(first.doc, first.history, MIND, new Set(["request"]), WROTE_ONE, {
        turn: "turn-stale",
      }),
    ).toBeNull();
    expect(bridge.calls).not.toContain(`saveCheckpoint:${MIND}:accept`);
  });

  // protects=an outside agent's in-place rewrite of an existing paragraph drops from this tab's Undo stack when another copy edits that paragraph (#3839); fails_when=an edited in-place agent rewrite stays on the Undo stack
  test("an outside agent's in-place paragraph rewrite drops on another copy's text edit", async () => {
    serverWith([ORIGINAL]);
    const shown = await showInTab("tab-1", true);
    typeIn(shown.editor, "Original", " before");
    shown.history.stopCapturing();
    await flushMindUpdates(MIND);

    // Agent rewrites existing paragraph 0 in place (keeping its Y.XmlText).
    fromCore(
      (note) => {
        const text = firstText(note, 0);
        text.delete(0, text.length);
        text.insert(0, "Rewritten by agent");
      },
      { requestId: agentOwnChangeRequestId(MIND), request: "step-rewrite" },
    );
    await settled(shown.editor, ["Rewritten by agent"]);

    // Another copy edits that same paragraph; the agent's step leaves this tab's history, so Undo
    // skips it without removing the agent's words.
    fromCore((note) => firstText(note, 0).insert("Rewritten by agent".length, " plus other"));
    await settled(shown.editor, ["Rewritten by agent plus other"]);
    expect(shown.editor.commands.undo()).toBe(true);
    await settled(shown.editor, ["Rewritten by agent plus other"]);
  });

  // protects=an assistant answer-added request already checkpointed by core does not trigger a second saveCheckpoint when applied on a hidden tab (#3839); fails_when=applyArrivedInHistory saves a duplicate Checkpoint for built-in assistant proposals
  test("a hidden-tab assistant proposal does not save a duplicate Checkpoint", async () => {
    serverWith([ORIGINAL]);
    const first = await showInTab("tab-1", true);
    await first.away();
    fromCore((note) => {
      writeAs(note, [ORIGINAL, PROPOSED]);
      if (note.doc) {
        recordProposalRequest(note.doc, "request", {
          source: "answer-added",
          providerId: "anthropic",
          modelId: "claude-haiku-5-5",
          createdAt: "2026-11-27T00:00:00.000Z",
          requested: "write",
        });
      }
    });
    const snapshots: string[] = [];
    server.on("update", () => snapshots.push(server.getXmlFragment(MIND_CONTENT_FIELD).toString()));
    bridge.calls.length = 0;
    expect(
      applyArrivedInHistory(first.doc, first.history, MIND, new Set(["request"]), WROTE_ONE),
    ).toBe("applied");
    expect(snapshots.length).toBeGreaterThan(0);
    for (const text of snapshots) expect(text).toContain("AI text");
    expect(bridge.calls).not.toContain(`saveCheckpoint:${MIND}:accept`);
  });

  // protects=only one tab copy captures an outside-agent own-Note step so undoing a removed paragraph across two tabs never brings it back twice (#3839); fails_when=both tabs capture the step and undo restores the removed paragraph twice
  test("two tabs on one AI-made Note: undoing a removed paragraph in both tabs restores it once", async () => {
    const one = await showInTab("tab-1", true);
    const two = await showInTab("tab-2", true);
    fromCore((note) => note.delete(1, 1), {
      requestId: agentOwnChangeRequestId(MIND),
      request: "step-remove",
    });
    await settled(one.editor, ["Mine:"]);
    await settled(two.editor, ["Mine:"]);
    expect(one.editor.commands.undo()).toBe(true);
    await settled(one.editor, ["Mine:", "Theirs:"]);
    await settled(two.editor, ["Mine:", "Theirs:"]);
    expect(two.editor.commands.undo()).toBe(false);
    await flushMindUpdates(MIND);
    await ticked();
    expect(linesOf(two.editor)).toEqual(["Mine:", "Theirs:"]);
    expect(linesOf(one.editor)).toEqual(["Mine:", "Theirs:"]);
  });

  // protects=when another window wins core.claimAgentChange, this window drops the captured step and does not fall back to core Undo (#3839); fails_when=a losing window keeps a duplicate Undo step or offers a stale core Undo
  test("a window that loses claimAgentChange drops its captured step without offering core Undo", async () => {
    bridge.claimAgentChange = async () => false;
    const shown = await showInTab("tab-1", true);
    fromCore((note) => note.delete(1, 1), {
      requestId: agentOwnChangeRequestId(MIND),
      request: "step-lost",
    });
    await settled(shown.editor, ["Mine:"]);
    await ticked();
    expect(shown.editor.commands.undo()).toBe(false);
    expect(linesOf(shown.editor)).toEqual(["Mine:"]);
    expect(bindCapturedAgentStep("step-lost", () => "Agent edit")).toBe(true);
  });

  // protects=an own-Note step that landed with no tab open stays undoable in core after a later step lands in an open tab and is claimed, so Cmd+Z undoes newest-first across tab and core without refusal (#3839); fails_when=the tab-claimed step stays on top of core's stack and blocks undoing the earlier core step
  test("mixed core-then-tab agent steps undo newest first without refusal", async () => {
    let nextId = 0;
    let currentCause: unknown;
    const broadcast = (update: Uint8Array, origin: unknown) => {
      if (origin === "from-client") return;
      send(update, currentCause);
    };
    server.on("update", broadcast);
    cleanups.push(() => server.off("update", broadcast));
    bridge.applyMindUpdate = async (_mindId, update) => {
      Y.applyUpdate(server, update, "from-client");
      send(update);
    };
    const ownChanges = createOwnChanges(
      {
        read: (_mindId, reader) => reader(server.getXmlFragment(MIND_CONTENT_FIELD)),
        edit: (_mindId, writer, origin, cause) => {
          let out: { value: ReturnType<typeof writer> } | null = null;
          currentCause = cause;
          try {
            server.transact(() => {
              out = { value: writer(server.getXmlFragment(MIND_CONTENT_FIELD)) };
            }, origin);
          } finally {
            currentCause = undefined;
          }
          if (!out) throw new Error("Writer did not run.");
          return (out as { value: ReturnType<typeof writer> }).value;
        },
        isLoaded: () => true,
        requireWritable: () => undefined,
      },
      () => `own-${++nextId}`,
    );
    const coreUndone: string[] = [];
    bridge.claimAgentChange = async (step) => ownChanges.claim(step);
    bridge.undoAgentChange = async (step) => {
      const done = ownChanges.undo(step);
      coreUndone.push(`${step}:${done}`);
      return done;
    };
    bridge.redoAgentChange = async (step) => ownChanges.redo(step);
    const emitNoteChanged = (step: string) => {
      const payload: AgentNoteChange = {
        mindId: MIND,
        agent: "Claude Code",
        kind: "changed",
        changed: 0,
        added: 1,
        tables: 0,
        step,
      };
      for (const listener of [...bridge.noteChangedListeners]) listener(payload);
    };

    // Step 1 lands with NO tab open: stays in core and on useUndo via offerUndo.
    showTabs([]);
    const first = ownChanges.write(MIND, (blocks) => blocks.push([paragraph("First by agent")]));
    if (!first.step) throw new Error("Missing first step.");
    emitNoteChanged(first.step);

    // Now Note opens in tab-1; User types; then Step 2 lands and is claimed by tab-1.
    showTabs(["tab-1"]);
    const shown = await showInTab("tab-1", true);
    await settled(shown.editor, ["Mine:", "Theirs:", "First by agent"]);
    typeIn(shown.editor, "Mine:", " user");
    shown.history.stopCapturing();
    await flushMindUpdates(MIND);

    const second = ownChanges.write(MIND, (blocks) => blocks.push([paragraph("Second by agent")]));
    if (!second.step) throw new Error("Missing second step.");
    emitNoteChanged(second.step);
    await ticked();
    await settled(shown.editor, ["Mine: user", "Theirs:", "First by agent", "Second by agent"]);

    // Cmd+Z #1: undoes Step 2 (in tab-1).
    await undoInNote(shown.editor);
    await settled(shown.editor, ["Mine: user", "Theirs:", "First by agent"]);

    // Cmd+Z #2: undoes User typing (in tab-1).
    await undoInNote(shown.editor);
    await settled(shown.editor, ["Mine:", "Theirs:", "First by agent"]);

    // Cmd+Z #3: tab-1 history empty -> falls through to useUndo -> core.undoAgentChange(step-1) succeeds!
    await undoInNote(shown.editor);
    await settled(shown.editor, ["Mine:", "Theirs:"]);
    expect(coreUndone).toEqual(["own-1:done"]);
  });

  // protects=when an outside agent added a paragraph while the Note was closed and the User later typed inside that paragraph, undoing both steps and redoing both restores the paragraph and the User's typed words in LIFO order; fails_when=Redo runs editor.redo before core.redoAgentChange or loses the User's typing into the tombstoned paragraph
  test("redoes User typing inside a closed-Note agent paragraph after undoing both steps", async () => {
    let nextId = 0;
    const broadcast = (update: Uint8Array, origin: unknown) => {
      if (origin === "from-client") return;
      send(update);
    };
    server.on("update", broadcast);
    cleanups.push(() => server.off("update", broadcast));
    bridge.applyMindUpdate = async (_mindId, update) => {
      Y.applyUpdate(server, update, "from-client");
      send(update);
    };
    const ownChanges = createOwnChanges(
      {
        read: (_mindId, reader) => reader(server.getXmlFragment(MIND_CONTENT_FIELD)),
        edit: (_mindId, writer, origin) => {
          let out: { value: ReturnType<typeof writer> } | null = null;
          server.transact(() => {
            out = { value: writer(server.getXmlFragment(MIND_CONTENT_FIELD)) };
          }, origin);
          if (!out) throw new Error("Writer did not run.");
          return (out as { value: ReturnType<typeof writer> }).value;
        },
        isLoaded: () => true,
        requireWritable: () => undefined,
      },
      () => `own-${++nextId}`,
    );
    bridge.claimAgentChange = async (step) => ownChanges.claim(step);
    bridge.undoAgentChange = async (step) => ownChanges.undo(step);
    bridge.redoAgentChange = async (step) => ownChanges.redo(step);
    const emitNoteChanged = (step: string) => {
      const payload: AgentNoteChange = {
        mindId: MIND,
        agent: "Claude Code",
        kind: "changed",
        changed: 0,
        added: 1,
        tables: 0,
        step,
      };
      for (const listener of [...bridge.noteChangedListeners]) listener(payload);
    };

    // Agent adds a paragraph with a block id while no tab is open.
    showTabs([]);
    const added = ownChanges.write(MIND, (blocks) => {
      const p = paragraph("补充记录 53：已关联当前笔记。");
      p.setAttribute("id", "block-agent-53");
      blocks.push([p]);
    });
    if (!added.step) throw new Error("Missing agent step.");
    emitNoteChanged(added.step);

    // Tab opens; User types inside the agent's paragraph.
    showTabs(["tab-1"]);
    const shown = await showInTab("tab-1", true);
    await settled(shown.editor, ["Mine:", "Theirs:", "补充记录 53：已关联当前笔记。"]);
    typeIn(shown.editor, "补充记录 53：已关联当前笔记。", " 挖泥船周一返回");
    shown.history.stopCapturing();
    await flushMindUpdates(MIND);
    await settled(shown.editor, [
      "Mine:",
      "Theirs:",
      "补充记录 53：已关联当前笔记。 挖泥船周一返回",
    ]);

    // Undo #1: undoes User's typing; Undo #2: core undoes agent's paragraph.
    await undoInNote(shown.editor);
    await settled(shown.editor, ["Mine:", "Theirs:", "补充记录 53：已关联当前笔记。"]);
    await undoInNote(shown.editor);
    await settled(shown.editor, ["Mine:", "Theirs:"]);

    // Redo #1: core restores agent's paragraph first (LIFO); Redo #2: restores User's typing inside it.
    await redoInNote(shown.editor);
    await settled(shown.editor, ["Mine:", "Theirs:", "补充记录 53：已关联当前笔记。"]);
    await redoInNote(shown.editor);
    await settled(shown.editor, [
      "Mine:",
      "Theirs:",
      "补充记录 53：已关联当前笔记。 挖泥船周一返回",
    ]);
  });
});

/**
 * The window's sends wait, as an update in flight does, until `release` hands them to the core in
 * order: a program's write that lands meanwhile was made without them.
 */
function holdSends(): () => Promise<void> {
  const held: Uint8Array[] = [];
  const through = bridge.applyMindUpdate;
  bridge.applyMindUpdate = async (_mindId, update) => {
    held.push(update);
  };
  return async () => {
    bridge.applyMindUpdate = through;
    for (const update of held.splice(0)) await through(MIND, update);
  };
}

const ownStep = (request: string) => ({ requestId: agentOwnChangeRequestId(MIND), request });

/** The text of each Block the core holds, without its marks. */
const serverLines = (): string[] =>
  server
    .getXmlFragment(MIND_CONTENT_FIELD)
    .toArray()
    .map((block) =>
      block instanceof Y.XmlElement
        ? block
            .toArray()
            .map((child) =>
              child instanceof Y.XmlText
                ? child
                    .toDelta()
                    .map((op: { insert: unknown }) => op.insert)
                    .join("")
                : "",
            )
            .join("")
        : "",
    );

/** A Block of `kind` holding `text` as a program writes it, with the AI-written mark. */
function written(
  kind: string,
  text: string,
  attributes: Record<string, number> = {},
): Y.XmlElement {
  const block = new Y.XmlElement<Record<string, number>>(kind);
  for (const [name, value] of Object.entries(attributes)) block.setAttribute(name, value);
  const words = new Y.XmlText();
  words.insert(0, text, { [GENERATED_MARK]: {} });
  block.insert(0, [words]);
  return block as unknown as Y.XmlElement;
}

const bullets = (texts: readonly string[]): JSONContent => ({
  type: "bulletList",
  content: texts.map((text) => ({ type: "listItem", content: [inParagraph(text)] })),
});

/** A list item holding `text` as a program writes it. */
function writtenItem(text: string): Y.XmlElement {
  const item = new Y.XmlElement("listItem");
  item.insert(0, [written("paragraph", text)]);
  return item;
}

/** Each top-level Block the core holds, as the words of each line in it, without their marks. */
const serverBlocks = (): string[][] => {
  const linesIn = (element: Y.XmlElement): string[] => {
    const texts = element.toArray().filter((child) => child instanceof Y.XmlText);
    if (texts.length > 0) {
      return [
        texts
          .flatMap((text) => text.toDelta().map((op: { insert: unknown }) => op.insert))
          .join(""),
      ];
    }
    return element
      .toArray()
      .flatMap((child) => (child instanceof Y.XmlElement ? linesIn(child) : []));
  };
  return server
    .getXmlFragment(MIND_CONTENT_FIELD)
    .toArray()
    .map((block) => (block instanceof Y.XmlElement ? linesIn(block) : []));
};

describe("typing in a Block a program's write removed before it saw the typing (#4632)", () => {
  // protects=a program's removal made without the User's last keystrokes keeps the paragraph with them, in the window and the core, and one Undo and Redo of the write keep the typing (#4632); fails_when=the typed words are lost, the paragraph comes back twice, or Undo or Redo drops the typing
  test("a removed paragraph the User was typing in is kept with the typing, through Undo and Redo", async () => {
    const shown = await showInTab("tab-1", true);
    const release = holdSends();
    typeIn(shown.editor, "Theirs:", " typed");
    shown.history.stopCapturing();
    fromCore((note) => note.delete(1, 1), ownStep("step-remove"));
    await release();
    await settled(shown.editor, ["Mine:", "Theirs: typed"]);
    expect(serverLines()).toEqual(["Mine:", "Theirs: typed"]);
    expect(shown.editor.commands.undo()).toBe(true);
    await settled(shown.editor, ["Mine:", "Theirs: typed"]);
    expect(shown.editor.commands.redo()).toBe(true);
    await settled(shown.editor, ["Mine:", "Theirs: typed"]);
    expect(serverLines()).toEqual(["Mine:", "Theirs: typed"]);
  });

  // protects=a program's move made without the User's last keystrokes carries them to where the paragraph now stands, once (#4632); fails_when=the typing is lost or the paragraph stands in both places
  test("a moved paragraph the User was typing in takes the typing where it now stands", async () => {
    const shown = await showInTab("tab-1", true);
    const release = holdSends();
    typeIn(shown.editor, "Mine:", " typed");
    shown.history.stopCapturing();
    fromCore((note) => {
      note.delete(0, 1);
      note.push([paragraph("Mine:")]);
    }, ownStep("step-move"));
    await release();
    await settled(shown.editor, ["Theirs:", "Mine: typed"]);
    expect(serverLines()).toEqual(["Theirs:", "Mine: typed"]);
    expect(shown.editor.commands.undo()).toBe(true);
    await settled(shown.editor, ["Mine: typed", "Theirs:"]);
    expect(shown.editor.commands.redo()).toBe(true);
    await settled(shown.editor, ["Theirs:", "Mine: typed"]);
    expect(serverLines()).toEqual(["Theirs:", "Mine: typed"]);
  });

  // protects=words typed after the first keystrokes of the same run reached the core are kept too: Yjs joins a run of keystrokes into one item, so its unsent end is the window's own (#4632); fails_when=the unsent end of a run the core partly has counts as seen and is lost
  test("a removed paragraph keeps the end of a typing run whose start the core already had", async () => {
    const shown = await showInTab("tab-1", true);
    typeIn(shown.editor, "Mine:", " Mos");
    await settled(shown.editor, ["Mine: Mos", "Theirs:"]);
    expect(serverLines()).toEqual(["Mine: Mos", "Theirs:"]);
    const release = holdSends();
    typeIn(shown.editor, "Mine: Mos", "tly so.");
    fromCore((note) => note.delete(0, 1), ownStep("step-run"));
    await release();
    await settled(shown.editor, ["Mine: Mostly so.", "Theirs:"]);
    expect(serverLines()).toEqual(["Mine: Mostly so.", "Theirs:"]);
  });

  // protects=a program's move or a paragraph it turns into a heading, whose added words carry the AI-written mark as a program's always do, is followed: the typing lands there once, without the mark (#4632); fails_when=the marked copy isn't taken for the move and the paragraph shows twice, or the typed words take the AI-written mark
  test.each([
    ["moved paragraph", () => written("paragraph", "Mine:"), "paragraph"],
    ["paragraph made a heading", () => written("heading", "Mine:", { level: 2 }), "heading"],
  ])("a %s whose words carry the AI-written mark takes the typing once", async (_, made, kind) => {
    const shown = await showInTab("tab-1", true);
    const release = holdSends();
    typeIn(shown.editor, "Mine:", " typed");
    fromCore((note) => {
      note.delete(0, 1);
      note.push([made()]);
    }, ownStep("step-marked"));
    await release();
    await settled(shown.editor, ["Theirs:", "Mine: typed"]);
    expect(serverLines()).toEqual(["Theirs:", "Mine: typed"]);
    const last = server.getXmlFragment(MIND_CONTENT_FIELD).get(1) as Y.XmlElement;
    expect(last.nodeName).toBe(kind);
    expect((last.get(0) as Y.XmlText).toDelta()).toEqual([
      { insert: "Mine:", attributes: { [GENERATED_MARK]: {} } },
      { insert: " typed" },
    ]);
  });

  // protects=a move is followed only when exactly one Block the write added has the removed Block's words; otherwise the Block is put back where it was, so a paragraph too many can show but no typed word is lost (#4632); fails_when=the typing lands in one of two copies, in a paragraph whose words changed, or is lost
  test.each([
    ["two Blocks with its words", ["Mine:", "Mine:"], ["Mine: typed", "Theirs:", "Mine:", "Mine:"]],
    [
      "one Block with changed words",
      ["Mine: changed"],
      ["Mine: typed", "Theirs:", "Mine: changed"],
    ],
  ])("a write that adds %s puts the typed paragraph back where it was", async (_, added, lines) => {
    const shown = await showInTab("tab-1", true);
    const release = holdSends();
    typeIn(shown.editor, "Mine:", " typed");
    fromCore((note) => {
      note.delete(0, 1);
      note.push(added.map(paragraph));
    }, ownStep("step-twice"));
    await release();
    await settled(shown.editor, lines);
    expect(serverLines()).toEqual(lines);
  });

  // protects=a Block inside a list or table the write removed, or the list or table itself, comes back with the typing, from the outermost Block removed (#4632); fails_when=a nested Block's typing is lost or the list or table comes back without it
  test.each([
    ["a list item", (note: Y.XmlFragment) => (note.get(1) as Y.XmlElement).delete(1, 1)],
    ["the list around it", (note: Y.XmlFragment) => note.delete(1, 1)],
  ])("typing in %s the write removed is kept", async (_, remove) => {
    serverWith([
      inParagraph("Mine:"),
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [inParagraph("One")] },
          { type: "listItem", content: [inParagraph("Two")] },
        ],
      },
    ]);
    const shown = await showInTab("tab-1", true);
    const release = holdSends();
    typeIn(shown.editor, "Two", " typed");
    fromCore(remove, ownStep("step-nested"));
    await release();
    await settled(shown.editor, ["Mine:", "One", "Two typed"]);
  });

  // protects=a program's move of a list item, or of a list's only item with its list, is followed: the typing lands where the item now stands, once (#4632); fails_when=the item shows twice or the typing is lost
  test.each([
    [
      "a list item moved to the list's end",
      [inParagraph("Mine:"), bullets(["One", "Two", "Three"])],
      (note: Y.XmlFragment) => {
        const list = note.get(1) as Y.XmlElement;
        list.delete(1, 1);
        list.push([writtenItem("Two")]);
      },
      [["Mine:"], ["One", "Three", "Two typed"]],
    ],
    [
      "a list's only item moved with its list",
      [inParagraph("Mine:"), bullets(["One", "Three"]), bullets(["Two"])],
      (note: Y.XmlFragment) => {
        const list = new Y.XmlElement("bulletList");
        list.insert(0, [writtenItem("Two")]);
        note.delete(2, 1);
        note.insert(1, [list]);
      },
      [["Mine:"], ["Two typed"], ["One", "Three"]],
    ],
  ])("%s takes the typing where it now stands", async (_, content, move, blocks) => {
    serverWith(content);
    const shown = await showInTab("tab-1", true);
    const release = holdSends();
    typeIn(shown.editor, "Two", " typed");
    fromCore(move, ownStep("step-list-move"));
    await release();
    await settled(shown.editor, blocks.flat());
    expect(serverBlocks()).toEqual(blocks);
  });

  // protects=a paragraph with a line break isn't followed when moved: it is put back where it was with the typing, and the program's copy stays, so it shows twice but no typed word is lost (#4632); fails_when=the typed words are lost
  test("a moved paragraph with a line break is put back with the typing", async () => {
    serverWith([
      { type: "paragraph", content: [made("First"), { type: "hardBreak" }, made("second")] },
      inParagraph("Theirs:"),
    ]);
    const shown = await showInTab("tab-1", true);
    const release = holdSends();
    typeIn(shown.editor, "Firstsecond", " typed");
    fromCore((note) => {
      const moved = (note.get(0) as Y.XmlElement).clone();
      note.delete(0, 1);
      note.push([moved]);
    }, ownStep("step-break-move"));
    await release();
    await settled(shown.editor, ["Firstsecond typed", "Theirs:", "Firstsecond"]);
  });

  // protects=typing in a table cell is kept when the write removes the table (#4632); fails_when=the cell's typing is lost
  test("typing in a table cell is kept when the write removes the table", async () => {
    serverWith([
      inParagraph("Mine:"),
      {
        type: "table",
        content: ["A", "B"].map((text) => ({
          type: "tableRow",
          content: [{ type: "tableCell", content: [inParagraph(text)] }],
        })),
      },
    ]);
    const shown = await showInTab("tab-1", true);
    const release = holdSends();
    typeIn(shown.editor, "B", " typed");
    fromCore((note) => note.delete(1, 1), ownStep("step-table"));
    await release();
    await settled(shown.editor, ["Mine:", "A", "B typed"]);
  });

  // protects=a Block whose formatting alone changed holds no unseen words: the write's removal stands (#4632); fails_when=a Block the User only made bold comes back
  test("a removed paragraph the User only made bold stays removed", async () => {
    const shown = await showInTab("tab-1", true);
    const release = holdSends();
    const at = linesOf(shown.editor)[0]?.length ?? 0;
    shown.editor.view.dispatch(
      shown.editor.state.tr.addMark(at + 3, at + 9, shown.editor.schema.mark("bold")),
    );
    fromCore((note) => note.delete(1, 1), ownStep("step-bold"));
    await release();
    await settled(shown.editor, ["Mine:"]);
    expect(serverLines()).toEqual(["Mine:"]);
  });

  // protects=two windows: the one that typed keeps the paragraph; the window holding the write's Undo drops it, so its Undo never brings the old paragraph back beside the kept one (#4632); fails_when=the paragraph stands twice after an Undo in either window
  test("in two windows, the typing window keeps the paragraph and the other drops the write's Undo", async () => {
    serverWith(["Mine:", "Theirs:"].map((text) => ({ ...inParagraph(text), attrs: { id: text } })));
    const shown = await showInTab("tab-1", true);
    const other = await anotherWindow();
    const release = holdSends();
    typeIn(other, "Theirs:", " typed");
    fromCore((note) => {
      firstText(note, 0).insert("Mine:".length, " AI");
      note.delete(1, 1);
    }, ownStep("step-two-windows"));
    await release();
    await settled(shown.editor, ["Mine: AI", "Theirs: typed"]);
    await settled(other, ["Mine: AI", "Theirs: typed"]);
    shown.editor.commands.undo();
    await flushMindUpdates(MIND);
    await ticked();
    expect(serverLines().filter((line) => line.startsWith("Theirs:"))).toEqual(["Theirs: typed"]);
    expect(linesOf(other).filter((line) => line.startsWith("Theirs:"))).toEqual(["Theirs: typed"]);
  });
});

describe("Undo of an accepted Block or row Proposal after a later agent Proposal", () => {
  // protects=Undo of an accepted block or table row restores its proposal even after an outside agent proposed deleting it; fails_when=Undo leaves the row accepted or drops a Word tracked change
  test("Undo of an accepted table row restores its insert proposal after a later agent delete proposal", async () => {
    const rowOf = (text: string) => {
      const row = new Y.XmlElement("tableRow");
      const cell = new Y.XmlElement("tableCell");
      cell.push([paragraph(text)]);
      row.push([cell]);
      return row;
    };
    serverWith([
      {
        type: "table",
        content: [
          { type: "tableRow", content: [{ type: "tableCell", content: [inParagraph("North")] }] },
        ],
      },
    ]);
    const shown = await showInTab("tab-1", true);
    const insertProposal = { id: "p-add-row", kind: "insert" as const, request: "req-add" };
    fromCore((note) => {
      recordProposalRequest(server, "req-add", {
        source: "outside-agent",
        agent: "Codex",
        pairingId: "pair-1",
        createdAt: "2026-12-01T09:00:00.000Z",
      });
      const table = note.get(0) as Y.XmlElement;
      const added = rowOf("East");
      table.push([added]);
      setProposal(added, insertProposal);
    });
    await ticked();
    expect(proposalsIn(shown.editor.state.doc).map((each) => each.id)).toEqual(["p-add-row"]);

    resolveProposalsIn(shown.editor, MIND, ["p-add-row"], "accept");
    await flushMindUpdates(MIND);
    await ticked();
    expect(proposalsIn(shown.editor.state.doc)).toEqual([]);

    const deleteProposal = { id: "p-del-row", kind: "delete" as const, request: "req-del" };
    fromCore((note) => {
      recordProposalRequest(server, "req-del", {
        source: "outside-agent",
        agent: "Codex",
        pairingId: "pair-1",
        createdAt: "2026-12-01T09:01:00.000Z",
      });
      const table = note.get(0) as Y.XmlElement;
      const added = table.get(1) as Y.XmlElement;
      setProposal(added, deleteProposal);
    });
    await ticked();
    expect(proposalsIn(shown.editor.state.doc).map((each) => each.id)).toEqual(["p-del-row"]);

    shown.editor.commands.undo();
    await flushMindUpdates(MIND);
    await ticked();
    expect(proposalsIn(shown.editor.state.doc).map((each) => each.id)).toEqual(["p-add-row"]);

    shown.editor.commands.redo();
    await flushMindUpdates(MIND);
    await ticked();
    expect(proposalsIn(shown.editor.state.doc).map((each) => each.id)).toEqual(["p-del-row"]);

    shown.editor.commands.undo();
    await flushMindUpdates(MIND);
    await ticked();
    fromCore((note) => {
      resolveProposals(
        note,
        (ref) => ref.request === "req-add" || ref.request === "req-del",
        "reject",
      );
    });
    await ticked();
    expect(linesOf(shown.editor)).toEqual(["North"]);
    expect(proposalsIn(shown.editor.state.doc)).toEqual([]);
  });

  // protects=Undo restores an accepted Word tracked insertion after a later agent delete proposal, and does not resurrect an already-rejected delete on Redo; fails_when=the Word insertion is lost or a rejected proposal comes back
  test("Undo restores an accepted Word tracked insertion even after a later delete was rejected", async () => {
    const wordProposal = { id: "word:1", kind: "insert" as const, request: "word:1" };
    fromCore((note) => {
      const added = paragraph("Colleague line");
      setProposal(added, wordProposal);
      note.push([added]);
    });
    const shown = await showInTab("tab-1", true);
    expect(proposalsIn(shown.editor.state.doc).map((each) => each.id)).toEqual(["word:1"]);

    resolveProposalsIn(shown.editor, MIND, ["word:1"], "accept");
    await flushMindUpdates(MIND);
    await ticked();

    fromCore((note) => {
      const line = note.get(2) as Y.XmlElement;
      setProposal(line, { id: "p-del-word", kind: "delete", request: "req-del-word" });
    });
    fromCore((note) => {
      resolveProposals(note, (ref) => ref.request === "req-del-word", "reject");
    });
    await ticked();
    expect(proposalsIn(shown.editor.state.doc)).toEqual([]);

    shown.editor.commands.undo();
    await flushMindUpdates(MIND);
    await ticked();
    expect(proposalsIn(shown.editor.state.doc).map((each) => each.id)).toEqual(["word:1"]);

    shown.editor.commands.redo();
    await flushMindUpdates(MIND);
    await ticked();
    expect(proposalsIn(shown.editor.state.doc)).toEqual([]);
  });

  // protects=Undo still leaves another actor's non-proposal attribute intact when both edited the same attribute; fails_when=Undo overwrites a remote heading level
  test("Undo does not overwrite a remote heading level change", async () => {
    serverWith([
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
    ]);
    const shown = await showInTab("tab-1", true);
    shown.editor.commands.setHeading({ level: 2 });
    await flushMindUpdates(MIND);
    await ticked();

    fromCore((note) => {
      (note.get(0) as Y.XmlElement<{ level: number }>).setAttribute("level", 3);
    });
    await ticked();

    shown.editor.commands.undo();
    await flushMindUpdates(MIND);
    await ticked();
    expect(
      (server.getXmlFragment(MIND_CONTENT_FIELD).get(0) as Y.XmlElement).getAttribute("level"),
    ).toBe(3);
  });
});

/**
 * End-to-end renderer tests for early-applying landed Note writes during the closing turn (#4213):
 * drives the real `heard()` -> `applyTurn` -> `applyArrived` path in a real Collaboration editor
 * (no mocked `applyTurn`), verifying the per-turn most-of-your-text hold, single-step Undo folding
 * with full counts across multiple writes, IME update deferral, user typing / Undo mid-turn, and
 * the other-window guard.
 */
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  type AgentPairing,
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  type NoteRequestInput,
  type NoteRequestStart,
  type NoteTurnEvent,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { pendingProposals, recordProposalRequest } from "../../src/shared/proposals";

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "getSelection", { value: () => null });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}
const page = domDocument();
const view = page.defaultView;
if (!view) throw new Error("Expected DOM defaultView");

const claude = { id: "p1", name: "Claude Code", client: "claude-code" } as AgentPairing;
const bridge = {
  turns: [] as ((event: NoteTurnEvent) => void)[],
  on: (event: string, listener: (event: NoteTurnEvent) => void) => {
    if (event === "agents.noteTurn") bridge.turns.push(listener);
    return () => undefined;
  },
  start: {
    kind: "started",
    pairing: claude,
    conversationId: "c1",
    turnId: "t1",
  } as NoteRequestStart,
  askInNote: async (_input: NoteRequestInput) => bridge.start,
  listAgentsToAsk: async () => [claude],
  noteTurnNow: async () => null,
  noteRunningTurns: async () => [],
  noteConversations: async () => [],
  applyAskedChanges: async () => null,
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
Object.assign(globalThis, {
  window: view,
  document: page,
  Node: view.Node,
  Element: view.Element,
  HTMLElement: view.HTMLElement,
  DOMParser: view.DOMParser,
  DocumentFragment: view.DocumentFragment,
  Text: view.Text,
  Range: view.Range,
});
vi.stubGlobal("navigator", { userAgent: "node" });
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 0));
vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
vi.stubGlobal("getComputedStyle", () => ({
  fontStyle: "",
  fontWeight: "",
  fontSize: "",
  fontFamily: "",
}));

const { askInNote, useNoteAsks, writingAsAsked } = await import(
  "../../src/renderer/src/ownAiInNote"
);
const { applyTurnChanges } = await import("../../src/renderer/src/ownAiTurnApply");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { appliedIn, pendingIn, ProposalReview } = await import(
  "../../src/renderer/src/editor/proposalReview"
);
const { AppliedEditLine, appliedLineIn } = await import(
  "../../src/renderer/src/editor/appliedEditLine"
);
const { undoStackOf } = await import("../../src/renderer/src/editor/editorUndo");
const { registerMindEditor } = await import("../../src/renderer/src/editor/openEditors");
const { useAskedChanges } = await import("../../src/renderer/src/askedChanges");
const { applyArrived, undoAppliedChange } = await import("../../src/renderer/src/appliedEdits");

const event = (rest: Partial<NoteTurnEvent>): NoteTurnEvent => ({
  conversationId: "c1",
  mindId: "m1",
  turnId: "t1",
  pairingId: "p1",
  state: "working",
  doing: null,
  startedAt: "2026-11-22T10:00:00.000Z",
  problem: null,
  reply: "",
  citations: [],
  checkDoc: null,
  applied: [],
  waiting: [],
  made: [],
  fresh: false,
  renewed: false,
  quiet: false,
  model: null,
  steps: [],
  documentsFound: 0,
  questions: [],
  mode: null,
  modeNew: false,
  queued: [],
  held: [],
  askedIn: null,
  ...rest,
});

const tell = (each: NoteTurnEvent) => {
  for (const listener of bridge.turns) listener(each);
};
const tellEarly = (each: NoteTurnEvent) => {
  tell(each);
  applyTurnChanges(each, undefined, { early: true });
};
const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const own = (n: number) =>
  `Paragraph ${n} written by the person with several ordinary words in it.`;

function openNote(count: number) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  for (let i = 1; i <= count; i += 1) {
    const p = new Y.XmlElement("paragraph");
    p.setAttribute(BLOCK_ID_ATTRIBUTE, `b${i}`);
    p.insert(0, [new Y.XmlText(own(i))]);
    blocks.insert(blocks.length, [p]);
  }
  const editor = new Editor({
    element: document.createElement("div"),
    injectCSS: false,
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview.configure({
        asked: (_state, request) => writingAsAsked(doc, "m1", request),
      }),
      AppliedEditLine,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  const unregister = registerMindEditor("m1", editor);
  return {
    doc,
    editor,
    done: () => {
      unregister();
      editor.destroy();
    },
  };
}

function writeProposals(
  doc: Y.Doc,
  request: string,
  { adds = [] as string[], strikes = [] as number[] } = {},
) {
  const attr = (id: string, kind: "insert" | "delete") =>
    ({ id, request, kind }) as unknown as string;
  doc.transact(() => {
    recordProposalRequest(doc, request, {
      source: "outside-agent",
      agent: "Claude Code",
      pairingId: "p1",
      createdAt: "2026-11-28T10:00:00.000Z",
      requested: "edit",
      instruction: "update the note",
    });
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    let n = 0;
    for (const at of strikes) {
      for (const child of blocks.toArray()) {
        if (child instanceof Y.XmlElement && child.getAttribute(BLOCK_ID_ATTRIBUTE) === `b${at}`) {
          n += 1;
          child.setAttribute(PROPOSAL_ATTRIBUTE, attr(`${request}-d${n}`, "delete"));
        }
      }
    }
    for (const text of adds) {
      n += 1;
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, `${request}-a${n}`);
      p.setAttribute(PROPOSAL_ATTRIBUTE, attr(`${request}-i${n}`, "insert"));
      p.insert(0, [new Y.XmlText(text)]);
      blocks.push([p]);
    }
  }, "core");
}

const row = (request: string, extra: Partial<{ changed: number; added: number }> = {}) => ({
  mindId: "m1",
  request,
  changed: 0,
  added: 1,
  tables: 0,
  ...extra,
});

let seq = 0;
async function beginTurn(label: string) {
  seq += 1;
  const turnId = `t-${label}-${seq}`;
  const conversationId = `c-${label}-${seq}`;
  bridge.start = { kind: "started", pairing: claude, conversationId, turnId };
  await askInNote("m1", { words: "update", quote: "", selection: null });
  const base = { conversationId, turnId };
  tell(event({ ...base }));
  return base;
}

const paragraphs = (editor: Editor): string[] => {
  const out: string[] = [];
  editor.state.doc.forEach((node) => {
    out.push(node.textContent);
  });
  return out;
};

beforeEach(() => {
  useNoteAsks.setState({
    byConversation: {},
    pendingByPairing: {},
    lastByMind: {},
    endedByTurn: {},
  });
});

describe("Note turn writes apply once at turn end while early apply is off (#4272)", () => {
  // protects=with early apply off, landed-written working events wait for turn end so all writes of a turn apply once in one Undo step (#4272); fails_when=a working landed event applies mid-turn
  test("waits until turn end to apply two pure-addition writes as a single Undo step", async () => {
    const { doc, editor, done } = openNote(3);
    try {
      const base = await beginTurn("turn-end-once");
      writeProposals(doc, "r-end-1", { adds: ["First end-of-turn block."] });
      const a1 = [row("r-end-1")];
      tell(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();

      // Must NOT apply during working while early apply is off (#4272).
      expect(undoStackOf(editor)?.undoStack.length).toBe(0);
      expect(appliedLineIn(editor.state)).toBeNull();
      expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).length).toBeGreaterThan(0);

      writeProposals(doc, "r-end-2", { adds: ["Second end-of-turn block."] });
      const a2 = [...a1, row("r-end-2")];
      tell(event({ ...base, applied: a2, doing: { kind: "landed", what: "written" } }));
      await settle();
      expect(undoStackOf(editor)?.undoStack.length).toBe(0);

      tell(event({ ...base, state: "landed", applied: a2, reply: "Done." }));
      await settle();

      expect(undoStackOf(editor)?.undoStack.length).toBe(1);
      expect(appliedLineIn(editor.state)).toMatchObject({
        kind: "applied",
        blocks: { paragraphs: 2, tables: 0 },
      });
      expect(paragraphs(editor)).toContain("First end-of-turn block.");
      expect(paragraphs(editor)).toContain("Second end-of-turn block.");

      undoStackOf(editor)?.undo();
      await settle();
      expect(paragraphs(editor)).not.toContain("First end-of-turn block.");
      expect(paragraphs(editor)).not.toContain("Second end-of-turn block.");
      expect(paragraphs(editor)).toHaveLength(3);
    } finally {
      done();
    }
  });
});

describe("Unreached early-apply helpers kept for #4213", () => {
  // protects=writes that strike the person's own text wait for turn end so the most-of-your-text hold is judged over the whole turn (#4213); fails_when=a 2-call rewrite (40% + 40%) applies the first half early
  test("holds a two-call rewrite that removes over half of the person's own text instead of applying early", async () => {
    const { doc, editor, done } = openNote(10);
    try {
      const base = await beginTurn("hold");
      writeProposals(doc, "r1", { strikes: [1, 2, 3, 4], adds: ["First half rewritten."] });
      const a1 = [row("r1", { changed: 4, added: 1 })];
      tellEarly(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();

      // Must NOT apply early because it strikes the person's own text.
      expect(undoStackOf(editor)?.undoStack.length).toBe(0);
      expect(appliedLineIn(editor.state)).toBeNull();
      expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).length).toBeGreaterThan(0);

      writeProposals(doc, "r2", { strikes: [5, 6, 7, 8], adds: ["Second half rewritten."] });
      const a2 = [...a1, row("r2", { changed: 4, added: 1 })];
      tellEarly(event({ ...base, applied: a2, doing: { kind: "landed", what: "written" } }));
      await settle();
      expect(undoStackOf(editor)?.undoStack.length).toBe(0);

      // Turn ends: both writes are judged together (80% > 50%) and held as review cards; all 10 user paragraphs stay intact.
      tell(event({ ...base, state: "landed", applied: a2, reply: "Done." }));
      await settle();

      expect(useAskedChanges.getState().outcomes[base.turnId]?.m1).toBe("held");
      expect(pendingIn(editor.state).length).toBeGreaterThan(0);
      expect(appliedIn(editor.state)).toHaveLength(0);
      expect(undoStackOf(editor)?.undoStack.length).toBe(0);
      expect(paragraphs(editor).filter((t) => t.startsWith("Paragraph "))).toHaveLength(10);
    } finally {
      done();
    }
  });

  // protects=two pure-addition writes in one turn fold into one Undo step with the full count on the applied-edit line (#4213); fails_when=two writes leave two Undo steps or show only the second write's count
  test("folds two pure-addition writes in one turn into a single Undo step with cumulative count", async () => {
    const { doc, editor, done } = openNote(3);
    try {
      const base = await beginTurn("fold");
      writeProposals(doc, "r1", { adds: ["AI paragraph one."] });
      const a1 = [row("r1")];
      tellEarly(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();

      expect(undoStackOf(editor)?.undoStack.length).toBe(1);
      expect(appliedLineIn(editor.state)).toMatchObject({
        kind: "applied",
        blocks: { paragraphs: 1, tables: 0 },
      });

      writeProposals(doc, "r2", { adds: ["AI paragraph two."] });
      const a2 = [...a1, row("r2")];
      tellEarly(event({ ...base, applied: a2, doing: { kind: "landed", what: "written" } }));
      await settle();

      expect(undoStackOf(editor)?.undoStack.length).toBe(1);
      expect(appliedLineIn(editor.state)).toMatchObject({
        kind: "applied",
        blocks: { paragraphs: 2, tables: 0 },
      });

      tell(event({ ...base, state: "landed", applied: a2, reply: "Done." }));
      await settle();

      expect(undoStackOf(editor)?.undoStack.length).toBe(1);
      expect(paragraphs(editor)).toContain("AI paragraph one.");
      expect(paragraphs(editor)).toContain("AI paragraph two.");

      // Pressing Cmd+Z once removes BOTH writes in a single step.
      undoStackOf(editor)?.undo();
      await settle();
      expect(paragraphs(editor)).not.toContain("AI paragraph one.");
      expect(paragraphs(editor)).not.toContain("AI paragraph two.");
      expect(paragraphs(editor)).toHaveLength(3);
    } finally {
      done();
    }
  });

  // protects=the applied-edit line's Undo button undoes both folded writes of one turn in one action (#4213); fails_when=line Undo leaves the first write behind
  test("undoes both folded writes of a turn via undoAppliedChange", async () => {
    const { doc, editor, done } = openNote(2);
    try {
      const base = await beginTurn("line-undo");
      writeProposals(doc, "r1", { adds: ["First added."] });
      const a1 = [row("r1")];
      tellEarly(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();
      writeProposals(doc, "r2", { adds: ["Second added."] });
      const a2 = [...a1, row("r2")];
      tellEarly(event({ ...base, applied: a2, doing: { kind: "landed", what: "written" } }));
      await settle();
      tell(event({ ...base, state: "landed", applied: a2, reply: "Done." }));
      await settle();

      const undone = await undoAppliedChange(editor, "m1", doc);
      await settle();
      expect(undone).toBe(true);
      expect(paragraphs(editor)).not.toContain("First added.");
      expect(paragraphs(editor)).not.toContain("Second added.");
      expect(paragraphs(editor)).toHaveLength(2);
    } finally {
      done();
    }
  });

  // protects=when landed-written arrives before the Yjs update reaches the editor (IME deferral), the request is not marked applied and still applies at turn end (#4213); fails_when=proposals stay stuck unapplied at turn end
  test("defers early apply cleanly when proposals have not arrived in the editor yet (IME deferral)", async () => {
    const { doc, editor, done } = openNote(3);
    try {
      const base = await beginTurn("ime");
      const a1 = [row("r-ime")];
      // Landed event arrives BEFORE writeProposals reaches the local Y.Doc.
      tellEarly(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();
      expect(undoStackOf(editor)?.undoStack.length).toBe(0);

      // Update arrives later while the turn is still running, then the turn ends.
      writeProposals(doc, "r-ime", { adds: ["Arrived after IME."] });
      await settle();
      tell(event({ ...base, state: "landed", applied: a1, reply: "Done." }));
      await settle();

      expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toHaveLength(0);
      expect(pendingIn(editor.state)).toHaveLength(0);
      expect(paragraphs(editor)).toContain("Arrived after IME.");
      expect(undoStackOf(editor)?.undoStack.length).toBe(1);
      expect(appliedLineIn(editor.state)?.kind).toBe("applied");
    } finally {
      done();
    }
  });

  // protects=typing or undoing during the closing turn is preserved: an undone early write is not re-applied and a later write does not fold over user typing (#4213); fails_when=turn end re-applies an undone write or folds user typing into an AI Undo step
  test("preserves user typing and Cmd+Z during the closing turn", async () => {
    const { doc, editor, done } = openNote(2);
    try {
      const base = await beginTurn("undo-mid");
      writeProposals(doc, "r-u1", { adds: ["Early paragraph."] });
      const a1 = [row("r-u1")];
      tellEarly(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();
      expect(paragraphs(editor)).toContain("Early paragraph.");

      // User presses Cmd+Z during the closing turn -> must stay undone at turn end.
      undoStackOf(editor)?.undo();
      await settle();
      expect(paragraphs(editor)).not.toContain("Early paragraph.");

      tell(event({ ...base, state: "landed", applied: a1, reply: "Done." }));
      await settle();
      expect(paragraphs(editor)).not.toContain("Early paragraph.");

      // Second turn: write 1 lands, user types, then write 2 lands -> user typing stays its own Undo step.
      const base2 = await beginTurn("type-between");
      writeProposals(doc, "r-t1", { adds: ["First AI block."] });
      const b1 = [row("r-t1")];
      tellEarly(event({ ...base2, applied: b1, doing: { kind: "landed", what: "written" } }));
      await settle();
      editor.commands.insertContentAt(1 + own(1).length, " TYPED");
      await settle();
      writeProposals(doc, "r-t2", { adds: ["Second AI block."] });
      const b2 = [...b1, row("r-t2")];
      tellEarly(event({ ...base2, applied: b2, doing: { kind: "landed", what: "written" } }));
      await settle();
      tell(event({ ...base2, state: "landed", applied: b2, reply: "Done." }));
      await settle();

      // 3 distinct Undo steps: r-t2, user typing, r-t1.
      expect(undoStackOf(editor)?.undoStack.length).toBe(3);
      undoStackOf(editor)?.undo();
      await settle();
      expect(paragraphs(editor)).not.toContain("Second AI block.");
      expect(paragraphs(editor)[0]).toContain("TYPED");
      expect(paragraphs(editor)).toContain("First AI block.");
    } finally {
      done();
    }
  });

  // protects=undoing then redoing write 1 before write 2 lands still folds both writes into one Undo step (#4213); fails_when=fold splices a stale pre-redo UndoStep, leaving two steps where the second Cmd+Z does nothing
  test("folds write 2 into the redone Undo step after Cmd+Z then Cmd+Shift+Z of write 1", async () => {
    const { doc, editor, done } = openNote(2);
    try {
      const base = await beginTurn("redo-fold");
      writeProposals(doc, "r-rf1", { adds: ["First after redo."] });
      const a1 = [row("r-rf1")];
      tellEarly(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();
      expect(undoStackOf(editor)?.undoStack.length).toBe(1);

      // Cmd+Z then Cmd+Shift+Z replaces the UndoStep instance on the Yjs undo stack.
      undoStackOf(editor)?.undo();
      await settle();
      expect(paragraphs(editor)).not.toContain("First after redo.");
      undoStackOf(editor)?.redo();
      await settle();
      expect(paragraphs(editor)).toContain("First after redo.");

      writeProposals(doc, "r-rf2", { adds: ["Second after redo."] });
      const a2 = [...a1, row("r-rf2")];
      tellEarly(event({ ...base, applied: a2, doing: { kind: "landed", what: "written" } }));
      await settle();
      tell(event({ ...base, state: "landed", applied: a2, reply: "Done." }));
      await settle();

      expect(undoStackOf(editor)?.undoStack.length).toBe(1);
      expect(paragraphs(editor)).toContain("First after redo.");
      expect(paragraphs(editor)).toContain("Second after redo.");

      // One Cmd+Z removes BOTH writes cleanly.
      undoStackOf(editor)?.undo();
      await settle();
      expect(paragraphs(editor)).not.toContain("First after redo.");
      expect(paragraphs(editor)).not.toContain("Second after redo.");
      expect(paragraphs(editor)).toHaveLength(2);
    } finally {
      done();
    }
  });

  // protects=turn folding checks turn id and never folds across turns or non-foldable assistant rewrites like Use all (#4213); fails_when=turn 2 folds into turn 1 or Use all folds into its earlier write
  test("never folds a second turn's write into an earlier turn or folds non-foldable assistant rewrites", async () => {
    const { doc, editor, done } = openNote(2);
    try {
      // Turn 1: two writes folded into 1 Undo step.
      const t1 = await beginTurn("turn-one");
      writeProposals(doc, "r-t1-a", { adds: ["Turn 1 write A."] });
      const a1 = [row("r-t1-a")];
      tellEarly(event({ ...t1, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();
      writeProposals(doc, "r-t1-b", { adds: ["Turn 1 write B."] });
      const a2 = [...a1, row("r-t1-b")];
      tellEarly(event({ ...t1, applied: a2, doing: { kind: "landed", what: "written" } }));
      await settle();
      tell(event({ ...t1, state: "landed", applied: a2, reply: "Done 1." }));
      await settle();
      expect(undoStackOf(editor)?.undoStack.length).toBe(1);

      // Turn 2: a separate turn's write must NOT fold into Turn 1's step.
      const t2 = await beginTurn("turn-two");
      writeProposals(doc, "r-t2-a", { adds: ["Turn 2 write A."] });
      const b1 = [row("r-t2-a")];
      tellEarly(event({ ...t2, applied: b1, doing: { kind: "landed", what: "written" } }));
      await settle();
      tell(event({ ...t2, state: "landed", applied: b1, reply: "Done 2." }));
      await settle();
      expect(undoStackOf(editor)?.undoStack.length).toBe(2);

      // One Cmd+Z removes ONLY Turn 2, preserving Turn 1's two writes.
      undoStackOf(editor)?.undo();
      await settle();
      expect(paragraphs(editor)).not.toContain("Turn 2 write A.");
      expect(paragraphs(editor)).toContain("Turn 1 write A.");
      expect(paragraphs(editor)).toContain("Turn 1 write B.");

      // Direct non-foldable applyArrived with the same turn id (assistant "Use all") keeps 2 separate steps.
      writeProposals(doc, "r-asst-1", { adds: ["From 2 docs."] });
      applyArrived(
        editor,
        "m1",
        new Set(["r-asst-1"]),
        { created: false, changed: 0, wrote: 1, tables: 0 },
        { turn: "ans-shared" },
      );
      const beforeUseAll = undoStackOf(editor)?.undoStack.length ?? 0;
      writeProposals(doc, "r-asst-2", { adds: ["From all 7 docs."] });
      applyArrived(
        editor,
        "m1",
        new Set(["r-asst-2"]),
        { created: false, changed: 0, wrote: 1, tables: 0 },
        { turn: "ans-shared" },
      );
      expect(undoStackOf(editor)?.undoStack.length).toBe(beforeUseAll + 1);
    } finally {
      done();
    }
  });

  // protects=a write that strikes even one word inside a person's paragraph waits for turn end rather than applying early (#4213); fails_when=removesOwnText only checks whole-block deletes and applies an inline word edit early
  test("waits for turn end when a write strikes a single word inside a person's paragraph", async () => {
    const { doc, editor, done } = openNote(2);
    try {
      const base = await beginTurn("inline-strike");
      doc.transact(() => {
        recordProposalRequest(doc, "r-word", {
          source: "outside-agent",
          agent: "Claude Code",
          pairingId: "p1",
          createdAt: "2026-11-28T10:00:00.000Z",
          requested: "edit",
          instruction: "tighten wording",
        });
        const firstBlock = doc.getXmlFragment(MIND_CONTENT_FIELD).get(0);
        if (!(firstBlock instanceof Y.XmlElement)) throw new Error("Expected paragraph");
        const textNode = firstBlock.get(0);
        if (!(textNode instanceof Y.XmlText)) throw new Error("Expected XmlText");
        // Strike one word ("ordinary") inline and insert "simple" beside it.
        const current = textNode.toString();
        const at = current.indexOf("ordinary");
        expect(at).toBeGreaterThan(0);
        textNode.format(at, "ordinary".length, {
          [PROPOSAL_DELETE_MARK]: { id: "c-word-1", request: "r-word", kind: "delete" },
        });
        textNode.insert(at + "ordinary".length, "simple", {
          [PROPOSAL_INSERT_MARK]: { id: "c-word-1", request: "r-word", kind: "insert" },
        });
      }, "core");

      const a1 = [row("r-word", { changed: 1, added: 0 })];
      tellEarly(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();

      // Must NOT apply early because it strikes one of the person's own words.
      expect(undoStackOf(editor)?.undoStack.length).toBe(0);
      expect(appliedLineIn(editor.state)).toBeNull();
      expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).length).toBeGreaterThan(0);

      // Once the turn ends, the small inline edit (well under 50%) applies cleanly.
      tell(event({ ...base, state: "landed", applied: a1, reply: "Done." }));
      await settle();
      expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toHaveLength(0);
      expect(undoStackOf(editor)?.undoStack.length).toBe(1);
      expect(paragraphs(editor)[0]).toContain("simple");
      expect(paragraphs(editor)[0]).not.toContain("ordinary");
    } finally {
      done();
    }
  });

  // protects=when another window edits one of the person's Blocks between two writes of the same turn, write 2 does not fold over the stale snapshot and persisted Undo after reopen preserves the other window's edit (#4213); fails_when=the fold diffs from a pre-edit snapshot and reopened Undo removes the person's edit from the other window
  test("does not fold across an intervening edit from another window and preserves that edit on Undo after reopen", async () => {
    const win1 = openNote(2);
    const doc2 = new Y.Doc();
    Y.applyUpdate(doc2, Y.encodeStateAsUpdate(win1.doc));
    const forward12 = (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote-win2") Y.applyUpdate(doc2, update, "remote-win1");
    };
    const forward21 = (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote-win1") Y.applyUpdate(win1.doc, update, "remote-win2");
    };
    win1.doc.on("update", forward12);
    doc2.on("update", forward21);

    let reopenedEditor: Editor | null = null;
    let unregisterReopened: (() => void) | null = null;
    try {
      const base = await beginTurn("two-window-edit");

      // Write 1 lands and applies early in Window 1.
      writeProposals(win1.doc, "r-2w-1", { adds: ["First AI paragraph."] });
      const a1 = [row("r-2w-1")];
      tellEarly(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();
      expect(undoStackOf(win1.editor)?.undoStack.length).toBe(1);
      expect(paragraphs(win1.editor)).toContain("First AI paragraph.");

      // Window 2 edits one of the person's own Blocks (b1) between write 1 and write 2.
      doc2.transact(() => {
        const b1 = doc2.getXmlFragment(MIND_CONTENT_FIELD).get(0);
        if (!(b1 instanceof Y.XmlElement)) throw new Error("Expected b1");
        const text = b1.get(0);
        if (!(text instanceof Y.XmlText)) throw new Error("Expected XmlText");
        text.insert(text.length, " Edited in window 2.");
      }, "win2-local");
      await settle();
      expect(paragraphs(win1.editor)[0]).toContain("Edited in window 2.");
      // Local Undo stack in Window 1 did not change from the remote edit.
      expect(undoStackOf(win1.editor)?.undoStack.length).toBe(1);

      // Write 2 lands in the same turn: must NOT fold across the intervening remote edit.
      writeProposals(win1.doc, "r-2w-2", { adds: ["Second AI paragraph."] });
      const a2 = [...a1, row("r-2w-2")];
      tellEarly(event({ ...base, applied: a2, doing: { kind: "landed", what: "written" } }));
      await settle();
      tell(event({ ...base, state: "landed", applied: a2, reply: "Done." }));
      await settle();

      expect(undoStackOf(win1.editor)?.undoStack.length).toBe(2);
      expect(paragraphs(win1.editor)).toContain("First AI paragraph.");
      expect(paragraphs(win1.editor)).toContain("Second AI paragraph.");
      expect(paragraphs(win1.editor)[0]).toContain("Edited in window 2.");

      // Reopen the Note in a fresh Y.Doc + Editor (no live Undo stack -> persisted block-level Undo).
      const savedBytes = Y.encodeStateAsUpdate(win1.doc);
      win1.doc.off("update", forward12);
      doc2.off("update", forward21);
      win1.done();
      doc2.destroy();

      const reopenedDoc = new Y.Doc();
      Y.applyUpdate(reopenedDoc, savedBytes);
      reopenedEditor = new Editor({
        element: document.createElement("div"),
        injectCSS: false,
        extensions: [
          ...noteExtensions(),
          Collaboration.configure({ document: reopenedDoc, field: MIND_CONTENT_FIELD }),
          ProposalReview.configure({
            asked: (_state, request) => writingAsAsked(reopenedDoc, "m1", request),
          }),
          AppliedEditLine,
        ],
      });
      reopenedEditor.view.updateState(
        reopenedEditor.state.reconfigure({ plugins: reopenedEditor.extensionManager.plugins }),
      );
      unregisterReopened = registerMindEditor("m1", reopenedEditor);

      const undone = await undoAppliedChange(reopenedEditor, "m1", reopenedDoc);
      await settle();
      expect(undone).toBe(true);
      expect(paragraphs(reopenedEditor)).not.toContain("Second AI paragraph.");
      expect(paragraphs(reopenedEditor)[0]).toContain("Edited in window 2.");
    } finally {
      win1.doc.off("update", forward12);
      doc2.off("update", forward21);
      unregisterReopened?.();
      reopenedEditor?.destroy();
      if (!win1.editor.isDestroyed) win1.done();
      doc2.destroy();
    }
  });
});

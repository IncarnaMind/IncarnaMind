/**
 * End-to-end renderer tests for applying a Note turn's writes once at turn end (#4253, #4272):
 * drives the real `heard()` -> `applyTurnChanges` -> `applyTurn` -> `applyArrived` path in a real
 * Collaboration editor (no mocked `applyTurn`), verifying single-step Undo across multiple writes,
 * the applied-edit line's live-only count, the most-of-your-text hold, inline edits, user typing
 * while a turn runs, and separation across turns and assistant rewrites.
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
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { appliedIn, applyingIn, pendingIn, ProposalReview, resolveInEditor } = await import(
  "../../src/renderer/src/editor/proposalReview"
);
const { AppliedEditLine, appliedLineIn } = await import(
  "../../src/renderer/src/editor/appliedEditLine"
);
const { undoStackOf } = await import("../../src/renderer/src/editor/editorUndo");
const { registerMindEditor } = await import("../../src/renderer/src/editor/openEditors");
const { applyTurn, useAskedChanges } = await import("../../src/renderer/src/askedChanges");
const { registerTurnApplier } = await import("../../src/renderer/src/ownAiTurnApply");
registerTurnApplier(applyTurn);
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
  laterOnly: false,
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

describe("Note turn writes apply once at turn end (#4253, #4272)", () => {
  // protects=two writes in one turn wait for turn end and apply together in one Undo step with the full count on the applied-edit line (#4253, #4272); fails_when=a working landed event applies mid-turn or leaves two Undo steps
  test("waits until turn end to apply two pure-addition writes as a single Undo step", async () => {
    const { doc, editor, done } = openNote(3);
    try {
      const base = await beginTurn("turn-end-once");
      writeProposals(doc, "r-end-1", { adds: ["First end-of-turn block."] });
      const a1 = [row("r-end-1")];
      tell(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();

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

  // protects=the applied-edit line's Undo action undoes both writes of one turn in a single action (#4253); fails_when=line Undo leaves the first write behind
  test("undoes both writes of a turn via undoAppliedChange", async () => {
    const { doc, editor, done } = openNote(2);
    try {
      const base = await beginTurn("line-undo");
      writeProposals(doc, "r1", { adds: ["First added."] });
      const a1 = [row("r1")];
      tell(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();
      writeProposals(doc, "r2", { adds: ["Second added."] });
      const a2 = [...a1, row("r2")];
      tell(event({ ...base, applied: a2, doing: { kind: "landed", what: "written" } }));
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

  // protects=writes that strike the person's own text wait for turn end so the most-of-your-text hold is judged over the whole turn (#4213, #4253); fails_when=a two-call rewrite removing 80% of the person's text applies instead of holding as review cards
  test("holds a two-call rewrite that removes over half of the person's own text at turn end", async () => {
    const { doc, editor, done } = openNote(10);
    try {
      const base = await beginTurn("hold");
      writeProposals(doc, "r1", { strikes: [1, 2, 3, 4], adds: ["First half rewritten."] });
      const a1 = [row("r1", { changed: 4, added: 1 })];
      tell(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();

      expect(undoStackOf(editor)?.undoStack.length).toBe(0);
      expect(appliedLineIn(editor.state)).toBeNull();
      expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).length).toBeGreaterThan(0);

      writeProposals(doc, "r2", { strikes: [5, 6, 7, 8], adds: ["Second half rewritten."] });
      const a2 = [...a1, row("r2", { changed: 4, added: 1 })];
      tell(event({ ...base, applied: a2, doing: { kind: "landed", what: "written" } }));
      await settle();
      expect(undoStackOf(editor)?.undoStack.length).toBe(0);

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

  // protects=a small inline word edit waits for turn end and applies cleanly when under half the person's text (#4253); fails_when=inline edits apply early or stay pending at turn end
  test("applies a small inline word edit cleanly at turn end", async () => {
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
      tell(event({ ...base, applied: a1, doing: { kind: "landed", what: "written" } }));
      await settle();

      expect(undoStackOf(editor)?.undoStack.length).toBe(0);
      expect(appliedLineIn(editor.state)).toBeNull();
      expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).length).toBeGreaterThan(0);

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

  // protects=each turn gets its own Undo step and separate assistant rewrites (Use all) never merge into one step (#4253); fails_when=turn 2 merges into turn 1 or Use all merges into its earlier write
  test("never folds a second turn's write into an earlier turn or folds assistant rewrites", async () => {
    const { doc, editor, done } = openNote(2);
    try {
      const t1 = await beginTurn("turn-one");
      writeProposals(doc, "r-t1-a", { adds: ["Turn 1 write A."] });
      writeProposals(doc, "r-t1-b", { adds: ["Turn 1 write B."] });
      const a2 = [row("r-t1-a"), row("r-t1-b")];
      tell(event({ ...t1, state: "landed", applied: a2, reply: "Done 1." }));
      await settle();
      expect(undoStackOf(editor)?.undoStack.length).toBe(1);

      const t2 = await beginTurn("turn-two");
      writeProposals(doc, "r-t2-a", { adds: ["Turn 2 write A."] });
      const b1 = [row("r-t2-a")];
      tell(event({ ...t2, state: "landed", applied: b1, reply: "Done 2." }));
      await settle();
      expect(undoStackOf(editor)?.undoStack.length).toBe(2);

      undoStackOf(editor)?.undo();
      await settle();
      expect(paragraphs(editor)).not.toContain("Turn 2 write A.");
      expect(paragraphs(editor)).toContain("Turn 1 write A.");
      expect(paragraphs(editor)).toContain("Turn 1 write B.");

      writeProposals(doc, "r-asst-1", { adds: ["From 2 docs."] });
      applyArrived(
        editor,
        "m1",
        new Set(["r-asst-1"]),
        { changed: 0, wrote: 1, tables: 0 },
        { turn: "ans-shared" },
      );
      const beforeUseAll = undoStackOf(editor)?.undoStack.length ?? 0;
      writeProposals(doc, "r-asst-2", { adds: ["From all 7 docs."] });
      applyArrived(
        editor,
        "m1",
        new Set(["r-asst-2"]),
        { changed: 0, wrote: 1, tables: 0 },
        { turn: "ans-shared" },
      );
      expect(undoStackOf(editor)?.undoStack.length).toBe(beforeUseAll + 1);
    } finally {
      done();
    }
  });

  // protects=when one write of a turn is already resolved before turn end, the applied-edit line counts only the live request that actually applied so Undo never promises more than it takes back (#4253); fails_when=the line reports paragraphs: 2 while only 1 write applied and Undo only removes 1
  test("counts and undoes only the live write when an earlier write was resolved before turn end (#4253)", async () => {
    const { doc, editor, done } = openNote(2);
    try {
      const base = await beginTurn("live-only-count");
      writeProposals(doc, "r-gone", { adds: ["Already resolved before turn end."] });
      writeProposals(doc, "r-live", { adds: ["Still pending at turn end."] });

      // Simulate r-gone being resolved (accepted) out of band before the turn finishes.
      doc.transact(() => {
        const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
        for (const child of blocks.toArray()) {
          if (
            child instanceof Y.XmlElement &&
            child.getAttribute(BLOCK_ID_ATTRIBUTE) === "r-gone-a1"
          ) {
            child.removeAttribute(PROPOSAL_ATTRIBUTE);
          }
        }
      }, "resolved-earlier");
      await settle();

      const both = [row("r-gone"), row("r-live")];
      tell(event({ ...base, state: "landed", applied: both, reply: "Done." }));
      await settle();

      expect(undoStackOf(editor)?.undoStack.length).toBe(1);
      expect(appliedLineIn(editor.state)).toMatchObject({
        kind: "applied",
        blocks: { paragraphs: 1, tables: 0 },
      });

      const undone = await undoAppliedChange(editor, "m1", doc);
      await settle();
      expect(undone).toBe(true);
      expect(paragraphs(editor)).not.toContain("Still pending at turn end.");
      expect(paragraphs(editor)).toContain("Already resolved before turn end.");
    } finally {
      done();
    }
  });

  // protects=when the person types between two writes of a running turn, both writes wait for turn end and apply together after the typing in one Undo step, so Undo takes back both writes while keeping the person's typing (#4253); fails_when=user typing splits or is swallowed by the turn's Undo step
  test("preserves user typing between writes while applying the turn's writes together at turn end (#4253)", async () => {
    const { doc, editor, done } = openNote(2);
    try {
      const base = await beginTurn("type-between-writes");
      writeProposals(doc, "r-t1", { adds: ["First AI block."] });
      const b1 = [row("r-t1")];
      tell(event({ ...base, applied: b1, doing: { kind: "landed", what: "written" } }));
      await settle();

      editor.commands.insertContentAt(1 + own(1).length, " TYPED");
      await settle();

      writeProposals(doc, "r-t2", { adds: ["Second AI block."] });
      const b2 = [...b1, row("r-t2")];
      tell(event({ ...base, applied: b2, doing: { kind: "landed", what: "written" } }));
      await settle();

      tell(event({ ...base, state: "landed", applied: b2, reply: "Done." }));
      await settle();

      expect(appliedLineIn(editor.state)).toMatchObject({
        kind: "applied",
        blocks: { paragraphs: 2, tables: 0 },
      });
      expect(paragraphs(editor)[0]).toContain("TYPED");
      expect(paragraphs(editor)).toContain("First AI block.");
      expect(paragraphs(editor)).toContain("Second AI block.");

      // One Cmd+Z removes BOTH AI writes while keeping the person's typing intact.
      undoStackOf(editor)?.undo();
      await settle();
      expect(paragraphs(editor)).not.toContain("First AI block.");
      expect(paragraphs(editor)).not.toContain("Second AI block.");
      expect(paragraphs(editor)[0]).toContain("TYPED");
    } finally {
      done();
    }
  });

  // protects=#4894: when the User deletes a changed block while a turn still runs, turn end clears the "being written" mark for every request the turn asked for (not only those still in the note), so undoing the application and the deletion restores the block waiting for a decision with its Accept and Reject controls
  test("restores Accept and Reject when Undo brings back a changed block deleted before turn end (#4894)", async () => {
    const deleteBlock = (editor: Editor, text: string) => {
      let from = -1;
      let to = -1;
      editor.state.doc.descendants((node, pos) => {
        if (from >= 0 || !node.isTextblock || node.textContent !== text) return from < 0;
        from = pos;
        to = pos + node.nodeSize;
        return false;
      });
      if (from < 0) throw new Error(`Block "${text}" not found`);
      editor.view.dispatch(editor.state.tr.delete(from, to));
    };

    // Case 1: two writes in one turn; User deletes the first while running, turn ends applying the second, then User undoes application + deletion.
    {
      const { doc, editor, done } = openNote(2);
      try {
        const base = await beginTurn("undo-deleted-two");
        writeProposals(doc, "r-del", { adds: ["Deleted while running."] });
        writeProposals(doc, "r-keep", { adds: ["Kept until turn end."] });
        const both = [row("r-del"), row("r-keep")];
        tell(event({ ...base, applied: both, doing: { kind: "landed", what: "written" } }));
        await settle();

        expect(applyingIn(editor.state).has("r-del")).toBe(true);
        expect(applyingIn(editor.state).has("r-keep")).toBe(true);

        deleteBlock(editor, "Deleted while running.");
        undoStackOf(editor)?.stopCapturing();
        await settle();
        expect(paragraphs(editor)).not.toContain("Deleted while running.");

        tell(event({ ...base, state: "landed", applied: both, reply: "Done." }));
        await settle();
        expect(appliedLineIn(editor.state)).toMatchObject({
          kind: "applied",
          blocks: { paragraphs: 1, tables: 0 },
        });
        expect(paragraphs(editor)).toContain("Kept until turn end.");

        // Undo 1: undoes applying r-keep.
        undoStackOf(editor)?.undo();
        await settle();
        expect(paragraphs(editor)).not.toContain("Kept until turn end.");

        // Undo 2: undoes deleting r-del; restored block must wait for a decision with Accept and Reject.
        undoStackOf(editor)?.undo();
        await settle();
        expect(paragraphs(editor)).toContain("Deleted while running.");
        expect(applyingIn(editor.state).has("r-del")).toBe(false);
        expect(appliedIn(editor.state).some((p) => p.request === "r-del")).toBe(false);
        const restored = pendingIn(editor.state).find((p) => p.request === "r-del");
        expect(restored).toBeDefined();
        if (restored) {
          resolveInEditor(editor, new Set([restored.id]), "accept");
          expect(pendingIn(editor.state).some((p) => p.request === "r-del")).toBe(false);
          expect(paragraphs(editor)).toContain("Deleted while running.");
        }
      } finally {
        done();
      }
    }

    // Case 2: one write in a turn; User deletes it before turn end (requests.size === 0 at turn end), then undoes the deletion.
    {
      const { doc, editor, done } = openNote(2);
      try {
        const base = await beginTurn("undo-deleted-one");
        writeProposals(doc, "r-only", { adds: ["Only block deleted while running."] });
        const one = [row("r-only")];
        tell(event({ ...base, applied: one, doing: { kind: "landed", what: "written" } }));
        await settle();

        expect(applyingIn(editor.state).has("r-only")).toBe(true);
        deleteBlock(editor, "Only block deleted while running.");
        undoStackOf(editor)?.stopCapturing();
        await settle();

        tell(event({ ...base, state: "landed", applied: one, reply: "Done." }));
        await settle();

        undoStackOf(editor)?.undo();
        await settle();
        expect(paragraphs(editor)).toContain("Only block deleted while running.");
        expect(applyingIn(editor.state).has("r-only")).toBe(false);
        expect(appliedIn(editor.state).some((p) => p.request === "r-only")).toBe(false);
        expect(pendingIn(editor.state).some((p) => p.request === "r-only")).toBe(true);
      } finally {
        done();
      }
    }
  });

  test("applies a table replacing an empty Note synchronously at turn end without leaving a trailing blank line", async () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const blank = new Y.XmlElement("paragraph");
    blank.setAttribute(BLOCK_ID_ATTRIBUTE, "b-empty");
    blocks.insert(0, [blank]);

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
    try {
      const base = await beginTurn("table-empty-note");
      const table = new Y.XmlElement("table");
      table.setAttribute(BLOCK_ID_ATTRIBUTE, "b-table");
      table.setAttribute(PROPOSAL_ATTRIBUTE, {
        id: "p-tbl",
        request: "r-tbl",
        kind: "insert",
      } as unknown as string);
      const makeRow = (cellTag: string, values: readonly string[]) => {
        const tr = new Y.XmlElement("tableRow");
        for (const text of values) {
          const cell = new Y.XmlElement(cellTag);
          const p = new Y.XmlElement("paragraph");
          p.insert(0, [new Y.XmlText(text)]);
          cell.insert(0, [p]);
          tr.insert(tr.length, [cell]);
        }
        return tr;
      };
      table.insert(0, [
        makeRow("tableHeader", ["Quarter", "Revenue"]),
        makeRow("tableCell", ["Q1", "341.5"]),
        makeRow("tableCell", ["Q2", "378.8"]),
        makeRow("tableCell", ["Q3", "389.0"]),
      ]);
      doc.transact(() => {
        recordProposalRequest(doc, "r-tbl", {
          source: "outside-agent",
          agent: "Claude Code",
          pairingId: "p1",
          createdAt: "2026-11-28T10:00:00.000Z",
          requested: "edit",
          instruction: "rewrite the table",
        });
        blocks.insert(0, [table]);
        blank.setAttribute(PROPOSAL_ATTRIBUTE, {
          id: "p-tbl",
          request: "r-tbl",
          kind: "delete",
        } as unknown as string);
      }, "core");

      const expected = "Quarter\nRevenue\nQ1\n341.5\nQ2\n378.8\nQ3\n389.0";
      expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n", "￼")).toBe(
        `${expected}\n`,
      );

      // Immediately after the turn lands (with no async wait), the delete-marked blank paragraph
      // must already be removed so no trailing newline vanishes later during an idle wait.
      tell(
        event({
          ...base,
          state: "landed",
          applied: [{ mindId: "m1", request: "r-tbl", changed: 0, added: 0, tables: 1 }],
          reply: "Rewrote the table.",
        }),
      );
      expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n", "￼")).toBe(
        expected,
      );
      expect(pendingIn(editor.state)).toHaveLength(0);
    } finally {
      unregister();
      editor.destroy();
    }
  });
});

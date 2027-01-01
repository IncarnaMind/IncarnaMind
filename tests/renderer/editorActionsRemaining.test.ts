/**
 * Unit regression suite for remaining editor actions from the mouse/menu/find/tab matrix:
 * Block Delete and drag, table row/column/merge/split/header/resize actions, comments and links
 * beside waiting changes, Turn into Table and inline formula guards, Find & Replace (one and all),
 * Question fold/unfold, Note tabs, duplicate copy, and multi-block selections.
 */
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { withoutResults } from "../../src/core/answers/checks/withoutResults";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  QUESTION_BLOCK,
  WORD_CHANGE_ID,
} from "../../src/core/api";
import { BlockCommands, questionWithAnswer } from "../../src/renderer/src/editor/blockCommands";
import {
  FindInMind,
  findStateOf,
  replaceAllInMind,
  replaceCurrentInMind,
  setFindQuery,
} from "../../src/renderer/src/editor/findInMind";
import { MyNotesHistory } from "../../src/renderer/src/editor/myNotes";
import {
  addNoteTab,
  deleteNoteTab,
  moveNoteTab,
  NoteTabs,
  noteTabsOf,
  openNoteTab,
  renameNoteTab,
} from "../../src/renderer/src/editor/noteTabs";
import {
  ProposalReview,
  proposalsIn,
  resolveInEditor,
} from "../../src/renderer/src/editor/proposalReview";
import {
  hiddenProposalRanges,
  ProposalRewrites,
  toggleProposalOriginal,
} from "../../src/renderer/src/editor/proposalRewrites";
import {
  isQuestionFolded,
  QuestionFold,
  toggleFold,
} from "../../src/renderer/src/editor/questionFold";
import {
  applyLink,
  selectionToMath,
  TURN_INTO,
} from "../../src/renderer/src/editor/selectionCommands";
import { runTableAction, TABLE_ACTIONS } from "../../src/renderer/src/editor/tableCommands";
import {
  commitTableColumnWidths,
  commitTableRowHeight,
} from "../../src/renderer/src/editor/tableResizeCommit";
import { mergeCellsReason } from "../../src/renderer/src/editor/tableView";
import { markKeyOf } from "../../src/shared/markKeys";
import { recordedTarget } from "../../src/shared/proposals";
import { editorExtensions } from "../helpers/editor";

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}
const page = domDocument();
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mountEditor(doc: Y.Doc, mindId = "remaining-actions"): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...editorExtensions(),
      BlockCommands,
      ProposalReview,
      ProposalRewrites.configure({ translate: (k) => k }),
      FindInMind,
      QuestionFold.configure({ mindId }),
      NoteTabs.configure({ mindId }),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      MyNotesHistory,
    ],
  });
  editors.push(editor);
  return editor;
}

function cloneDoc(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

function undo1(editor: Editor) {
  yUndoPluginKey.getState(editor.state)?.undoManager.undo();
}

function redo1(editor: Editor) {
  yUndoPluginKey.getState(editor.state)?.undoManager.redo();
}

function textEl(
  tag: string,
  text: string,
  attrs: Record<string, unknown> = {},
  marks?: Record<string, unknown>,
): Y.XmlElement {
  const el = new Y.XmlElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v as never);
  const t = new Y.XmlText();
  if (text) t.insert(0, text, marks);
  el.insert(0, [t]);
  return el;
}

function rewrittenP(
  id: string,
  oldText: string,
  newText: string,
  propId = "p1",
  opts: {
    tag?: string;
    attrs?: Record<string, unknown>;
    extraNewMarks?: Record<string, unknown>;
  } = {},
): Y.XmlElement {
  const p = new Y.XmlElement(opts.tag ?? "paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id as never);
  for (const [k, v] of Object.entries(opts.attrs ?? {})) p.setAttribute(k, v as never);
  const t = new Y.XmlText();
  t.insert(0, oldText + newText);
  const ref = { id: propId, request: "req-1", target: recordedTarget(oldText) };
  t.format(0, oldText.length, { [markKeyOf(PROPOSAL_DELETE_MARK, propId)]: ref });
  t.format(oldText.length, newText.length, {
    [markKeyOf(PROPOSAL_INSERT_MARK, propId)]: ref,
    [GENERATED_MARK]: { request: "req-1" },
    ...opts.extraNewMarks,
  });
  p.insert(0, [t]);
  return p;
}

function wordsChangedP(
  id: string,
  pre: string,
  del: string,
  ins: string,
  post: string,
  propId = "p2",
  wordTracked = false,
): Y.XmlElement {
  const actualId = wordTracked ? `${WORD_CHANGE_ID}${propId}` : propId;
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id as never);
  const t = new Y.XmlText();
  t.insert(0, pre + del + ins + post);
  const ref = { id: actualId, request: "req-1", target: recordedTarget(del) };
  t.format(pre.length, del.length, { [markKeyOf(PROPOSAL_DELETE_MARK, actualId)]: ref });
  t.format(pre.length + del.length, ins.length, {
    [markKeyOf(PROPOSAL_INSERT_MARK, actualId)]: ref,
    ...(wordTracked ? {} : { [GENERATED_MARK]: { request: "req-1" } }),
  });
  p.insert(0, [t]);
  return p;
}

function blockPropEl(
  tag: string,
  id: string,
  text: string,
  kind: "insert" | "delete",
  propId = "p3",
  attrs: Record<string, unknown> = {},
): Y.XmlElement {
  return textEl(
    tag,
    text,
    {
      [BLOCK_ID_ATTRIBUTE]: id,
      ...attrs,
      [PROPOSAL_ATTRIBUTE]: {
        id: propId,
        kind,
        request: "req-1",
        target: recordedTarget(kind === "delete" ? text : ""),
      },
    },
    kind === "insert" ? { [GENERATED_MARK]: { request: "req-1" } } : undefined,
  );
}

function cellEl(
  tag: "tableHeader" | "tableCell",
  text: string,
  opts: {
    prop?: Record<string, unknown>;
    generated?: boolean;
    rewritten?: { old: string; neu: string; propId: string };
    words?: { pre: string; del: string; ins: string; post: string; propId: string };
  } = {},
): Y.XmlElement {
  const c = new Y.XmlElement(tag);
  if (opts.prop) c.setAttribute(PROPOSAL_ATTRIBUTE, opts.prop as never);
  if (opts.rewritten) {
    c.insert(0, [
      rewrittenP(
        `cp-${opts.rewritten.propId}`,
        opts.rewritten.old,
        opts.rewritten.neu,
        opts.rewritten.propId,
      ),
    ]);
  } else if (opts.words) {
    c.insert(0, [
      wordsChangedP(
        `cw-${opts.words.propId}`,
        opts.words.pre,
        opts.words.del,
        opts.words.ins,
        opts.words.post,
        opts.words.propId,
      ),
    ]);
  } else {
    c.insert(0, [
      textEl(
        "paragraph",
        text,
        {},
        opts.generated ? { [GENERATED_MARK]: { request: "req-1" } } : undefined,
      ),
    ]);
  }
  return c;
}

function tabEl(id: string, title: string, prop?: Record<string, unknown>): Y.XmlElement {
  const el = new Y.XmlElement(NOTE_TAB_NODE);
  el.setAttribute(BLOCK_ID_ATTRIBUTE, id as never);
  el.setAttribute(NOTE_TAB_TITLE_ATTRIBUTE, title as never);
  if (prop) el.setAttribute(PROPOSAL_ATTRIBUTE, prop as never);
  return el;
}

function expectAcceptAndRefuse(doc: Y.Doc, expectedAccept: string, expectedReject: string) {
  const accDoc = cloneDoc(doc);
  const accEd = mountEditor(accDoc, "acc");
  resolveInEditor(accEd, "all", "accept");
  expect(proposalsIn(accEd.state.doc)).toHaveLength(0);
  expect(accEd.state.doc.textContent).toBe(expectedAccept);

  const rejDoc = cloneDoc(doc);
  const rejEd = mountEditor(rejDoc, "rej");
  resolveInEditor(rejEd, "all", "reject");
  expect(proposalsIn(rejEd.state.doc)).toHaveLength(0);
  expect(rejEd.state.doc.textContent).toBe(expectedReject);
}

function findTextRange(editor: Editor, snippet: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found || !node.isText || !node.text) return;
    const idx = node.text.indexOf(snippet);
    if (idx !== -1) found = { from: pos + idx, to: pos + idx + snippet.length };
  });
  if (!found) throw new Error(`Snippet not found: ${snippet}`);
  return found;
}

function dragMoveRange(editor: Editor, from: number, to: number, targetPos: number) {
  const { state } = editor;
  const slice = state.doc.slice(from, to);
  const tr = state.tr;
  if (targetPos > to) {
    tr.insert(tr.mapping.map(targetPos), slice.content);
    tr.delete(from, to);
  } else {
    tr.delete(from, to);
    tr.insert(tr.mapping.map(targetPos), slice.content);
  }
  tr.setMeta("uiEvent", "drop");
  editor.view.dispatch(tr);
}

describe("Find & Replace skips pending deletions (one and all)", () => {
  it("Replace all skips struck words in words-changed (AI & Word tracked), rewritten-shown, and removed blocks/rows/columns", () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const rowTable = new Y.XmlElement("table");
    const rr0 = new Y.XmlElement("tableRow");
    rr0.insert(0, [cellEl("tableHeader", "ferry keep"), cellEl("tableHeader", "other")]);
    const rr1 = new Y.XmlElement("tableRow");
    rr1.setAttribute(PROPOSAL_ATTRIBUTE, {
      id: "prow",
      kind: "delete",
      request: "req-1",
      target: recordedTarget("ferry rowferry row2"),
    } as never);
    rr1.insert(0, [cellEl("tableCell", "ferry row"), cellEl("tableCell", "ferry row2")]);
    rowTable.insert(0, [rr0, rr1]);

    const colTable = new Y.XmlElement("table");
    const colProp = {
      id: "pcol",
      kind: "delete",
      request: "req-1",
      target: recordedTarget("ferry col1ferry col2"),
    };
    const cr0 = new Y.XmlElement("tableRow");
    cr0.insert(0, [
      cellEl("tableHeader", "keep col"),
      cellEl("tableHeader", "ferry col1", { prop: colProp }),
    ]);
    const cr1 = new Y.XmlElement("tableRow");
    cr1.insert(0, [
      cellEl("tableCell", "keep two"),
      cellEl("tableCell", "ferry col2", { prop: colProp }),
    ]);
    colTable.insert(0, [cr0, cr1]);

    frag.insert(0, [
      textEl("paragraph", "Plain ferry line.", { [BLOCK_ID_ATTRIBUTE]: "b0" }),
      wordsChangedP("b1", "The ", "ferry", "ship", " sails.", "pw1"),
      wordsChangedP("b2", "Word ", "ferry", "craft", " log.", "pw2", true),
      rewrittenP("b3", "Old ferry line.", "New harbour craft.", "pr1"),
      blockPropEl("paragraph", "b4", "Removed ferry block.", "delete", "pd1"),
      rowTable,
      colTable,
    ]);
    const editor = mountEditor(doc);
    // Show original on the rewritten paragraph so its deleted text is visible on screen.
    toggleProposalOriginal(editor, "proposal:pr1");

    // Plain Find (without Replace) still finds visible struck and removed occurrences.
    setFindQuery(editor, "ferry", { exact: false });
    expect(findStateOf(editor).matches.length).toBeGreaterThan(2);

    // Replace mode (`skipDeletes: true`) only marks replaceable occurrences (plain line + keep cell).
    setFindQuery(editor, "ferry", { exact: true, skipDeletes: true });
    expect(findStateOf(editor).matches).toHaveLength(2);

    const replaced = replaceAllInMind(editor, "ferry", "boat", { exact: true });
    expect(replaced).toBe(2);
    expect(editor.state.doc.textContent).toContain("Plain boat line.");
    expect(editor.state.doc.textContent).toContain("boat keep");
    // Pending deletions stayed untouched, never turned into unmarked text.
    expect(editor.state.doc.textContent).toContain("The ferryship sails.");
    expect(editor.state.doc.textContent).toContain("Word ferrycraft log.");
    expect(editor.state.doc.textContent).toContain("Old ferry line.New harbour craft.");
    expect(editor.state.doc.textContent).toContain("Removed ferry block.");

    expectAcceptAndRefuse(
      doc,
      "Plain boat line.The ship sails.Word craft log.New harbour craft.boat keepotherkeep colkeep two",
      "Plain boat line.The ferry sails.Word ferry log.Old ferry line.Removed ferry block.boat keepotherferry rowferry row2keep colferry col1keep twoferry col2",
    );
  });

  it("Replace one steps cleanly across replaceable matches and never mutates pending deletions (EN and ZH)", () => {
    const doc = new Y.Doc();
    doc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .insert(0, [
        wordsChangedP("b1", "港口", "渡轮", "客船", "靠岸。", "pz1"),
        textEl("paragraph", "上午渡轮发船，下午渡轮返航。", { [BLOCK_ID_ATTRIBUTE]: "b2" }),
      ]);
    const editor = mountEditor(doc);
    setFindQuery(editor, "渡轮", { exact: true, skipDeletes: true });
    expect(findStateOf(editor).matches).toHaveLength(2);

    expect(replaceCurrentInMind(editor, "渡轮", "快艇", { exact: true })).toBe(1);
    expect(replaceCurrentInMind(editor, "渡轮", "快艇", { exact: true })).toBe(1);
    expect(findStateOf(editor).matches).toHaveLength(0);
    expect(editor.state.doc.textContent).toBe("港口渡轮客船靠岸。上午快艇发船，下午快艇返航。");

    expectAcceptAndRefuse(
      doc,
      "港口客船靠岸。上午快艇发船，下午快艇返航。",
      "港口渡轮靠岸。上午快艇发船，下午快艇返航。",
    );
  });

  it("Replace one returns null if called directly while current match is on a pending deletion", () => {
    const doc = new Y.Doc();
    doc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .insert(0, [blockPropEl("paragraph", "b1", "Removed ferry line.", "delete", "pd1")]);
    const editor = mountEditor(doc);
    setFindQuery(editor, "ferry", { exact: true });
    expect(findStateOf(editor).matches).toHaveLength(1);
    expect(replaceCurrentInMind(editor, "ferry", "boat", { exact: true })).toBeNull();
    expectAcceptAndRefuse(doc, "", "Removed ferry line.");
  });
});

describe("Turn into > Table and inline Formula guards on waiting changes", () => {
  const toTable = TURN_INTO.find((k) => k.id === "table");

  it("Turn into > Table refuses Blocks with waiting changes so hidden words never surface and Proposals stay intact", () => {
    expect(toTable).toBeDefined();
    const cases: { name: string; build: () => Y.XmlElement[]; accept: string; reject: string }[] = [
      {
        name: "rewritten-hidden plain",
        build: () => [rewrittenP("b1", "OLD_TEXT", "NEW_TEXT", "p1")],
        accept: "NEW_TEXT",
        reject: "OLD_TEXT",
      },
      {
        name: "rewritten-hidden with tab",
        build: () => [rewrittenP("b1", "OLD_A\tOLD_B", "NEW_A\tNEW_B", "p1")],
        accept: "NEW_A\tNEW_B",
        reject: "OLD_A\tOLD_B",
      },
      {
        name: "removed block",
        build: () => [blockPropEl("paragraph", "b1", "A\tB", "delete", "p1")],
        accept: "",
        reject: "A\tB",
      },
      {
        name: "added block",
        build: () => [blockPropEl("paragraph", "b1", "A\tB", "insert", "p1")],
        accept: "A\tB",
        reject: "",
      },
      {
        name: "multi-block plain + removed",
        build: () => [
          textEl("paragraph", "Keep\tOne", { [BLOCK_ID_ATTRIBUTE]: "b0" }),
          blockPropEl("paragraph", "b1", "Drop\tTwo", "delete", "p1"),
        ],
        accept: "Keep\tOne",
        reject: "Keep\tOneDrop\tTwo",
      },
    ];

    for (const entry of cases) {
      const doc = new Y.Doc();
      doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, entry.build());
      const editor = mountEditor(doc);
      const beforeJson = JSON.stringify(editor.state.doc.toJSON());
      const beforeHidden = hiddenProposalRanges(editor.state).length;
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, 1, editor.state.doc.content.size - 1),
        ),
      );
      expect(toTable?.disabled?.(editor), entry.name).toBe(true);
      expect(toTable?.run(editor), entry.name).toBe(false);
      expect(JSON.stringify(editor.state.doc.toJSON()), entry.name).toBe(beforeJson);
      expect(hiddenProposalRanges(editor.state).length, entry.name).toBe(beforeHidden);
      expectAcceptAndRefuse(doc, entry.accept, entry.reject);
    }

    // Control: plain Blocks still turn into a Table cleanly.
    const plainDoc = new Y.Doc();
    plainDoc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .insert(0, [textEl("paragraph", "Col1\tCol2", { [BLOCK_ID_ATTRIBUTE]: "b0" })]);
    const plainEditor = mountEditor(plainDoc);
    plainEditor.view.dispatch(
      plainEditor.state.tr.setSelection(TextSelection.create(plainEditor.state.doc, 1, 10)),
    );
    expect(toTable?.disabled?.(plainEditor)).toBe(false);
    expect(toTable?.run(plainEditor)).toBe(true);
    expect(plainEditor.state.doc.firstChild?.type.name).toBe("table");
  });

  it("inline Formula refuses selections touching pending deletions and still works on strictly visible NEW words", () => {
    // 1. Rewritten-hidden spanning hidden OLD -> refused
    {
      const doc = new Y.Doc();
      doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [rewrittenP("b1", "OLD_X", "x+1", "p1")]);
      const editor = mountEditor(doc);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 9)),
      );
      expect(selectionToMath(editor)).toBeNull();
      expect(hiddenProposalRanges(editor.state)).toHaveLength(1);
      expectAcceptAndRefuse(doc, "x+1", "OLD_X");
    }

    // 2. Rewritten-SHOWN spanning OLD+NEW -> refused
    {
      const doc = new Y.Doc();
      doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [rewrittenP("b1", "OLD_X", "x+1", "p1")]);
      const editor = mountEditor(doc);
      toggleProposalOriginal(editor, "proposal:p1");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 9)),
      );
      expect(selectionToMath(editor)).toBeNull();
      expectAcceptAndRefuse(doc, "x+1", "OLD_X");
    }

    // 3. Removed whole block -> refused
    {
      const doc = new Y.Doc();
      doc
        .getXmlFragment(MIND_CONTENT_FIELD)
        .insert(0, [blockPropEl("paragraph", "b1", "x+1", "delete", "p1")]);
      const editor = mountEditor(doc);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 4)),
      );
      expect(selectionToMath(editor)).toBeNull();
      expectAcceptAndRefuse(doc, "", "x+1");
    }

    // 4. Strictly visible NEW words in rewritten-hidden -> allowed, hidden OLD stays intact
    {
      const doc = new Y.Doc();
      doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [rewrittenP("b1", "OLD_X", "x+1", "p1")]);
      const editor = mountEditor(doc);
      const vis = findTextRange(editor, "x+1");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, vis.from, vis.to)),
      );
      const at = selectionToMath(editor);
      expect(at).toBe(vis.from);
      expect(editor.state.doc.nodeAt(at ?? 0)?.type.name).toBe("inlineMath");
      expect(editor.state.doc.nodeAt(at ?? 0)?.attrs.latex).toBe("x+1");
    }
  });
});

describe("Block Delete, Block drag, folded Q+A, and duplicate copy", () => {
  it("deleteBlock removes folded Q+A with rewritten-hidden Answer, proposal:delete list, and multi-block selection in 1 Undo", () => {
    // Folded Q+A
    {
      const doc = new Y.Doc();
      const q = textEl(QUESTION_BLOCK, "Question 1", { [BLOCK_ID_ATTRIBUTE]: "q1" });
      const ans = new Y.XmlElement(ANSWER_BLOCK);
      ans.setAttribute(BLOCK_ID_ATTRIBUTE, "a1" as never);
      ans.setAttribute("questionId", "q1" as never);
      ans.insert(0, [rewrittenP("ap1", "OLD_ANS", "Visible answer.", "p1")]);
      doc
        .getXmlFragment(MIND_CONTENT_FIELD)
        .insert(0, [q, ans, textEl("paragraph", "After.", { [BLOCK_ID_ATTRIBUTE]: "p2" })]);
      const editor = mountEditor(doc);
      toggleFold(editor, "q1");
      expect(isQuestionFolded(editor.state, "q1")).toBe(true);
      const before = editor.state.doc.textContent;
      expect(editor.commands.deleteBlock(0)).toBe(true);
      expect(editor.state.doc.textContent).toBe("After.");
      undo1(editor);
      expect(editor.state.doc.textContent).toBe(before);
      expect(hiddenProposalRanges(editor.state)).toHaveLength(1);
    }

    // Multi-block selection spanning plain + rewritten-hidden + removed block
    {
      const doc = new Y.Doc();
      doc
        .getXmlFragment(MIND_CONTENT_FIELD)
        .insert(0, [
          textEl("paragraph", "Top plain.", { [BLOCK_ID_ATTRIBUTE]: "b0" }),
          rewrittenP("b1", "OLD_MID", "New mid.", "p1"),
          blockPropEl("paragraph", "b2", "Removed whole.", "delete", "p2"),
          textEl("paragraph", "Keep bottom.", { [BLOCK_ID_ATTRIBUTE]: "b3" }),
        ]);
      const editor = mountEditor(doc);
      const before = editor.state.doc.textContent;
      const top = findTextRange(editor, "Top");
      const rem = findTextRange(editor, "Removed");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, top.from, rem.to)),
      );
      expect(editor.commands.deleteBlock()).toBe(true);
      expect(editor.state.doc.textContent).toBe("Keep bottom.");
      undo1(editor);
      expect(editor.state.doc.textContent).toBe(before);
    }
  });

  it("Block drag keeps hidden Proposals, folded Q+A pairs, and rewritten sections decidable", () => {
    // Drag folded Q+A carrying rewritten-hidden Answer
    {
      const doc = new Y.Doc();
      const q = textEl(QUESTION_BLOCK, "Question 1", { [BLOCK_ID_ATTRIBUTE]: "q1" });
      const ans = new Y.XmlElement(ANSWER_BLOCK);
      ans.setAttribute(BLOCK_ID_ATTRIBUTE, "a1" as never);
      ans.setAttribute("questionId", "q1" as never);
      ans.insert(0, [rewrittenP("ap1", "OLD_ANS", "Visible answer.", "p1")]);
      doc
        .getXmlFragment(MIND_CONTENT_FIELD)
        .insert(0, [
          textEl("paragraph", "Top.", { [BLOCK_ID_ATTRIBUTE]: "b0" }),
          q,
          ans,
          textEl("paragraph", "Bottom.", { [BLOCK_ID_ATTRIBUTE]: "b1" }),
        ]);
      const editor = mountEditor(doc);
      toggleFold(editor, "q1");
      const top = editor.state.doc.child(0);
      const pair = questionWithAnswer(editor.state.doc, top.nodeSize);
      expect(pair).not.toBeNull();
      if (!pair) throw new Error("Expected questionWithAnswer range");
      dragMoveRange(editor, pair.from, pair.to, 0);
      expect(hiddenProposalRanges(editor.state)).toHaveLength(1);
      expectAcceptAndRefuse(
        doc,
        "Question 1Visible answer.Top.Bottom.",
        "Question 1OLD_ANSTop.Bottom.",
      );
    }

    // Drag plain paragraph into a rewritten section (beside .change-hidden removed block)
    {
      const doc = new Y.Doc();
      doc
        .getXmlFragment(MIND_CONTENT_FIELD)
        .insert(0, [
          textEl("paragraph", "Outside.", { [BLOCK_ID_ATTRIBUTE]: "b0" }),
          rewrittenP("h1", "Old Head", "New Head", "ph", { tag: "heading", attrs: { level: 2 } }),
          blockPropEl("paragraph", "b1", "Hidden removed.", "delete", "pb1"),
          blockPropEl("paragraph", "b2", "Added body.", "insert", "pb2"),
        ]);
      const editor = mountEditor(doc);
      expect(hiddenProposalRanges(editor.state)).toHaveLength(2);
      const outside = editor.state.doc.child(0);
      const heading = editor.state.doc.child(1);
      dragMoveRange(editor, 0, outside.nodeSize, outside.nodeSize + heading.nodeSize);
      expect(hiddenProposalRanges(editor.state)).toHaveLength(2);
      expectAcceptAndRefuse(doc, "New HeadOutside.Added body.", "Old HeadOutside.Hidden removed.");
    }
  });

  it("withoutResults (duplicateMind) preserves waiting changes and hidden Proposals while stripping check marks", () => {
    const doc = new Y.Doc();
    doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [
      rewrittenP("b1", "OLD_SECRET", "Visible new.", "p1", {
        extraNewMarks: { [CLAIM_CHECK_MARK]: { state: "supported", detail: "ok" } },
      }),
      blockPropEl("paragraph", "b2", "Removed whole.", "delete", "p2"),
    ]);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, withoutResults(Y.encodeStateAsUpdate(doc)));
    const editor = mountEditor(copy);
    expect(hiddenProposalRanges(editor.state)).toHaveLength(1);
    expect(proposalsIn(editor.state.doc)).toHaveLength(2);
    expectAcceptAndRefuse(copy, "Visible new.", "OLD_SECRETRemoved whole.");
  });
});

describe("Table actions: add/remove/merge/split/header/resize on proposed rows, columns, and cells", () => {
  const action = (id: string) => {
    const found = TABLE_ACTIONS.find((a) => a.id === id);
    if (!found) throw new Error(`Missing table action ${id}`);
    return found;
  };

  it("rowAbove/rowBelow and columnLeft/columnRight inside proposed rows/columns keep Proposals isolated and decidable", () => {
    for (const id of ["rowAbove", "rowBelow"] as const) {
      const doc = new Y.Doc();
      const table = new Y.XmlElement("table");
      const r0 = new Y.XmlElement("tableRow");
      r0.insert(0, [cellEl("tableHeader", "H1"), cellEl("tableHeader", "H2")]);
      const r1 = new Y.XmlElement("tableRow");
      r1.setAttribute(PROPOSAL_ATTRIBUTE, {
        id: "prow",
        kind: "delete",
        request: "req-1",
        target: recordedTarget("R1AR1B"),
      } as never);
      r1.insert(0, [cellEl("tableCell", "R1A"), cellEl("tableCell", "R1B")]);
      table.insert(0, [r0, r1]);
      doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [table]);
      const editor = mountEditor(doc);
      const cell = findTextRange(editor, "R1A");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, cell.from)),
      );
      expect(runTableAction(editor, action(id))).toBe(true);
      expect(editor.state.doc.firstChild?.childCount).toBe(3);
      expectAcceptAndRefuse(doc, "H1H2", "H1H2R1AR1B");
    }

    for (const id of ["columnLeft", "columnRight"] as const) {
      const doc = new Y.Doc();
      const table = new Y.XmlElement("table");
      const colProp = {
        id: "pcol",
        kind: "insert",
        request: "req-1",
        target: recordedTarget(""),
      };
      const r0 = new Y.XmlElement("tableRow");
      r0.insert(0, [
        cellEl("tableHeader", "KH"),
        cellEl("tableHeader", "IH", { prop: colProp, generated: true }),
      ]);
      const r1 = new Y.XmlElement("tableRow");
      r1.insert(0, [
        cellEl("tableCell", "KV"),
        cellEl("tableCell", "IV", { prop: colProp, generated: true }),
      ]);
      table.insert(0, [r0, r1]);
      doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [table]);
      const editor = mountEditor(doc);
      const cell = findTextRange(editor, "IH");
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, cell.from)),
      );
      expect(runTableAction(editor, action(id))).toBe(true);
      expectAcceptAndRefuse(doc, "KHIHKVIV", "KHKV");
    }
  });

  it("mergeCells and splitCell keep rewritten-hidden cells and same-proposal rows/columns decidable, and guard mixed proposals", () => {
    // Merge plain + rewritten-hidden cell, then split
    {
      const doc = new Y.Doc();
      const table = new Y.XmlElement("table");
      const r0 = new Y.XmlElement("tableRow");
      r0.insert(0, [
        cellEl("tableCell", "Plain"),
        cellEl("tableCell", "", { rewritten: { old: "OLD_CELL", neu: "NewCell", propId: "pc1" } }),
      ]);
      table.insert(0, [r0]);
      doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [table]);
      const editor = mountEditor(doc);
      const cells: number[] = [];
      editor.state.doc.descendants((n, pos) => {
        if (n.type.name === "tableCell") cells.push(pos);
      });
      const [c0, c1] = cells;
      if (c0 === undefined || c1 === undefined) throw new Error("Expected two cells");
      editor.view.dispatch(
        editor.state.tr.setSelection(CellSelection.create(editor.state.doc, c0, c1)),
      );
      expect(editor.commands.mergeCells()).toBe(true);
      expect(hiddenProposalRanges(editor.state)).toHaveLength(1);
      expect(editor.commands.splitCell()).toBe(true);
      expect(hiddenProposalRanges(editor.state)).toHaveLength(1);
      expectAcceptAndRefuse(doc, "PlainNewCell", "PlainOLD_CELL");
    }

    // Merge two cells inside the SAME proposal:delete row, and block merging plain + proposal:delete row
    {
      const doc = new Y.Doc();
      const table = new Y.XmlElement("table");
      const r0 = new Y.XmlElement("tableRow");
      r0.insert(0, [cellEl("tableHeader", "H1"), cellEl("tableHeader", "H2")]);
      const r1 = new Y.XmlElement("tableRow");
      r1.setAttribute(PROPOSAL_ATTRIBUTE, {
        id: "prow",
        kind: "delete",
        request: "req-1",
        target: recordedTarget("AB"),
      } as never);
      r1.insert(0, [cellEl("tableCell", "A"), cellEl("tableCell", "B")]);
      table.insert(0, [r0, r1]);
      doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [table]);
      const editor = mountEditor(doc);
      const cells: number[] = [];
      editor.state.doc.descendants((n, pos) => {
        if (n.type.name === "tableHeader" || n.type.name === "tableCell") cells.push(pos);
      });
      const [h0, , r1c0, r1c1] = cells;
      if (h0 === undefined || r1c0 === undefined || r1c1 === undefined) {
        throw new Error("Expected four cells");
      }
      // Mixed plain header + proposal:delete cell -> refused by mergeCellsReason
      editor.view.dispatch(
        editor.state.tr.setSelection(CellSelection.create(editor.state.doc, h0, r1c0)),
      );
      expect(mergeCellsReason(editor.state)).toBe("edit.problem.has-proposals");
      expect(editor.commands.mergeCells()).toBe(false);

      // Same proposal:delete row cells -> allowed and cleanly decidable
      editor.view.dispatch(
        editor.state.tr.setSelection(CellSelection.create(editor.state.doc, r1c0, r1c1)),
      );
      expect(editor.commands.mergeCells()).toBe(true);
      expectAcceptAndRefuse(doc, "H1H2", "H1H2AB");
    }
  });

  it("headerRow and resize commit preserve proposed rows, columns, and rewritten cells", () => {
    const doc = new Y.Doc();
    const table = new Y.XmlElement("table");
    const colProp = { id: "pcol", kind: "insert", request: "req-1", target: recordedTarget("") };
    const r0 = new Y.XmlElement("tableRow");
    r0.insert(0, [
      cellEl("tableHeader", "H1"),
      cellEl("tableHeader", "InsH", { prop: colProp, generated: true }),
    ]);
    const r1 = new Y.XmlElement("tableRow");
    r1.setAttribute(PROPOSAL_ATTRIBUTE, {
      id: "prow",
      kind: "delete",
      request: "req-1",
      target: recordedTarget("D1D2"),
    } as never);
    r1.insert(0, [
      cellEl("tableCell", "D1"),
      cellEl("tableCell", "D2", { prop: colProp, generated: true }),
    ]);
    const r2 = new Y.XmlElement("tableRow");
    r2.insert(0, [
      cellEl("tableCell", "", { rewritten: { old: "OLD_V", neu: "NewV", propId: "pc" } }),
      cellEl("tableCell", "InsV", { prop: colProp, generated: true }),
    ]);
    table.insert(0, [r0, r1, r2]);
    doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [table]);
    const editor = mountEditor(doc);
    const cell = findTextRange(editor, "H1");
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, cell.from)),
    );
    expect(runTableAction(editor, action("headerRow"))).toBe(true);
    expect(commitTableColumnWidths(editor, 0, [180, 220])).toBe(true);
    expect(commitTableRowHeight(editor, 0, 1, 48)).toBe(true);
    expect(hiddenProposalRanges(editor.state)).toHaveLength(1);
    expectAcceptAndRefuse(doc, "H1InsHNewVInsV", "H1D1OLD_V");
  });
});

describe("Comments, links, and multi-block formatting beside waiting changes", () => {
  it("applies link, comment, and bold across plain, rewritten-hidden, words-changed, and added Blocks without exposing hidden words", () => {
    for (const op of ["bold", "link", "comment"] as const) {
      const doc = new Y.Doc();
      doc
        .getXmlFragment(MIND_CONTENT_FIELD)
        .insert(0, [
          textEl("paragraph", "Top plain.", { [BLOCK_ID_ATTRIBUTE]: "b0" }),
          rewrittenP("b1", "OLD_REWRITE", "New rewrite.", "p1"),
          wordsChangedP("b2", "Mid ", "delw", "insw", " end.", "p2"),
          blockPropEl("paragraph", "b3", "Added whole.", "insert", "p3"),
        ]);
      const editor = mountEditor(doc);
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, 2, editor.state.doc.content.size - 2),
        ),
      );
      if (op === "bold") editor.commands.toggleBold();
      if (op === "link") applyLink(editor, "https://example.com");
      if (op === "comment") editor.commands.setMark(COMMENT_MARK, { id: "c1" });
      expect(hiddenProposalRanges(editor.state)).toHaveLength(1);
      expectAcceptAndRefuse(
        doc,
        "Top plain.New rewrite.Mid insw end.Added whole.",
        "Top plain.OLD_REWRITEMid delw end.",
      );
    }
  });
});

describe("Note tabs: add, rename, switch, move up/down, delete with waiting changes and rich content", () => {
  it("every Note tab action preserves Proposals, hidden ranges, 1-step Undo/Redo, and Accept/Refuse", () => {
    for (const op of [
      "add",
      "rename0",
      "rename1",
      "moveDown0",
      "moveUp1",
      "delete0",
      "delete1",
    ] as const) {
      const doc = new Y.Doc();
      doc
        .getXmlFragment(MIND_CONTENT_FIELD)
        .insert(0, [
          rewrittenP("b0", "OLD_TAB0", "New tab zero.", "p0"),
          tabEl("t1", "Second"),
          wordsChangedP("b1", "Alpha ", "oldw", "neww", " omega.", "p1"),
          blockPropEl("paragraph", "b1b", "Removed block.", "delete", "p2"),
          tabEl("t2", "Third"),
          textEl("paragraph", "Plain third.", { [BLOCK_ID_ATTRIBUTE]: "b2" }),
        ]);
      const editor = mountEditor(doc, `tab-${op}`);
      const before = editor.state.doc.textContent;
      if (op === "add") addNoteTab(editor, (n) => `Tab ${n}`);
      if (op === "rename0") renameNoteTab(editor, 0, "Zero");
      if (op === "rename1") renameNoteTab(editor, 1, "Two");
      if (op === "moveDown0")
        moveNoteTab(
          editor,
          0,
          1,
          (n) => `Tab ${n}`,
          () => "Moved",
        );
      if (op === "moveUp1")
        moveNoteTab(
          editor,
          1,
          0,
          (n) => `Tab ${n}`,
          () => "Moved",
        );
      if (op === "delete0") deleteNoteTab(editor, 0, () => "Deleted");
      if (op === "delete1") deleteNoteTab(editor, 1, () => "Deleted");
      const after = editor.state.doc.textContent;
      openNoteTab(editor, 0);

      if (op !== "delete0") expect(hiddenProposalRanges(editor.state)).toHaveLength(1);
      if (op === "delete0") {
        expectAcceptAndRefuse(
          doc,
          "Alpha neww omega.Plain third.",
          "Alpha oldw omega.Removed block.Plain third.",
        );
      } else if (op === "delete1") {
        expectAcceptAndRefuse(doc, "New tab zero.Plain third.", "OLD_TAB0Plain third.");
      } else if (op === "moveDown0" || op === "moveUp1") {
        expectAcceptAndRefuse(
          doc,
          "Alpha neww omega.New tab zero.Plain third.",
          "Alpha oldw omega.Removed block.OLD_TAB0Plain third.",
        );
      } else {
        expectAcceptAndRefuse(
          doc,
          "New tab zero.Alpha neww omega.Plain third.",
          "OLD_TAB0Alpha oldw omega.Removed block.Plain third.",
        );
      }

      undo1(editor);
      expect(editor.state.doc.textContent, `${op} undo`).toBe(before);
      redo1(editor);
      expect(editor.state.doc.textContent, `${op} redo`).toBe(after);
    }
  });

  it("moveNoteTab preserves folded Q+A state, Citations, comments, and footnotes", () => {
    const doc = new Y.Doc();
    const q = textEl(QUESTION_BLOCK, "My Question", { [BLOCK_ID_ATTRIBUTE]: "q1" });
    const ans = new Y.XmlElement(ANSWER_BLOCK);
    ans.setAttribute(BLOCK_ID_ATTRIBUTE, "a1" as never);
    ans.setAttribute("questionId", "q1" as never);
    const ap = new Y.XmlElement("paragraph");
    ap.setAttribute(BLOCK_ID_ATTRIBUTE, "ap1" as never);
    const at = new Y.XmlText();
    at.insert(0, "Cited claim.", { [markKeyOf(COMMENT_MARK, "c1")]: { id: "c1" } });
    const cite = new Y.XmlElement(CITATION_NODE);
    cite.setAttribute("documentId", "d1" as never);
    cite.setAttribute("quote", "Cited claim." as never);
    const fn = new Y.XmlElement(FOOTNOTE_NODE);
    fn.setAttribute(BLOCK_ID_ATTRIBUTE, "fn1" as never);
    const fnt = new Y.XmlText();
    fnt.insert(0, "Note text.");
    fn.insert(0, [fnt]);
    ap.insert(0, [at, cite, fn]);
    ans.insert(0, [ap]);

    doc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .insert(0, [
        tabEl("t1", "First"),
        q,
        ans,
        tabEl("t2", "Second"),
        textEl("paragraph", "Second body.", { [BLOCK_ID_ATTRIBUTE]: "b2" }),
      ]);
    const editor = mountEditor(doc, "rich-tab");
    toggleFold(editor, "q1");
    moveNoteTab(
      editor,
      0,
      1,
      (n) => `Tab ${n}`,
      () => "Moved",
    );
    expect(noteTabsOf(editor.state).tabs.map((t) => t.title)).toEqual(["Second", "First"]);
    expect(isQuestionFolded(editor.state, "q1")).toBe(true);
    let cites = 0;
    let footnotes = 0;
    let comments = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === CITATION_NODE) cites++;
      if (node.type.name === FOOTNOTE_NODE) footnotes++;
      if (node.isText && node.marks.some((m) => m.type.name === COMMENT_MARK)) comments++;
    });
    expect({ cites, footnotes, comments }).toEqual({ cites: 1, footnotes: 1, comments: 1 });
  });
});

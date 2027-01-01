/**
 * Unit regression suite for non-single-key editor actions on Proposals, Citations, check marks,
 * footnotes, tables, Outline, Chart titles, Page breaks, Turn into, and Question fold/unfold.
 */
import { randomUUID } from "node:crypto";
import type { Editor } from "@tiptap/core";
import { AllSelection, TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CLAIM_CHECK_MARK,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PAGE_BREAK_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  QUESTION_BLOCK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  WORD_CHANGE_ID,
} from "../../src/core/api";
import { BlockCommands, setContextFlag } from "../../src/renderer/src/editor/blockCommands";
import { chartOfTable } from "../../src/renderer/src/editor/chartCommands";
import { FindInMind, findStateOf, setFindQuery } from "../../src/renderer/src/editor/findInMind";
import {
  changeIndent,
  setAlign,
  setLineSpacing,
  toggleFirstLineIndent,
  toggleRaise,
  toggleSpaceAfter,
  toggleSpaceBefore,
} from "../../src/renderer/src/editor/formatCommands";
import { outlineOf, shownHeadings } from "../../src/renderer/src/editor/outline";
import { insertPageBreak } from "../../src/renderer/src/editor/pageBreakSchema";
import {
  ProposalReview,
  proposalsIn,
  resolveInEditor,
} from "../../src/renderer/src/editor/proposalReview";
import {
  hiddenProposalRanges,
  ProposalRewrites,
  visibleTextBetween,
} from "../../src/renderer/src/editor/proposalRewrites";
import { QuestionFold, toggleFold } from "../../src/renderer/src/editor/questionFold";
import { applyLink, TURN_INTO } from "../../src/renderer/src/editor/selectionCommands";
import { runTableAction, TABLE_ACTIONS } from "../../src/renderer/src/editor/tableCommands";
import { markKeyOf } from "../../src/shared/markKeys";
import { targetHash } from "../../src/shared/proposals";
import { boundEditorTo } from "../helpers/editor";

function plainP(text: string, id = randomUUID()): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  if (text) {
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
  }
  return p;
}

function rewrittenBlock(
  oldText: string,
  newText: string,
  opts: {
    nodeName?: "paragraph" | "heading";
    level?: number;
    id?: string;
    propId?: string;
    req?: string;
    word?: boolean;
  } = {},
): Y.XmlElement {
  const propId = opts.propId ?? `${opts.word ? WORD_CHANGE_ID : "prop-"}${randomUUID()}`;
  const req = opts.req ?? "req-1";
  const ref = { id: propId, request: req, target: targetHash(oldText) };
  const el = new Y.XmlElement(opts.nodeName ?? "paragraph");
  el.setAttribute(BLOCK_ID_ATTRIBUTE, opts.id ?? randomUUID());
  if (opts.nodeName === "heading") el.setAttribute("level", (opts.level ?? 2) as unknown as string);
  const t = new Y.XmlText();
  t.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, propId)]: ref });
  t.insert(oldText.length, newText, {
    [markKeyOf(PROPOSAL_INSERT_MARK, propId)]: ref,
    ...(opts.word ? {} : { [GENERATED_MARK]: {} }),
  });
  el.insert(0, [t]);
  return el;
}

function blockProp(
  text: string,
  kind: "insert" | "delete",
  opts: {
    nodeName?: "paragraph" | "heading";
    level?: number;
    propId?: string;
    req?: string;
    word?: boolean;
  } = {},
): Y.XmlElement {
  const propId = opts.propId ?? `${opts.word ? WORD_CHANGE_ID : "prop-"}${randomUUID()}`;
  const req = opts.req ?? "req-1";
  const el = new Y.XmlElement(opts.nodeName ?? "paragraph");
  el.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  if (opts.nodeName === "heading") el.setAttribute("level", (opts.level ?? 2) as unknown as string);
  el.setAttribute(PROPOSAL_ATTRIBUTE, {
    id: propId,
    request: req,
    kind,
    target: targetHash(kind === "delete" ? text : ""),
  } as unknown as string);
  const t = new Y.XmlText();
  t.insert(0, text, kind === "insert" && !opts.word ? { [GENERATED_MARK]: {} } : {});
  el.insert(0, [t]);
  return el;
}

function openEd(build: (blocks: Y.XmlFragment) => void): { doc: Y.Doc; editor: Editor } {
  const doc = new Y.Doc();
  doc.transact(() => build(doc.getXmlFragment(MIND_CONTENT_FIELD)), "seed");
  const editor = boundEditorTo(doc, [
    BlockCommands,
    ProposalReview,
    ProposalRewrites,
    FindInMind,
    QuestionFold.configure({ mindId: "m-actions" }),
  ]);
  yUndoPluginKey.getState(editor.state)?.undoManager.clear();
  return { doc, editor };
}

function isHiddenCovered(editor: Editor, hiddenNeedle: string): boolean {
  const hidden = hiddenProposalRanges(editor.state);
  let exposed = false;
  editor.state.doc.descendants((node, pos) => {
    if (!node.isText || !node.text?.includes(hiddenNeedle)) return true;
    const from = pos;
    const to = pos + node.nodeSize;
    if (!hidden.some((h) => h.from <= from && h.to >= to)) exposed = true;
    return false;
  });
  return !exposed;
}

function undo1(editor: Editor): void {
  yUndoPluginKey.getState(editor.state)?.undoManager.undo();
}

function redo1(editor: Editor): void {
  yUndoPluginKey.getState(editor.state)?.undoManager.redo();
}

describe("editor actions with hidden Proposals and annotations", () => {
  // protects=insertPageBreak at visual start of a collapsed rewritten paragraph inserts the break before the paragraph keeping the original hidden and intact; fails_when=page break splits between hidden del and visible ins
  it("inserts Page break before a collapsed rewritten paragraph at visual start, and keeps original with first part in middle", () => {
    const OLD = "HIDDEN_PB_OLD";
    const NEW = "Visible new line.";
    // 1. Visual start -> break goes on its own paragraph BEFORE the rewritten paragraph; original stays hidden; 1 Undo/Redo + Accept/Refuse.
    {
      const { editor } = openEd((b) => b.insert(0, [plainP("Intro."), rewrittenBlock(OLD, NEW)]));
      const beforeJson = JSON.stringify(editor.state.doc.toJSON());
      const visualStart = editor.state.doc.child(0).nodeSize + 1 + OLD.length;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, visualStart)),
      );
      expect(insertPageBreak(editor)).toBe(true);
      expect(editor.state.doc.childCount).toBe(3);
      expect(editor.state.doc.child(1).firstChild?.type.name).toBe(PAGE_BREAK_NODE);
      expect(isHiddenCovered(editor, OLD)).toBe(true);
      const visibleAfterBreak = visibleTextBetween(
        editor.state,
        0,
        editor.state.doc.content.size,
        "\n",
      );
      expect(visibleAfterBreak).not.toContain(OLD);
      expect(visibleAfterBreak).toContain("Intro.");
      expect(visibleAfterBreak).toContain(NEW);
      const afterJson = JSON.stringify(editor.state.doc.toJSON());
      undo1(editor);
      expect(JSON.stringify(editor.state.doc.toJSON())).toBe(beforeJson);
      redo1(editor);
      expect(JSON.stringify(editor.state.doc.toJSON())).toBe(afterJson);
      // Refuse restores OLD in the paragraph after the break.
      resolveInEditor(editor, "all", "reject");
      expect(editor.state.doc.child(2).textContent).toBe(OLD);
    }

    // 2. Middle of visible text -> original stays with the first part, never split alone from visible words.
    {
      const { editor } = openEd((b) => b.insert(0, [plainP("Intro."), rewrittenBlock(OLD, NEW)]));
      const middle = editor.state.doc.child(0).nodeSize + 1 + OLD.length + 7;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, middle)),
      );
      expect(insertPageBreak(editor)).toBe(true);
      expect(editor.state.doc.child(1).textContent).toBe(`${OLD}Visible`);
      expect(editor.state.doc.child(2).textContent).toBe(" new line.");
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
    }
  });

  // protects=Turn into preserves PROPOSAL_ATTRIBUTE on removed blocks, AI-added blocks, Word-added blocks, and paired kind-replacement Proposals with Accept/Refuse and 1 Undo; fails_when=clearNodes or setBlockType drops PROPOSAL_ATTRIBUTE
  it("Turn into preserves removed and added block Proposals, Accept/Refuse, and 1-step Undo/Redo", () => {
    for (const kind of TURN_INTO) {
      if (kind.id === "table") continue;

      // 1. Standalone removed block stays a deletion Proposal across every Turn into kind.
      {
        const { editor } = openEd((b) =>
          b.insert(0, [blockProp("Proposed removed block.", "delete", { propId: "p-del" })]),
        );
        const beforeJson = JSON.stringify(editor.state.doc.toJSON());
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, 1, 1 + "Proposed removed block.".length),
          ),
        );
        kind.run(editor);
        const props = proposalsIn(editor.state.doc);
        expect(props, `${kind.id} removed`).toHaveLength(1);
        expect(props[0]?.block, `${kind.id} removed kind`).toBe("delete");
        const afterJson = JSON.stringify(editor.state.doc.toJSON());
        if (afterJson !== beforeJson) {
          undo1(editor);
          expect(JSON.stringify(editor.state.doc.toJSON()), `${kind.id} removed undo`).toBe(
            beforeJson,
          );
          redo1(editor);
          expect(JSON.stringify(editor.state.doc.toJSON()), `${kind.id} removed redo`).toBe(
            afterJson,
          );
        }
        // Accept deletes the removed block; Undo + Refuse keeps it.
        resolveInEditor(editor, "all", "accept");
        expect(editor.state.doc.textContent.trim(), `${kind.id} removed accept`).toBe("");
        undo1(editor);
        resolveInEditor(editor, "all", "reject");
        expect(editor.state.doc.textContent, `${kind.id} removed refuse`).toBe(
          "Proposed removed block.",
        );
      }

      // 2. Word-change added block (no GENERATED_MARK) stays an insertion Proposal.
      {
        const { editor } = openEd((b) =>
          b.insert(0, [
            blockProp("Word added block.", "insert", {
              propId: `${WORD_CHANGE_ID}1`,
              word: true,
            }),
          ]),
        );
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, 1, 1 + "Word added block.".length),
          ),
        );
        kind.run(editor);
        const props = proposalsIn(editor.state.doc);
        expect(props, `${kind.id} word-added`).toHaveLength(1);
        expect(props[0]?.block, `${kind.id} word-added kind`).toBe("insert");
        resolveInEditor(editor, "all", "reject");
        expect(editor.state.doc.textContent.trim(), `${kind.id} word-added refuse`).toBe("");
      }

      // 3. AI-added block keeps block Proposal in 1 step (no 1-Redo mismatch).
      {
        const { editor } = openEd((b) =>
          b.insert(0, [blockProp("AI added block.", "insert", { propId: "p-ai-add" })]),
        );
        const beforeJson = JSON.stringify(editor.state.doc.toJSON());
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, 1, 1 + "AI added block.".length),
          ),
        );
        kind.run(editor);
        const props = proposalsIn(editor.state.doc);
        expect(props, `${kind.id} ai-added`).toHaveLength(1);
        expect(props[0]?.block, `${kind.id} ai-added kind`).toBe("insert");
        const afterJson = JSON.stringify(editor.state.doc.toJSON());
        if (afterJson !== beforeJson) {
          undo1(editor);
          expect(JSON.stringify(editor.state.doc.toJSON()), `${kind.id} ai-added undo`).toBe(
            beforeJson,
          );
          redo1(editor);
          expect(JSON.stringify(editor.state.doc.toJSON()), `${kind.id} ai-added redo`).toBe(
            afterJson,
          );
        }
      }

      // 4. Paired block-kind change (paragraph deleted + heading inserted with same Proposal ID):
      // turning the inserted heading into another kind keeps Refuse restoring the original paragraph.
      {
        const { editor } = openEd((b) =>
          b.insert(0, [
            blockProp("Original paragraph.", "delete", { propId: "pair-1", req: "req-p" }),
            blockProp("Proposed heading.", "insert", {
              nodeName: "heading",
              level: 2,
              propId: "pair-1",
              req: "req-p",
            }),
          ]),
        );
        const hStart = editor.state.doc.child(0).nodeSize + 1;
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, hStart, hStart + "Proposed heading.".length),
          ),
        );
        kind.run(editor);
        resolveInEditor(editor, "all", "reject");
        expect(editor.state.doc.childCount, `${kind.id} pair refuse count`).toBe(1);
        expect(editor.state.doc.child(0).type.name, `${kind.id} pair refuse kind`).toBe(
          "paragraph",
        );
        expect(editor.state.doc.child(0).textContent, `${kind.id} pair refuse text`).toBe(
          "Original paragraph.",
        );
      }

      // 5. Collapsed rewritten paragraph stays hidden and preserves Proposal + 1 Undo/Redo.
      {
        const OLD = "HIDDEN_TURN_OLD";
        const NEW = "Visible turn line.";
        const { editor } = openEd((b) => b.insert(0, [rewrittenBlock(OLD, NEW)]));
        const beforeJson = JSON.stringify(editor.state.doc.toJSON());
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, 1 + OLD.length, 1 + OLD.length + NEW.length),
          ),
        );
        kind.run(editor);
        expect(isHiddenCovered(editor, OLD), `${kind.id} rewritten hidden`).toBe(true);
        expect(proposalsIn(editor.state.doc), `${kind.id} rewritten proposal`).toHaveLength(1);
        const afterJson = JSON.stringify(editor.state.doc.toJSON());
        if (afterJson !== beforeJson) {
          undo1(editor);
          expect(JSON.stringify(editor.state.doc.toJSON()), `${kind.id} rewritten undo`).toBe(
            beforeJson,
          );
          redo1(editor);
          expect(JSON.stringify(editor.state.doc.toJSON()), `${kind.id} rewritten redo`).toBe(
            afterJson,
          );
        }
      }
    }
  });

  // protects=visibleTextBetween, Outline headings, and Chart titles exclude hidden Proposal originals and .change-hidden blocks; fails_when=hidden old heading or paragraph words leak into Outline, Find pre-fill, or chart titles
  it("excludes hidden originals and .change-hidden blocks from visibleTextBetween, Outline headings, and Chart titles", () => {
    const OLD_H = "OLD_HIDDEN_HEADING";
    const NEW_H = "Harbour Traffic";
    const REMOVED_H = "REMOVED_SECTION_HEADING";
    const OLD_B = "OLD_BODY";
    const NEW_B = "Visible body.";
    const { editor } = openEd((b) => {
      const tbl = new Y.XmlElement("table");
      tbl.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-chart");
      const r0 = new Y.XmlElement("tableRow");
      for (const v of ["Quarter", "Ships"]) {
        const h = new Y.XmlElement("tableHeader");
        h.setAttribute("colspan", 1 as unknown as string);
        h.setAttribute("rowspan", 1 as unknown as string);
        h.insert(0, [plainP(v)]);
        r0.insert(r0.length, [h]);
      }
      const r1 = new Y.XmlElement("tableRow");
      for (const v of ["Q1", "42"]) {
        const c = new Y.XmlElement("tableCell");
        c.setAttribute("colspan", 1 as unknown as string);
        c.setAttribute("rowspan", 1 as unknown as string);
        c.insert(0, [plainP(v)]);
        r1.insert(r1.length, [c]);
      }
      const r2 = new Y.XmlElement("tableRow");
      for (const v of ["Q2", "58"]) {
        const c = new Y.XmlElement("tableCell");
        c.setAttribute("colspan", 1 as unknown as string);
        c.setAttribute("rowspan", 1 as unknown as string);
        c.insert(0, [plainP(v)]);
        r2.insert(r2.length, [c]);
      }
      tbl.insert(0, [r0, r1, r2]);
      b.insert(0, [
        rewrittenBlock(OLD_H, NEW_H, {
          nodeName: "heading",
          level: 2,
          propId: "sec-h",
          req: "req-sec",
        }),
        blockProp(REMOVED_H, "delete", {
          nodeName: "heading",
          level: 3,
          propId: "sec-del-h",
          req: "req-sec",
        }),
        rewrittenBlock(OLD_B, NEW_B, { propId: "sec-b", req: "req-sec" }),
        rewrittenBlock("OLD_TABLE_HEADING", NEW_H, {
          nodeName: "heading",
          level: 2,
          propId: "tbl-h",
          req: "req-tbl-h",
        }),
        tbl,
      ]);
    });

    // 1. visibleTextBetween across single paragraph and across blocks with .change-hidden block in between
    const h0Size = editor.state.doc.child(0).nodeSize;
    expect(visibleTextBetween(editor.state, 1, h0Size - 1)).toBe(NEW_H);
    const bodyEnd =
      h0Size + editor.state.doc.child(1).nodeSize + editor.state.doc.child(2).nodeSize - 1;
    expect(visibleTextBetween(editor.state, 1, bodyEnd, " ")).toBe(`${NEW_H} ${NEW_B}`);

    // 2. Outline headings show only visible NEW_H headings and omit .change-hidden REMOVED_H
    expect(outlineOf(editor).map((h) => h.text)).toEqual([NEW_H, NEW_H]);
    expect(shownHeadings(editor.state).map((h) => h.text)).toEqual([NEW_H, NEW_H]);

    // 3. Chart created from table below the rewritten heading gets only NEW_H as its title
    let cellPos = 1;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "Q1") {
        cellPos = pos + 1;
        return false;
      }
      return true;
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, cellPos)),
    );
    const chart = chartOfTable(editor.state, "en");
    expect(chart?.title).toBe(NEW_H);
    expect(chart?.title).not.toContain(OLD_H);
    expect(chart?.title).not.toContain(REMOVED_H);

    // 4. FindInMind skips hidden original heading and body text
    setFindQuery(editor, OLD_H);
    expect(findStateOf(editor).matches).toHaveLength(0);
    setFindQuery(editor, NEW_H);
    expect(findStateOf(editor).matches).toHaveLength(2);
  });

  // protects=inline marks, paragraph formatting, links, table row/col/header/delete actions, block commands, and Question fold preserve hidden Proposals and annotations with 1 Undo/Redo; fails_when=formatting or table/block actions expose hidden text or lose Proposals
  it("preserves hidden Proposals and annotations across formatting, links, tables, block commands, and Question fold", () => {
    // 1. Formatting + link on rewritten paragraph
    const OLD = "HIDDEN_FMT_OLD";
    const NEW = "Visible formatted line.";
    const fmtOps: readonly [string, (ed: Editor) => unknown][] = [
      ["bold", (ed) => ed.chain().focus().toggleBold().run()],
      ["italic", (ed) => ed.chain().focus().toggleItalic().run()],
      ["underline", (ed) => ed.chain().focus().toggleUnderline().run()],
      ["strike", (ed) => ed.chain().focus().toggleStrike().run()],
      ["code", (ed) => ed.chain().focus().toggleCode().run()],
      ["highlight", (ed) => ed.chain().focus().toggleHighlight().run()],
      ["superscript", (ed) => toggleRaise(ed, SUPERSCRIPT_MARK)],
      ["subscript", (ed) => toggleRaise(ed, SUBSCRIPT_MARK)],
      ["alignRight", (ed) => setAlign(ed, "right")],
      ["indent", (ed) => changeIndent(ed, 1)],
      ["firstLineIndent", (ed) => toggleFirstLineIndent(ed)],
      ["lineSpacing", (ed) => setLineSpacing(ed, 1.5)],
      ["spaceBefore", (ed) => toggleSpaceBefore(ed)],
      ["spaceAfter", (ed) => toggleSpaceAfter(ed)],
      ["link", (ed) => applyLink(ed, "https://example.com")],
    ];
    for (const [name, run] of fmtOps) {
      const { editor } = openEd((b) => b.insert(0, [rewrittenBlock(OLD, NEW)]));
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, 1 + OLD.length, 1 + OLD.length + 7),
        ),
      );
      run(editor);
      expect(isHiddenCovered(editor, OLD), name).toBe(true);
      expect(proposalsIn(editor.state.doc), name).toHaveLength(1);
    }

    // 2. Table actions on merged + rewritten cell + removed row + check mark (ZH)
    const buildTable = (b: Y.XmlFragment) => {
      const tbl = new Y.XmlElement("table");
      tbl.setAttribute(BLOCK_ID_ATTRIBUTE, "tbl-zh");
      const r0 = new Y.XmlElement("tableRow");
      const h0 = new Y.XmlElement("tableHeader");
      h0.setAttribute("colspan", 2 as unknown as string);
      h0.setAttribute("rowspan", 1 as unknown as string);
      h0.insert(0, [plainP("港口汇总表")]);
      r0.insert(0, [h0]);

      const r1 = new Y.XmlElement("tableRow");
      const c10 = new Y.XmlElement("tableCell");
      c10.setAttribute("colspan", 1 as unknown as string);
      c10.setAttribute("rowspan", 1 as unknown as string);
      c10.insert(0, [rewrittenBlock("隐藏旧单元格", "泊位甲新版", { propId: "cell-rw" })]);
      const c11 = new Y.XmlElement("tableCell");
      c11.setAttribute("colspan", 1 as unknown as string);
      c11.setAttribute("rowspan", 1 as unknown as string);
      c11.insert(0, [plainP("120")]);
      r1.insert(0, [c10, c11]);

      const r2 = new Y.XmlElement("tableRow");
      r2.setAttribute(PROPOSAL_ATTRIBUTE, {
        id: "row-del",
        request: "req-row",
        kind: "delete",
        target: targetHash("已删旧行999"),
      } as unknown as string);
      for (const v of ["已删旧行", "999"]) {
        const c = new Y.XmlElement("tableCell");
        c.setAttribute("colspan", 1 as unknown as string);
        c.setAttribute("rowspan", 1 as unknown as string);
        c.insert(0, [plainP(v)]);
        r2.insert(r2.length, [c]);
      }

      const r3 = new Y.XmlElement("tableRow");
      const c30 = new Y.XmlElement("tableCell");
      c30.setAttribute("colspan", 1 as unknown as string);
      c30.setAttribute("rowspan", 1 as unknown as string);
      const cp = new Y.XmlElement("paragraph");
      cp.setAttribute(BLOCK_ID_ATTRIBUTE, "chk-p");
      const ct = new Y.XmlText();
      ct.insert(0, "大潮出现在新月前后。", {
        [CLAIM_CHECK_MARK]: { id: "chk-1", state: "supported", text: "大潮出现在新月前后。" },
      });
      cp.insert(0, [ct]);
      c30.insert(0, [cp]);
      const c31 = new Y.XmlElement("tableCell");
      c31.setAttribute("colspan", 1 as unknown as string);
      c31.setAttribute("rowspan", 1 as unknown as string);
      c31.insert(0, [plainP("已核对")]);
      r3.insert(0, [c30, c31]);

      tbl.insert(0, [r0, r1, r2, r3]);
      b.insert(0, [tbl]);
    };

    for (const id of [
      "rowAbove",
      "rowBelow",
      "columnLeft",
      "columnRight",
      "headerRow",
      "totalRow",
      "totalColumn",
      "deleteRow",
      "deleteColumn",
      "deleteTable",
    ] as const) {
      const action = TABLE_ACTIONS.find((a) => a.id === id);
      if (!action) throw new Error(`Missing table action ${id}`);
      const { editor } = openEd(buildTable);
      let cellPos = 1;
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text?.includes("泊位甲新版")) {
          cellPos = pos + 1;
          return false;
        }
        return true;
      });
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, cellPos)),
      );
      const beforeJson = JSON.stringify(editor.state.doc.toJSON());
      expect(runTableAction(editor, action), id).toBe(true);
      if (id !== "deleteRow" && id !== "deleteColumn" && id !== "deleteTable") {
        expect(isHiddenCovered(editor, "隐藏旧单元格"), id).toBe(true);
        expect(
          proposalsIn(editor.state.doc).some((p) => p.id === "row-del"),
          id,
        ).toBe(true);
      }
      const afterJson = JSON.stringify(editor.state.doc.toJSON());
      undo1(editor);
      expect(JSON.stringify(editor.state.doc.toJSON()), `${id} undo`).toBe(beforeJson);
      redo1(editor);
      expect(JSON.stringify(editor.state.doc.toJSON()), `${id} redo`).toBe(afterJson);
    }

    // 3. Block commands + Question fold/unfold + delete folded Question
    {
      const { editor } = openEd((b) => {
        const q = new Y.XmlElement(QUESTION_BLOCK);
        q.setAttribute(BLOCK_ID_ATTRIBUTE, "q-1");
        const qt = new Y.XmlText();
        qt.insert(0, "Question text");
        q.insert(0, [qt]);
        const a = new Y.XmlElement(ANSWER_BLOCK);
        a.setAttribute(BLOCK_ID_ATTRIBUTE, "a-1");
        a.setAttribute("questionId", "q-1");
        a.setAttribute("state", "done");
        a.insert(0, [rewrittenBlock("HIDDEN_ANS_OLD", "Visible answer.")]);
        b.insert(0, [q, a, rewrittenBlock("HIDDEN_CTX_OLD", "Context line.", { id: "p-ctx" })]);
      });
      setContextFlag(editor, "p-ctx", false);
      expect(isHiddenCovered(editor, "HIDDEN_CTX_OLD")).toBe(true);
      toggleFold(editor, "q-1");
      expect(isHiddenCovered(editor, "HIDDEN_ANS_OLD")).toBe(true);
      toggleFold(editor, "q-1");
      expect(isHiddenCovered(editor, "HIDDEN_ANS_OLD")).toBe(true);
      toggleFold(editor, "q-1");
      yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();
      const beforeDel = JSON.stringify(editor.state.doc.toJSON());
      editor.commands.deleteBlock(0);
      expect(proposalsIn(editor.state.doc)).toHaveLength(1);
      undo1(editor);
      expect(JSON.stringify(editor.state.doc.toJSON())).toBe(beforeDel);
      editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
      editor.commands.deleteBlock();
      expect(proposalsIn(editor.state.doc)).toHaveLength(0);
    }
  });

  // protects=Turn into places block Proposal attributes on the highest wholly owned container so Accept and Refuse match CONTROL across bullet/numbered/nested lists, partial selections, multi-change lists, and AI-added lists; fails_when=Accept skips a turned waiting list or Refuse leaves pieces of an added list behind
  it("Turn into places block Proposals on the highest wholly owned node so Accept, Refuse, and Undo match CONTROL across lists", () => {
    const makeAttr = (id: string, kind: "insert" | "delete", text: string) =>
      ({
        id,
        request: `req-${id}`,
        kind,
        target: targetHash(kind === "delete" ? text : ""),
      }) as unknown as string;

    const listEl = (
      type: "bulletList" | "orderedList",
      items: string[],
      prop?: { id: string; kind: "insert" | "delete" },
    ): Y.XmlElement => {
      const list = new Y.XmlElement(type);
      list.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
      if (prop) list.setAttribute(PROPOSAL_ATTRIBUTE, makeAttr(prop.id, prop.kind, items.join("")));
      list.insert(
        0,
        items.map((text) => {
          const li = new Y.XmlElement("listItem");
          const p = plainP(text);
          if (prop?.kind === "insert") {
            const inner = new Y.XmlText();
            inner.insert(0, text, { [GENERATED_MARK]: {} });
            p.delete(0, p.length);
            p.insert(0, [inner]);
          }
          li.insert(0, [p]);
          return li;
        }),
      );
      return list;
    };

    const nestedRemovedList = (): Y.XmlElement => {
      const outer = new Y.XmlElement("bulletList");
      outer.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
      outer.setAttribute(PROPOSAL_ATTRIBUTE, makeAttr("nested", "delete", "OuterInner1Inner2"));
      const outerItem = new Y.XmlElement("listItem");
      const inner = new Y.XmlElement("bulletList");
      inner.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
      for (const word of ["Inner1", "Inner2"]) {
        const li = new Y.XmlElement("listItem");
        li.insert(0, [plainP(word)]);
        inner.insert(inner.length, [li]);
      }
      outerItem.insert(0, [plainP("Outer"), inner]);
      outer.insert(0, [outerItem]);
      return outer;
    };

    const twoChangeList = (): Y.XmlElement => {
      const list = new Y.XmlElement("bulletList");
      list.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
      const li0 = new Y.XmlElement("listItem");
      li0.setAttribute(PROPOSAL_ATTRIBUTE, makeAttr("ch1", "delete", "DropA"));
      li0.insert(0, [plainP("DropA")]);
      const li1 = new Y.XmlElement("listItem");
      li1.insert(0, [plainP("KeepB")]);
      const li2 = new Y.XmlElement("listItem");
      li2.setAttribute(PROPOSAL_ATTRIBUTE, makeAttr("ch2", "insert", ""));
      const p2 = plainP("");
      const t2 = new Y.XmlText();
      t2.insert(0, "AddC", { [GENERATED_MARK]: {} });
      p2.insert(0, [t2]);
      li2.insert(0, [p2]);
      list.insert(0, [li0, li1, li2]);
      return list;
    };

    const findPos = (editor: Editor, word: string): number => {
      let found = -1;
      editor.state.doc.descendants((node, pos) => {
        if (found < 0 && node.isTextblock && node.textContent.includes(word)) found = pos + 1;
        return found < 0;
      });
      if (found < 0) throw new Error(`missing "${word}"`);
      return found;
    };

    const textTokens = (editor: Editor): string[] => {
      const out: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.isTextblock) out.push(node.textContent);
        return !node.isTextblock;
      });
      return out;
    };

    const worlds: {
      name: string;
      build: (b: Y.XmlFragment) => void;
      fromWord: string;
      toWord: string;
    }[] = [
      {
        name: "removed bullet list (all)",
        build: (b) =>
          b.insert(0, [
            plainP("Top"),
            listEl("bulletList", ["Ga", "Gb", "Gc"], { id: "ch", kind: "delete" }),
            plainP("End"),
          ]),
        fromWord: "Ga",
        toWord: "Gc",
      },
      {
        name: "removed bullet list (one item)",
        build: (b) =>
          b.insert(0, [
            plainP("Top"),
            listEl("bulletList", ["Ga", "Gb", "Gc"], { id: "ch", kind: "delete" }),
            plainP("End"),
          ]),
        fromWord: "Gb",
        toWord: "Gb",
      },
      {
        name: "Top + removed bullet list",
        build: (b) =>
          b.insert(0, [
            plainP("Top"),
            listEl("bulletList", ["Ga", "Gb"], { id: "ch", kind: "delete" }),
            plainP("End"),
          ]),
        fromWord: "Top",
        toWord: "Gb",
      },
      {
        name: "removed ordered list (all)",
        build: (b) =>
          b.insert(0, [
            plainP("Top"),
            listEl("orderedList", ["Oa", "Ob", "Oc"], { id: "och", kind: "delete" }),
            plainP("End"),
          ]),
        fromWord: "Oa",
        toWord: "Oc",
      },
      {
        name: "removed ordered list (one item)",
        build: (b) =>
          b.insert(0, [
            plainP("Top"),
            listEl("orderedList", ["Oa", "Ob", "Oc"], { id: "och", kind: "delete" }),
            plainP("End"),
          ]),
        fromWord: "Ob",
        toWord: "Ob",
      },
      {
        name: "Top + removed ordered list",
        build: (b) =>
          b.insert(0, [
            plainP("Top"),
            listEl("orderedList", ["Oa", "Ob"], { id: "och", kind: "delete" }),
            plainP("End"),
          ]),
        fromWord: "Top",
        toWord: "Ob",
      },
      {
        name: "removed nested list (all)",
        build: (b) => b.insert(0, [plainP("Top"), nestedRemovedList(), plainP("End")]),
        fromWord: "Outer",
        toWord: "Inner2",
      },
      {
        name: "removed nested list (one inner item)",
        build: (b) => b.insert(0, [plainP("Top"), nestedRemovedList(), plainP("End")]),
        fromWord: "Inner1",
        toWord: "Inner1",
      },
      {
        name: "list with two different waiting changes",
        build: (b) => b.insert(0, [plainP("Top"), twoChangeList(), plainP("End")]),
        fromWord: "DropA",
        toWord: "AddC",
      },
      {
        name: "AI-added bullet list (all)",
        build: (b) =>
          b.insert(0, [
            plainP("Top"),
            listEl("bulletList", ["Na", "Nb"], { id: "add", kind: "insert" }),
            plainP("End"),
          ]),
        fromWord: "Na",
        toWord: "Nb",
      },
      {
        name: "AI-added ordered list (all)",
        build: (b) =>
          b.insert(0, [
            plainP("Top"),
            listEl("orderedList", ["Ma", "Mb"], { id: "addo", kind: "insert" }),
            plainP("End"),
          ]),
        fromWord: "Ma",
        toWord: "Mb",
      },
    ];

    const kinds = TURN_INTO.filter((k) =>
      ["text", "heading-1", "bullet-list", "ordered-list", "quote"].includes(k.id),
    );

    for (const world of worlds) {
      // Compute CONTROL outcomes (Accept and Refuse without Turn into).
      const controlOutcome = (decision: "accept" | "reject"): string[] => {
        const { editor } = openEd(world.build);
        resolveInEditor(editor, "all", decision);
        expect(proposalsIn(editor.state.doc)).toHaveLength(0);
        return textTokens(editor);
      };
      const expectedAccept = controlOutcome("accept");
      const expectedReject = controlOutcome("reject");

      for (const kind of kinds) {
        // Accept + 1-step Undo check
        {
          const { editor } = openEd(world.build);
          const beforeJson = JSON.stringify(editor.state.doc.toJSON());
          const beforeCount = proposalsIn(editor.state.doc).length;
          editor.view.dispatch(
            editor.state.tr.setSelection(
              TextSelection.create(
                editor.state.doc,
                findPos(editor, world.fromWord),
                findPos(editor, world.toWord) + 2,
              ),
            ),
          );
          kind.run(editor);
          expect(
            proposalsIn(editor.state.doc).length,
            `${world.name} > ${kind.id} keeps proposal count`,
          ).toBe(beforeCount);
          const afterTurnJson = JSON.stringify(editor.state.doc.toJSON());
          undo1(editor);
          expect(
            JSON.stringify(editor.state.doc.toJSON()),
            `${world.name} > ${kind.id} 1 Undo`,
          ).toBe(beforeJson);
          redo1(editor);
          expect(
            JSON.stringify(editor.state.doc.toJSON()),
            `${world.name} > ${kind.id} 1 Redo`,
          ).toBe(afterTurnJson);
          resolveInEditor(editor, "all", "accept");
          expect(
            proposalsIn(editor.state.doc),
            `${world.name} > ${kind.id} accept leaves 0 waiting`,
          ).toHaveLength(0);
          expect(textTokens(editor), `${world.name} > ${kind.id} accept matches CONTROL`).toEqual(
            expectedAccept,
          );
        }

        // Refuse check
        {
          const { editor } = openEd(world.build);
          editor.view.dispatch(
            editor.state.tr.setSelection(
              TextSelection.create(
                editor.state.doc,
                findPos(editor, world.fromWord),
                findPos(editor, world.toWord) + 2,
              ),
            ),
          );
          kind.run(editor);
          resolveInEditor(editor, "all", "reject");
          expect(
            proposalsIn(editor.state.doc),
            `${world.name} > ${kind.id} reject leaves 0 waiting`,
          ).toHaveLength(0);
          expect(textTokens(editor), `${world.name} > ${kind.id} reject matches CONTROL`).toEqual(
            expectedReject,
          );
        }
      }
    }
  });
});

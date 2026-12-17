/**
 * Real bound-editor + real Y.UndoManager tests for Undo after a staged Proposal rollback
 * (#4392, comment 7762253550):
 * - Item 3: Undo after a rollback must never leave an empty AI-shell paragraph/list/table or
 *   revive a pending paragraph whose request has ended; it gives the Note before the writing plus
 *   the User's own edits, with Redo cleanly restoring User edits only.
 * - Item 4: Selecting an AI word in a pending writing (block, split block, inline insert,
 *   cross-line, or two windows), typing over it, Stopping, and pressing Undo must never bring the
 *   AI's word back as plain Note text in AI style (or pending).
 * Covers live sessions, two open windows, and after a restart, in English and Simplified Chinese.
 */
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
import { MyNotesHistory } from "../../src/renderer/src/editor/myNotes";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { markKeyOf } from "../../src/shared/markKeys";
import { diffStateVectors, type StagedClockRanges } from "../../src/shared/proposalRollback";
import {
  pendingProposals,
  recordProposalRequest,
  resolveProposals,
} from "../../src/shared/proposals";
import { boundEditorTo, pressEnter, typeText } from "../helpers/editor";

const REQUEST = "req-staged-undo";

function makeParagraph(
  id: string,
  text: string,
  opts?: { generated?: boolean; proposalId?: string; request?: string },
): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  if (opts?.proposalId) {
    setProposal(
      p,
      blockProposal({ id: opts.proposalId, request: opts.request ?? REQUEST }, "insert", ""),
    );
  }
  const xmlText = new Y.XmlText();
  if (text.length > 0) {
    xmlText.insert(0, text, opts?.generated ? { [GENERATED_MARK]: {} } : {});
  }
  p.insert(0, [xmlText]);
  return p;
}

function makeList(id: string, items: readonly string[], proposalId: string): Y.XmlElement {
  const list = new Y.XmlElement("bulletList");
  list.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  setProposal(list, blockProposal({ id: proposalId, request: REQUEST }, "insert", ""));
  list.insert(
    0,
    items.map((text, idx) => {
      const item = new Y.XmlElement("listItem");
      item.insert(0, [makeParagraph(`${id}-li-${idx}`, text, { generated: true })]);
      return item;
    }),
  );
  return list;
}

function makeTable(
  id: string,
  rows: readonly (readonly string[])[],
  proposalId: string,
): Y.XmlElement {
  const table = new Y.XmlElement("table");
  table.setAttribute(BLOCK_ID_ATTRIBUTE, id);
  setProposal(table, blockProposal({ id: proposalId, request: REQUEST }, "insert", ""));
  table.insert(
    0,
    rows.map((cells, r) => {
      const row = new Y.XmlElement("tableRow");
      row.insert(
        0,
        cells.map((text, c) => {
          const cell = new Y.XmlElement("tableCell");
          cell.insert(0, [makeParagraph(`${id}-r${r}-c${c}`, text, { generated: true })]);
          return cell;
        }),
      );
      return row;
    }),
  );
  return table;
}

function pressBackspace(editor: Editor): void {
  const event = {
    type: "keydown",
    key: "Backspace",
    keyCode: 8,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    preventDefault() {},
    getModifierState: () => false,
  };
  const handled = editor.state.plugins.some((plugin) =>
    plugin.props.handleKeyDown?.call(plugin, editor.view, event as never),
  );
  if (!handled) {
    const { from, to } = editor.state.selection;
    if (from < to) editor.view.dispatch(editor.state.tr.delete(from, to));
  }
}

function paragraphsOf(editor: Editor): string[] {
  const out: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isTextblock) {
      out.push(node.textContent);
      return false;
    }
    return true;
  });
  return out;
}

function topBlockTypesOf(editor: Editor): string[] {
  const out: string[] = [];
  editor.state.doc.forEach((child) => {
    out.push(child.type.name);
  });
  return out;
}

function generatedTextIn(editor: Editor): string {
  let out = "";
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text && node.marks.some((m) => m.type.name === GENERATED_MARK)) {
      out += node.text;
    }
    return true;
  });
  return out;
}

function setCursorAt(editor: Editor, needle: string, offsetInside = 0): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isTextblock) return found < 0;
    const idx = node.textContent.indexOf(needle);
    if (idx >= 0) {
      found = pos + 1 + idx + offsetInside;
      return false;
    }
    return true;
  });
  if (found < 0) {
    throw new Error(`Needle "${needle}" not found in "${paragraphsOf(editor).join("\n")}"`);
  }
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found)));
  return found;
}

function selectWord(editor: Editor, word: string): void {
  const from = setCursorAt(editor, word, 0);
  const to = from + word.length;
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
}

function selectBetween(
  editor: Editor,
  startNeedle: string,
  startOffset: number,
  endNeedle: string,
  endOffset: number,
): void {
  const from = setCursorAt(editor, startNeedle, startOffset);
  const to = setCursorAt(editor, endNeedle, endOffset);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
}

function stopCapturing(editor: Editor): void {
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();
}

interface UndoHarness {
  core: Y.Doc;
  coreBlocks: Y.XmlFragment;
  docs: Y.Doc[];
  editors: Editor[];
  doc: Y.Doc;
  editor: Editor;
  staged: StagedClockRanges;
  sync(): void;
  rollback(): void;
  reopenAfterRestart(): { doc: Y.Doc; editor: Editor };
  destroy(): void;
}

function createUndoHarness(
  setupInitial: (blocks: Y.XmlFragment) => void,
  stageWriting: (blocks: Y.XmlFragment) => void,
  windowCount = 1,
): UndoHarness {
  const core = new Y.Doc();
  const coreBlocks = core.getXmlFragment(MIND_CONTENT_FIELD);
  core.transact(() => setupInitial(coreBlocks));

  const docs: Y.Doc[] = [];
  const editors: Editor[] = [];
  for (let i = 0; i < windowCount; i++) {
    const d = new Y.Doc();
    Y.applyUpdate(d, Y.encodeStateAsUpdate(core), "from-core");
    const ed = boundEditorTo(d, [ProposalReview, MyNotesHistory]);
    docs.push(d);
    editors.push(ed);
  }

  const sync = () => {
    for (const d of docs) Y.applyUpdate(core, Y.encodeStateAsUpdate(d), "from-editor");
    const state = Y.encodeStateAsUpdate(core);
    for (const d of docs) Y.applyUpdate(d, state, "from-core");
  };

  // Stage writing AFTER the editor is open, as happens during a live Note conversation.
  const before = Y.decodeStateVector(Y.encodeStateVector(core));
  core.transact(() => {
    recordProposalRequest(core, REQUEST, {
      source: "outside-agent",
      agent: "Codex",
      pairingId: "pair-1",
      createdAt: "2026-12-17T00:00:00.000Z",
      staging: true,
    });
    stageWriting(coreBlocks);
  });
  const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
  const stagedState = Y.encodeStateAsUpdate(core);
  for (const d of docs) Y.applyUpdate(d, stagedState, "from-core");

  const rollback = () => {
    sync();
    core.transact(() => {
      resolveProposals(coreBlocks, (ref) => ref.request === REQUEST, "reject", undefined, staged);
    });
    const rolledState = Y.encodeStateAsUpdate(core);
    for (const d of docs) Y.applyUpdate(d, rolledState, "from-core");
  };

  const extraDocs: Y.Doc[] = [];
  const extraEditors: Editor[] = [];
  const reopenAfterRestart = () => {
    sync();
    const freshDoc = new Y.Doc();
    Y.applyUpdate(freshDoc, Y.encodeStateAsUpdate(core), "from-core");
    const freshEditor = boundEditorTo(freshDoc, [ProposalReview, MyNotesHistory]);
    extraDocs.push(freshDoc);
    extraEditors.push(freshEditor);
    return { doc: freshDoc, editor: freshEditor };
  };

  const destroy = () => {
    for (const each of extraEditors) each.destroy();
    for (const each of extraDocs) each.destroy();
    for (const each of editors) each.destroy();
    for (const each of docs) each.destroy();
    core.destroy();
  };

  const doc = docs[0];
  const editor = editors[0];
  if (!doc || !editor) throw new Error("Expected at least one editor");
  return {
    core,
    coreBlocks,
    docs,
    editors,
    doc,
    editor,
    staged,
    sync,
    rollback,
    reopenAfterRestart,
    destroy,
  };
}

const LANGUAGES = [
  {
    lang: "en",
    opening: "Opening harbour note.",
    aiBlock: "Alpha beta gamma.",
    aiWord: "beta",
    userInsert: "MY_EDIT",
    userAfter: " EXTRA",
    userBefore: " User pre-note.",
    inlineBefore: "The ferry carried ",
    inlineAi: "212,000 ",
    inlineAiWord: "212,000",
    inlineAfter: "passengers.",
    inlineReplace: "many",
    listItems: ["alpha one", "bravo two"],
    tableRows: [
      ["alpha", "bravo"],
      ["charlie", "delta"],
    ],
  },
  {
    lang: "zh-CN",
    opening: "开篇港口笔记。",
    aiBlock: "甲词 乙词 丙词。",
    aiWord: "乙词",
    userInsert: "我的修改",
    userAfter: " 追加",
    userBefore: " 用户前注。",
    inlineBefore: "渡轮运送了",
    inlineAi: "二十一万名",
    inlineAiWord: "二十一万",
    inlineAfter: "乘客。",
    inlineReplace: "众多",
    listItems: ["甲项内容", "乙项内容"],
    tableRows: [
      ["甲格", "乙格"],
      ["丙格", "丁格"],
    ],
  },
] as const;

describe("Undo after staged Proposal rollback (#4392 comment 7762253550)", () => {
  for (const fx of LANGUAGES) {
    // protects=Item 3a: typing inside a pending AI paragraph, rolling back on Stop, then pressing Undo removes User's text without leaving an empty AI-shell paragraph, and Redo restores User's text with no AI words or pending Proposals; fails_when=Undo leaves an empty paragraph or Redo revives AI text
    it(`Item 3a (${fx.lang}): type inside pending paragraph -> Stop -> Undo -> Redo -> Undo (live and after restart)`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        setCursorAt(h.editor, fx.aiWord, 0);
        typeText(h.editor, fx.userInsert);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        // Undo removes User's edit AND the emptied AI-shell paragraph.
        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        // Redo restores User's edit cleanly with zero AI words and zero pending Proposals.
        expect(h.editor.commands.redo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        // Undo again returns cleanly to the opening line.
        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);

        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([fx.opening]);
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
        expect(generatedTextIn(reopened.editor)).toBe("");
      } finally {
        h.destroy();
      }
    });

    // protects=Item 3b: pressing Enter inside a pending AI paragraph (splitting under editor's client), then selecting and replacing an AI word in the split paragraph, Stopping, and pressing Undo never leaves an empty paragraph and never revives a pending paragraph or rewritten AI word; fails_when=editor-rewritten AI text or split pending paragraph comes back on Undo
    it(`Item 3b (${fx.lang}): Enter + separate replace of rewritten AI word -> Stop -> Undo -> Redo -> Undo`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        setCursorAt(h.editor, fx.aiWord, 0);
        pressEnter(h.editor);
        stopCapturing(h.editor);
        // Now select the AI word in the split paragraph (rewritten under editor's Yjs client!) and type over it.
        selectWord(h.editor, fx.aiWord);
        typeText(h.editor, fx.userInsert);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        // First Undo removes User's edit AND the emptied split paragraph, without reviving fx.aiWord.
        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.aiWord);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        // Any further Undo steps must never revive p-ai or AI text.
        while (h.editor.commands.undo()) {
          h.sync();
          expect(pendingProposals(h.coreBlocks)).toEqual([]);
          expect(generatedTextIn(h.editor)).toBe("");
        }
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);

        // Redo restores User's edit cleanly with no AI word.
        expect(h.editor.commands.redo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.aiWord);
        expect(generatedTextIn(h.editor)).toBe("");
        expect(pendingProposals(h.coreBlocks)).toEqual([]);

        // Undo again returns to opening.
        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([fx.opening]);
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Item 3c: Backspace-joining a pending AI paragraph into User's line, rolling back on Stop, then pressing Undo never revives a pending paragraph or AI words and leaves no ghost step; fails_when=Undo restores the deleted pending block or AI text
    it(`Item 3c (${fx.lang}): Backspace join from pending paragraph into User line -> Stop -> Undo never revives pending paragraph`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        setCursorAt(h.editor, fx.aiBlock, 0);
        pressBackspace(h.editor);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");
        // The pure AI-join step is pruned completely so Undo does not stay falsely enabled.
        expect(yUndoPluginKey.getState(h.editor.state)?.undoManager.canUndo()).toBe(false);
        expect(h.editor.commands.undo()).toBe(false);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);

        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([fx.opening]);
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Item 3d: typing in a pending bulletList (two items) and a pending table, Stopping, then pressing Undo removes emptied list items and emptied AI-shell lists/tables cleanly; fails_when=empty list or empty table shell remains after Undo
    it(`Item 3d (${fx.lang}): pending bulletList and table shells drop cleanly when emptied by Undo (with Redo)`, () => {
      // Bullet list with edits in two items.
      const hList = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) => blocks.insert(blocks.length, [makeList("lst-1", fx.listItems, "prop-list")]),
      );
      try {
        stopCapturing(hList.editor);
        setCursorAt(hList.editor, fx.listItems[0], 0);
        typeText(hList.editor, fx.userInsert);
        stopCapturing(hList.editor);
        setCursorAt(hList.editor, fx.listItems[1], 0);
        typeText(hList.editor, fx.userAfter.trim());
        stopCapturing(hList.editor);

        hList.rollback();
        expect(paragraphsOf(hList.editor)).toEqual([
          fx.opening,
          fx.userInsert,
          fx.userAfter.trim(),
        ]);
        expect(topBlockTypesOf(hList.editor)).toEqual(["paragraph", "bulletList"]);

        // Undo 1 empties bullet 2 -> drops bullet 2, keeps bullet 1.
        expect(hList.editor.commands.undo()).toBe(true);
        hList.sync();
        expect(paragraphsOf(hList.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(topBlockTypesOf(hList.editor)).toEqual(["paragraph", "bulletList"]);

        // Undo 2 empties bullet 1 -> drops entire bulletList shell.
        expect(hList.editor.commands.undo()).toBe(true);
        hList.sync();
        expect(paragraphsOf(hList.editor)).toEqual([fx.opening]);
        expect(topBlockTypesOf(hList.editor)).toEqual(["paragraph"]);
        expect(generatedTextIn(hList.editor)).toBe("");
        expect(pendingProposals(hList.coreBlocks)).toEqual([]);

        // Redo 1 & Redo 2 restore User's two bullets cleanly with no AI text.
        expect(hList.editor.commands.redo()).toBe(true);
        expect(paragraphsOf(hList.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(hList.editor.commands.redo()).toBe(true);
        expect(paragraphsOf(hList.editor)).toEqual([
          fx.opening,
          fx.userInsert,
          fx.userAfter.trim(),
        ]);
        expect(generatedTextIn(hList.editor)).toBe("");
        expect(pendingProposals(hList.coreBlocks)).toEqual([]);
      } finally {
        hList.destroy();
      }

      // Table with edit in one cell.
      const hTable = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) => blocks.insert(blocks.length, [makeTable("tbl-1", fx.tableRows, "prop-tbl")]),
      );
      try {
        stopCapturing(hTable.editor);
        setCursorAt(hTable.editor, fx.tableRows[1][0], 0);
        typeText(hTable.editor, fx.userInsert);
        stopCapturing(hTable.editor);

        hTable.rollback();
        expect(topBlockTypesOf(hTable.editor)).toEqual(["paragraph", "table"]);
        expect(paragraphsOf(hTable.editor)).toContain(fx.userInsert);

        // Undo empties the table -> drops the entire table shell.
        expect(hTable.editor.commands.undo()).toBe(true);
        hTable.sync();
        expect(paragraphsOf(hTable.editor)).toEqual([fx.opening]);
        expect(topBlockTypesOf(hTable.editor)).toEqual(["paragraph"]);
        expect(generatedTextIn(hTable.editor)).toBe("");
        expect(pendingProposals(hTable.coreBlocks)).toEqual([]);

        // Redo restores the 1-row table with User's text only.
        expect(hTable.editor.commands.redo()).toBe(true);
        expect(topBlockTypesOf(hTable.editor)).toEqual(["paragraph", "table"]);
        expect(paragraphsOf(hTable.editor)).toContain(fx.userInsert);
        expect(generatedTextIn(hTable.editor)).toBe("");
      } finally {
        hTable.destroy();
      }
    });

    // protects=Item 3e: typing before Stop and typing again in the kept shell after Stop undoes the post-Stop edit first (keeping the shell) and only drops the shell once the pre-Stop edit is undone, with Redo restoring both in order; fails_when=shell is dropped while still non-empty or Redo loses post-Stop edit
    it(`Item 3e (${fx.lang}): edit before Stop + edit after Stop in kept shell -> Undo twice -> Redo twice`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        setCursorAt(h.editor, fx.aiWord, 0);
        typeText(h.editor, fx.userInsert);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);

        // User types more text into the kept shell AFTER Stop.
        setCursorAt(h.editor, fx.userInsert, fx.userInsert.length);
        typeText(h.editor, fx.userAfter);
        stopCapturing(h.editor);
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, `${fx.userInsert}${fx.userAfter}`]);

        // Undo 1: removes post-Stop text, keeps shell with pre-Stop text.
        expect(h.editor.commands.undo()).toBe(true);
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);

        // Undo 2: removes pre-Stop text and drops now-empty shell.
        expect(h.editor.commands.undo()).toBe(true);
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);

        // Redo 1: restores shell + pre-Stop text.
        expect(h.editor.commands.redo()).toBe(true);
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);

        // Redo 2: restores post-Stop text inside the revived shell.
        expect(h.editor.commands.redo()).toBe(true);
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, `${fx.userInsert}${fx.userAfter}`]);
        expect(generatedTextIn(h.editor)).toBe("");
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Item 3f: rolling back and undoing in a Note that was completely empty before AI writing keeps a valid single empty paragraph (replacing an emptied sole bulletList with a paragraph) and never crashes ProseMirror; fails_when=deleting the sole block leaves an invalid doc or an empty bullet list
    it(`Item 3f (${fx.lang}): empty Note before AI writing stays a valid single empty paragraph after Undo`, () => {
      const hPara = createUndoHarness(
        () => {},
        (blocks) =>
          blocks.insert(0, [
            makeParagraph("p-sole", fx.aiBlock, { generated: true, proposalId: "prop-sole" }),
          ]),
      );
      try {
        stopCapturing(hPara.editor);
        selectWord(hPara.editor, fx.aiWord);
        typeText(hPara.editor, fx.userInsert);
        stopCapturing(hPara.editor);
        hPara.rollback();
        expect(paragraphsOf(hPara.editor)).toEqual([fx.userInsert]);
        expect(hPara.editor.commands.undo()).toBe(true);
        expect(topBlockTypesOf(hPara.editor)).toEqual(["paragraph"]);
        expect(paragraphsOf(hPara.editor)).toEqual([""]);
        expect(generatedTextIn(hPara.editor)).toBe("");
      } finally {
        hPara.destroy();
      }

      const hList = createUndoHarness(
        () => {},
        (blocks) => blocks.insert(0, [makeList("lst-sole", fx.listItems, "prop-sole-list")]),
      );
      try {
        stopCapturing(hList.editor);
        setCursorAt(hList.editor, fx.listItems[0], 0);
        typeText(hList.editor, fx.userInsert);
        stopCapturing(hList.editor);
        hList.rollback();
        expect(topBlockTypesOf(hList.editor)).toEqual(["bulletList"]);
        expect(hList.editor.commands.undo()).toBe(true);
        expect(topBlockTypesOf(hList.editor)).toEqual(["paragraph"]);
        expect(paragraphsOf(hList.editor)).toEqual([""]);
        expect(generatedTextIn(hList.editor)).toBe("");
      } finally {
        hList.destroy();
      }
    });

    // protects=Item 4a: selecting an AI word in a pending block writing, typing over it, Stopping, then pressing Undo never brings the AI word back as plain Note text in AI style (and Redo brings back only User's word); fails_when=Undo restores the deleted AI word with GENERATED_MARK
    it(`Item 4a (${fx.lang}): type over AI word in pending block -> Stop -> Undo -> Redo -> Undo does not revive AI word`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        selectWord(h.editor, fx.aiWord);
        typeText(h.editor, fx.userInsert);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.aiWord);
        expect(generatedTextIn(h.editor)).toBe("");
        expect(pendingProposals(h.coreBlocks)).toEqual([]);

        expect(h.editor.commands.redo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening, fx.userInsert]);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.aiWord);
        expect(generatedTextIn(h.editor)).toBe("");

        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([fx.opening]);
        expect(generatedTextIn(reopened.editor)).toBe("");
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Item 4b: selecting an AI word in a pending inline insert, typing over it, Stopping, then pressing Undo never brings the AI word back as plain Note text or pending Proposal; fails_when=Undo restores the deleted inline AI word
    it(`Item 4b (${fx.lang}): type over AI word in pending inline insert -> Stop -> Undo -> Redo -> Undo`, () => {
      const insertAttr = { id: "prop-inline-1", request: REQUEST, summary: "" };
      const h = createUndoHarness(
        (blocks) =>
          blocks.insert(0, [makeParagraph("p-inline", `${fx.inlineBefore}${fx.inlineAfter}`)]),
        (blocks) => {
          const p = blocks.get(0);
          if (!(p instanceof Y.XmlElement)) throw new Error("Expected paragraph");
          const text = p.get(0);
          if (!(text instanceof Y.XmlText)) throw new Error("Expected XmlText");
          text.insert(fx.inlineBefore.length, fx.inlineAi, {
            [GENERATED_MARK]: {},
            [markKeyOf(PROPOSAL_INSERT_MARK, insertAttr.id)]: insertAttr,
          });
        },
      );
      try {
        stopCapturing(h.editor);
        selectWord(h.editor, fx.inlineAiWord);
        typeText(h.editor, fx.inlineReplace);
        stopCapturing(h.editor);

        h.rollback();
        expect(paragraphsOf(h.editor).join("\n")).toContain(fx.inlineReplace);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.inlineAiWord);
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
        expect(generatedTextIn(h.editor)).toBe("");

        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([`${fx.inlineBefore}${fx.inlineAfter}`]);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.inlineAiWord);
        expect(generatedTextIn(h.editor)).toBe("");
        expect(pendingProposals(h.coreBlocks)).toEqual([]);

        expect(h.editor.commands.redo()).toBe(true);
        h.sync();
        expect(paragraphsOf(h.editor).join("\n")).toContain(fx.inlineReplace);
        expect(paragraphsOf(h.editor).join("\n")).not.toContain(fx.inlineAiWord);
        expect(generatedTextIn(h.editor)).toBe("");

        expect(h.editor.commands.undo()).toBe(true);
        h.sync();
        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([`${fx.inlineBefore}${fx.inlineAfter}`]);
        expect(generatedTextIn(reopened.editor)).toBe("");
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Item 4c: cross-paragraph edit spanning User's line into pending AI line, and inline replacement spanning User's deleted words + AI's inserted words, both restore User's deleted words on Undo without reviving AI words or pending marks; fails_when=Undo loses User's original deleted text or revives AI text
    it(`Item 4c (${fx.lang}): cross-line and inline-replacement edits restore User text on Undo without reviving AI text`, () => {
      // Cross-paragraph selection from User's line into pending AI line.
      const hCross = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(hCross.editor);
        selectBetween(hCross.editor, fx.opening, 2, fx.aiBlock, 2);
        typeText(hCross.editor, fx.userInsert);
        stopCapturing(hCross.editor);

        hCross.rollback();
        expect(paragraphsOf(hCross.editor)).toEqual([`${fx.opening.slice(0, 2)}${fx.userInsert}`]);
        expect(pendingProposals(hCross.coreBlocks)).toEqual([]);

        // Undo restores the User's original opening line whole, WITHOUT reviving p-ai or AI text!
        expect(hCross.editor.commands.undo()).toBe(true);
        hCross.sync();
        expect(paragraphsOf(hCross.editor)).toEqual([fx.opening]);
        expect(generatedTextIn(hCross.editor)).toBe("");
        expect(pendingProposals(hCross.coreBlocks)).toEqual([]);
      } finally {
        hCross.destroy();
      }

      // Inline replacement: PROPOSAL_DELETE_MARK on User's words + PROPOSAL_INSERT_MARK on AI words.
      const hInline = createUndoHarness(
        (blocks) =>
          blocks.insert(0, [makeParagraph("p-inline", `${fx.inlineBefore}${fx.inlineAfter}`)]),
        (blocks) => {
          const p = blocks.get(0);
          if (!(p instanceof Y.XmlElement)) throw new Error("Expected paragraph");
          const text = p.get(0);
          if (!(text instanceof Y.XmlText)) throw new Error("Expected XmlText");
          text.format(0, fx.inlineBefore.length, {
            [markKeyOf(PROPOSAL_DELETE_MARK, "inl-rep")]: { id: "inl-rep", request: REQUEST },
          });
          text.insert(fx.inlineBefore.length, fx.inlineAi, {
            [GENERATED_MARK]: {},
            [markKeyOf(PROPOSAL_INSERT_MARK, "inl-rep")]: { id: "inl-rep", request: REQUEST },
          });
        },
      );
      try {
        stopCapturing(hInline.editor);
        selectBetween(hInline.editor, fx.inlineBefore, 1, fx.inlineAi, fx.inlineAiWord.length);
        typeText(hInline.editor, fx.inlineReplace);
        stopCapturing(hInline.editor);

        hInline.rollback();
        expect(pendingProposals(hInline.coreBlocks)).toEqual([]);
        expect(generatedTextIn(hInline.editor)).toBe("");

        expect(hInline.editor.commands.undo()).toBe(true);
        hInline.sync();
        expect(paragraphsOf(hInline.editor)).toEqual([`${fx.inlineBefore}${fx.inlineAfter}`]);
        expect(generatedTextIn(hInline.editor)).toBe("");
        expect(pendingProposals(hInline.coreBlocks)).toEqual([]);
      } finally {
        hInline.destroy();
      }
    });

    // protects=Item 4d: when the User deletes an entire pending paragraph before Stop (leaving zero pending Proposals in the doc at rollback time), Undo still never revives that deleted pending paragraph or its AI words; fails_when=empty resolved set skips recording the rollback
    it(`Item 4d (${fx.lang}): deleting the whole pending paragraph before Stop -> Stop -> Undo never revives it`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
      );
      try {
        stopCapturing(h.editor);
        selectBetween(h.editor, fx.opening, fx.opening.length, fx.aiBlock, fx.aiBlock.length);
        pressBackspace(h.editor);
        stopCapturing(h.editor);
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);

        h.rollback();
        expect(h.editor.commands.undo()).toBe(false);
        h.sync();
        expect(paragraphsOf(h.editor)).toEqual([fx.opening]);
        expect(generatedTextIn(h.editor)).toBe("");
        expect(pendingProposals(h.coreBlocks)).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Item 4e: in two open windows sharing one kept AI-shell, Window 1 Undo keeps the shell while Window 2's text remains, and Window 2 Undo drops the shell once empty (live and after restart); fails_when=first window drops second window's text or AI word returns in either window
    it(`Item 4e (${fx.lang}): two open windows editing one pending block -> Stop -> Undo in each window + restart`, () => {
      const h = createUndoHarness(
        (blocks) => blocks.insert(0, [makeParagraph("p-open", fx.opening)]),
        (blocks) =>
          blocks.insert(blocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]),
        2,
      );
      try {
        const ed1 = h.editors[0];
        const ed2 = h.editors[1];
        if (!ed1 || !ed2) throw new Error("Expected two editors");

        stopCapturing(ed1);
        selectWord(ed1, fx.aiWord);
        typeText(ed1, fx.userInsert);
        stopCapturing(ed1);
        h.sync();

        stopCapturing(ed2);
        setCursorAt(ed2, fx.aiBlock.slice(-2), 2);
        typeText(ed2, fx.userAfter);
        stopCapturing(ed2);

        h.rollback();
        expect(paragraphsOf(ed1)).toEqual([fx.opening, `${fx.userInsert}${fx.userAfter}`]);
        expect(paragraphsOf(ed2)).toEqual([fx.opening, `${fx.userInsert}${fx.userAfter}`]);

        // Window 1 Undo removes W1's text, does NOT revive aiWord, and keeps p-ai because W2's text stays.
        expect(ed1.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(ed1)).toEqual([fx.opening, fx.userAfter]);
        expect(paragraphsOf(ed2)).toEqual([fx.opening, fx.userAfter]);
        expect(generatedTextIn(ed1)).toBe("");

        // Window 2 Undo removes W2's text AND drops the now-empty AI shell in both windows.
        expect(ed2.commands.undo()).toBe(true);
        h.sync();
        expect(paragraphsOf(ed1)).toEqual([fx.opening]);
        expect(paragraphsOf(ed2)).toEqual([fx.opening]);
        expect(generatedTextIn(ed1)).toBe("");
        expect(pendingProposals(h.coreBlocks)).toEqual([]);

        const reopened = h.reopenAfterRestart();
        expect(paragraphsOf(reopened.editor)).toEqual([fx.opening]);
        expect(pendingProposals(reopened.doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual([]);
      } finally {
        h.destroy();
      }
    });

    // protects=Controls: User edits before writing, previously accepted AI text in User's own line, and normal non-staged Reject/Accept Undo all continue working unchanged; fails_when=rollback pruning breaks unrelated User Undo or normal Proposal Undo
    it(`Controls (${fx.lang}): pre-writing edits, previously accepted AI text, and normal Reject/Accept Undo stay intact`, () => {
      // Control 1 & 2: User edit before writing + deletion of previously accepted AI text.
      const core = new Y.Doc();
      const coreBlocks = core.getXmlFragment(MIND_CONTENT_FIELD);
      const acceptedWord = fx.lang === "en" ? "ACCEPTED_AI" : "已采纳文字";
      core.transact(() => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute(BLOCK_ID_ATTRIBUTE, "p-open");
        const xmlText = new Y.XmlText();
        xmlText.insert(0, `${fx.opening} `, {});
        xmlText.insert(fx.opening.length + 1, acceptedWord, { [GENERATED_MARK]: {} });
        p.insert(0, [xmlText]);
        coreBlocks.insert(0, [p]);
      });

      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");
      const editor = boundEditorTo(doc, [ProposalReview, MyNotesHistory]);

      try {
        // Step 1: User deletes previously accepted AI text in their own paragraph.
        stopCapturing(editor);
        selectWord(editor, acceptedWord);
        pressBackspace(editor);
        stopCapturing(editor);
        // Step 2: User adds their own pre-note text.
        setCursorAt(editor, fx.opening, fx.opening.length);
        typeText(editor, fx.userBefore);
        stopCapturing(editor);
        Y.applyUpdate(core, Y.encodeStateAsUpdate(doc), "from-editor");

        // AI stages pending writing.
        const before = Y.decodeStateVector(Y.encodeStateVector(core));
        core.transact(() => {
          coreBlocks.insert(coreBlocks.length, [
            makeParagraph("p-ai", fx.aiBlock, { generated: true, proposalId: "prop-1" }),
          ]);
        });
        const staged = diffStateVectors(before, Y.decodeStateVector(Y.encodeStateVector(core)));
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");

        // Step 3: User types over AI word inside pending writing.
        stopCapturing(editor);
        selectWord(editor, fx.aiWord);
        typeText(editor, fx.userInsert);
        stopCapturing(editor);

        // Rollback.
        Y.applyUpdate(core, Y.encodeStateAsUpdate(doc), "from-editor");
        core.transact(() => {
          resolveProposals(
            coreBlocks,
            (ref) => ref.request === REQUEST,
            "reject",
            undefined,
            staged,
          );
        });
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");

        // Undo 1: removes Step 3 cleanly (no AI word, no empty paragraph).
        expect(editor.commands.undo()).toBe(true);
        expect(paragraphsOf(editor)).toEqual([`${fx.opening}${fx.userBefore} `]);
        expect(generatedTextIn(editor)).toBe("");

        // Undo 2: removes Step 2 (pre-note edit).
        expect(editor.commands.undo()).toBe(true);
        expect(paragraphsOf(editor)).toEqual([`${fx.opening} `]);

        // Undo 3: revives previously accepted AI text (NOT falsely pruned!).
        expect(editor.commands.undo()).toBe(true);
        expect(paragraphsOf(editor)).toEqual([`${fx.opening} ${acceptedWord}`]);
        expect(generatedTextIn(editor)).toBe(acceptedWord);

        // Control 3: Normal User Reject via resolveInEditor (non-staged) STILL undoes back to pending!
        const normalReq = "req-normal-review";
        core.transact(() => {
          coreBlocks.insert(coreBlocks.length, [
            makeParagraph("p-normal", fx.aiBlock, {
              generated: true,
              proposalId: "prop-normal",
              request: normalReq,
            }),
          ]);
        });
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(core), "from-core");
        expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toHaveLength(1);
        resolveInEditor(editor, new Set(["prop-normal"]), "reject");
        expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toHaveLength(0);
        expect(editor.commands.undo()).toBe(true);
        expect(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toHaveLength(1);
      } finally {
        editor.destroy();
        doc.destroy();
        core.destroy();
      }
    });
  }
});

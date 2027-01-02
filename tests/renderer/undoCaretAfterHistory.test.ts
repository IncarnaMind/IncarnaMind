import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Fragment, Slice } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment, ySyncPluginKey } from "@tiptap/y-tiptap";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  QUESTION_BLOCK,
} from "../../src/core/api";
import { blockProposal } from "../../src/core/proposals/write";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { NoteUndoKeys, redoInNote, undoInNote } from "../../src/renderer/src/editor/noteUndoKeys";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import {
  hiddenProposalRanges,
  ProposalRewrites,
  proposalOriginalAt,
  toggleProposalOriginal,
} from "../../src/renderer/src/editor/proposalRewrites";
import {
  isQuestionFolded,
  QuestionFold,
  toggleFold,
} from "../../src/renderer/src/editor/questionFold";
import { recordedTarget } from "../../src/shared/proposals";
import { typeText } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

const editors: Editor[] = [];
const docs: Y.Doc[] = [];

afterEach(() => {
  while (editors.length > 0) editors.pop()?.destroy();
  while (docs.length > 0) docs.pop()?.destroy();
  vi.unstubAllGlobals();
});

function openEditor(
  content: Record<string, unknown>,
  mindId = "mind-caret",
): {
  doc: Y.Doc;
  editor: Editor;
  undoManager: Y.UndoManager;
} {
  stubEditorDom();
  const doc = new Y.Doc();
  docs.push(doc);
  const seed = new Editor({ element: null, extensions: noteExtensions() });
  prosemirrorToYXmlFragment(
    seed.schema.nodeFromJSON(content),
    doc.getXmlFragment(MIND_CONTENT_FIELD),
  );
  seed.destroy();
  const undoManager = new Y.UndoManager(doc.getXmlFragment(MIND_CONTENT_FIELD), {
    trackedOrigins: new Set([ySyncPluginKey]),
  });
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({
        document: doc,
        field: MIND_CONTENT_FIELD,
        yUndoOptions: { undoManager },
      }),
      NoteUndoKeys,
      QuestionFold.configure({ mindId }),
      ProposalReview,
      ProposalRewrites,
    ],
  });
  editors.push(editor);
  undoManager.clear();
  return { doc, editor, undoManager };
}

function findBlock(editor: Editor, id: string): { pos: number; start: number; end: number } {
  let found: { pos: number; start: number; end: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (!found && node.isTextblock && node.attrs[BLOCK_ID_ATTRIBUTE] === id) {
      found = { pos, start: pos + 1, end: pos + node.nodeSize - 1 };
      return false;
    }
    return found === null;
  });
  if (!found) throw new Error(`Missing textblock ${id}`);
  return found;
}

function setCaret(editor: Editor, pos: number): void {
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
}

function pressEnter(editor: Editor): void {
  const event = {
    type: "keydown",
    key: "Enter",
    keyCode: 13,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
    preventDefault() {},
    getModifierState: () => false,
  };
  const handled = editor.state.plugins.some((plugin) =>
    plugin.props.handleKeyDown?.call(plugin, editor.view, event as never),
  );
  if (!handled) {
    editor.commands.splitBlock();
  }
}

function parentInfo(editor: Editor) {
  const $from = editor.state.selection.$from;
  return {
    type: $from.parent.type.name,
    id: $from.parent.attrs[BLOCK_ID_ATTRIBUTE] as string | null,
    text: $from.parent.textContent,
    offset: $from.parentOffset,
    from: editor.state.selection.from,
  };
}

function assertNotInHiddenProposal(editor: Editor): void {
  const { from } = editor.state.selection;
  const hidden = hiddenProposalRanges(editor.state);
  for (const h of hidden) {
    if (h.kind === "block") {
      expect(from < h.from || from > h.to).toBe(true);
    } else {
      expect(from <= h.from || from >= h.to).toBe(true);
    }
  }
}

describe("Undo and Redo caret placement", () => {
  it("keeps the caret in the new paragraph after Redo of Enter beside a folded rewritten section", () => {
    const oldHeading = "Earlier heading";
    const newHeading = "Current heading";
    const { editor, undoManager } = openEditor({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { id: "folded-heading", level: 2 },
          content: [
            {
              type: "text",
              text: oldHeading,
              marks: [
                {
                  type: PROPOSAL_DELETE_MARK,
                  attrs: { id: "chg-h", request: "req-1", target: recordedTarget(oldHeading) },
                },
              ],
            },
            {
              type: "text",
              text: newHeading,
              marks: [
                {
                  type: PROPOSAL_INSERT_MARK,
                  attrs: { id: "chg-h", request: "req-1", target: recordedTarget(oldHeading) },
                },
                { type: GENERATED_MARK },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: {
            id: "folded-old",
            [PROPOSAL_ATTRIBUTE]: blockProposal(
              { id: "chg-old", request: "req-1" },
              "delete",
              "Removed body.",
            ),
          },
          content: [{ type: "text", text: "Removed body." }],
        },
        {
          type: "paragraph",
          attrs: {
            id: "folded-new",
            [PROPOSAL_ATTRIBUTE]: blockProposal({ id: "chg-new", request: "req-1" }, "insert", ""),
          },
          content: [{ type: "text", text: "Waiting new paragraph." }],
        },
        {
          type: "heading",
          attrs: { id: "next-heading", level: 2 },
          content: [{ type: "text", text: "Next section" }],
        },
        {
          type: "paragraph",
          attrs: { id: "after" },
          content: [{ type: "text", text: "After section." }],
        },
      ],
    });
    expect(hiddenProposalRanges(editor.state).some((h) => h.kind === "block")).toBe(true);

    // Enter at the end of the waiting new paragraph inside the rewritten section.
    const waiting = findBlock(editor, "folded-new");
    setCaret(editor, waiting.end);
    undoManager.stopCapturing();
    pressEnter(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "" });

    undoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      id: "folded-new",
      text: "Waiting new paragraph.",
      offset: "Waiting new paragraph.".length,
    });
    assertNotInHiddenProposal(editor);

    redoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "" });
    assertNotInHiddenProposal(editor);

    typeText(editor, "x");
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "x" });
    expect(editor.state.doc.child(0).textContent).toBe(`${oldHeading}${newHeading}`);
    expect(hiddenProposalRanges(editor.state).some((h) => h.kind === "block")).toBe(true);

    // Enter at the end of the rewritten heading itself (right before hidden folded-old).
    undoManager.stopCapturing();
    const heading = findBlock(editor, "folded-heading");
    setCaret(editor, heading.end);
    pressEnter(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "" });
    undoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "heading",
      id: "folded-heading",
      offset: heading.end - heading.start,
    });
    redoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "" });
    assertNotInHiddenProposal(editor);
    typeText(editor, "y");
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "y" });
    expect(editor.state.doc.child(0).textContent).toBe(`${oldHeading}${newHeading}`);
  });

  it("moves the caret to the nearest shown text place when Undo or Redo targets a hidden removed paragraph", () => {
    const oldHeading = "Earlier heading";
    const newHeading = "Current heading";
    const { editor, undoManager } = openEditor({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { id: "folded-heading", level: 2 },
          content: [
            {
              type: "text",
              text: oldHeading,
              marks: [
                {
                  type: PROPOSAL_DELETE_MARK,
                  attrs: { id: "chg-h", request: "req-1", target: recordedTarget(oldHeading) },
                },
              ],
            },
            {
              type: "text",
              text: newHeading,
              marks: [
                {
                  type: PROPOSAL_INSERT_MARK,
                  attrs: { id: "chg-h", request: "req-1", target: recordedTarget(oldHeading) },
                },
                { type: GENERATED_MARK },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: {
            id: "folded-old",
            [PROPOSAL_ATTRIBUTE]: blockProposal(
              { id: "chg-old", request: "req-1" },
              "delete",
              "Removed body.",
            ),
          },
          content: [{ type: "text", text: "Removed body." }],
        },
        {
          type: "paragraph",
          attrs: {
            id: "folded-new",
            [PROPOSAL_ATTRIBUTE]: blockProposal({ id: "chg-new", request: "req-1" }, "insert", ""),
          },
          content: [{ type: "text", text: "Waiting new paragraph." }],
        },
      ],
    });

    // Show the section original, edit inside folded-old, then hide the original again.
    const heading = findBlock(editor, "folded-heading");
    setCaret(editor, heading.end);
    const section = proposalOriginalAt(editor.state);
    if (!section) throw new Error("Expected rewritten section original");
    toggleProposalOriginal(editor, section.key);
    expect(hiddenProposalRanges(editor.state).some((h) => h.kind === "block")).toBe(false);

    const removed = findBlock(editor, "folded-old");
    setCaret(editor, removed.end);
    undoManager.stopCapturing();
    typeText(editor, " edited");
    toggleProposalOriginal(editor, section.key);
    expect(hiddenProposalRanges(editor.state).some((h) => h.kind === "block")).toBe(true);

    undoInNote(editor);
    assertNotInHiddenProposal(editor);
    expect(parentInfo(editor).id).toBe("folded-new");
    expect(hiddenProposalRanges(editor.state).some((h) => h.kind === "block")).toBe(true);

    redoInNote(editor);
    assertNotInHiddenProposal(editor);
    expect(parentInfo(editor).id).toBe("folded-new");
    expect(hiddenProposalRanges(editor.state).some((h) => h.kind === "block")).toBe(true);
  });

  it("restores the caret after Undo and Redo of Enter in the middle and at the end of an ordinary paragraph", () => {
    const { editor, undoManager } = openEditor({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { id: "h1", level: 2 },
          content: [{ type: "text", text: "Title" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p1" },
          content: [{ type: "text", text: "Ordinary middle words." }],
        },
        {
          type: "paragraph",
          attrs: { id: "p2" },
          content: [{ type: "text", text: "Trailing line." }],
        },
      ],
    });

    // Enter in middle
    const p1 = findBlock(editor, "p1");
    setCaret(editor, p1.start + "Ordinary ".length);
    undoManager.stopCapturing();
    pressEnter(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      text: "middle words.",
      offset: 0,
    });
    undoManager.stopCapturing();

    // Enter at end of the new paragraph (second step)
    const splitPos = editor.state.selection.$from.end();
    setCaret(editor, splitPos);
    pressEnter(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "", offset: 0 });

    // Click elsewhere before Undo twice
    setCaret(editor, findBlock(editor, "h1").start);
    undoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      text: "middle words.",
      offset: "middle words.".length,
    });
    undoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      id: "p1",
      text: "Ordinary middle words.",
      offset: "Ordinary ".length,
    });

    // Click elsewhere before Redo twice
    setCaret(editor, findBlock(editor, "p2").end);
    redoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      text: "middle words.",
      offset: 0,
    });
    redoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "", offset: 0 });

    typeText(editor, "z");
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "z" });
    expect(editor.state.doc.child(0).textContent).toBe("Title");
  });

  it("restores the caret after Undo and Redo of Enter in a list item and in a table cell", () => {
    const { editor, undoManager } = openEditor({
      type: "doc",
      content: [
        {
          type: "bulletList",
          attrs: { id: "list" },
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "li1" },
                  content: [{ type: "text", text: "First item" }],
                },
              ],
            },
          ],
        },
        {
          type: "table",
          attrs: { id: "tbl" },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "cell1" },
                      content: [{ type: "text", text: "Cell alpha" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    // List item Enter
    const li1 = findBlock(editor, "li1");
    setCaret(editor, li1.end);
    undoManager.stopCapturing();
    pressEnter(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "", offset: 0 });
    undoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      id: "li1",
      text: "First item",
      offset: "First item".length,
    });
    redoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "", offset: 0 });
    typeText(editor, "L");
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "L" });

    // Table cell Enter
    undoManager.stopCapturing();
    const cell1 = findBlock(editor, "cell1");
    setCaret(editor, cell1.start + "Cell ".length);
    pressEnter(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "alpha", offset: 0 });
    undoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      id: "cell1",
      text: "Cell alpha",
      offset: "Cell ".length,
    });
    redoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "alpha", offset: 0 });
    typeText(editor, "C");
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "Calpha" });
  });

  it("restores the caret after Undo and Redo of a two-paragraph paste and of a deleted Block", () => {
    const { editor, undoManager } = openEditor({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Start." }] },
        { type: "paragraph", attrs: { id: "p2" }, content: [{ type: "text", text: "Delete me." }] },
        { type: "paragraph", attrs: { id: "p3" }, content: [{ type: "text", text: "End." }] },
      ],
    });

    // Paste two paragraphs at end of p1
    const p1 = findBlock(editor, "p1");
    setCaret(editor, p1.end);
    undoManager.stopCapturing();
    const { paragraph } = editor.schema.nodes;
    if (!paragraph) throw new Error("Missing paragraph node");
    const slice = new Slice(
      Fragment.from([
        paragraph.create(null, editor.schema.text(" First pasted.")),
        paragraph.create(null, editor.schema.text("Second pasted.")),
      ]),
      1,
      1,
    );
    editor.view.dispatch(editor.state.tr.replaceSelection(slice));
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      text: "Second pasted.",
      offset: "Second pasted.".length,
    });
    undoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      id: "p1",
      text: "Start.",
      offset: "Start.".length,
    });
    redoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      text: "Second pasted.",
      offset: "Second pasted.".length,
    });
    typeText(editor, "!");
    expect(parentInfo(editor)).toMatchObject({ type: "paragraph", text: "Second pasted.!" });

    // Delete Block p2
    undoManager.stopCapturing();
    const p2 = findBlock(editor, "p2");
    setCaret(editor, p2.start + 3);
    editor.view.dispatch(editor.state.tr.delete(p2.pos, p2.pos + 2 + "Delete me.".length));
    const afterDelete = parentInfo(editor);
    expect(afterDelete.id).not.toBe("p2");

    undoInNote(editor);
    expect(parentInfo(editor)).toMatchObject({
      type: "paragraph",
      id: "p2",
      text: "Delete me.",
      offset: 3,
    });
    redoInNote(editor);
    expect(parentInfo(editor).id).toBe(afterDelete.id);
    typeText(editor, "R");
    expect(editor.state.doc.textContent).not.toContain("Delete me.");
  });

  it("moves the caret to the nearest shown text place when Undo or Redo targets a folded Answer, without unfolding it", () => {
    const { editor, undoManager } = openEditor({
      type: "doc",
      content: [
        {
          type: QUESTION_BLOCK,
          attrs: { id: "q1", prompt: "What changed?" },
          content: [{ type: "text", text: "What changed?" }],
        },
        {
          type: ANSWER_BLOCK,
          attrs: { id: "a1", questionId: "q1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "ans-p" },
              content: [{ type: "text", text: "Answer words." }],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "after-q" },
          content: [{ type: "text", text: "Below folded answer." }],
        },
      ],
    });

    const ans = findBlock(editor, "ans-p");
    setCaret(editor, ans.end);
    undoManager.stopCapturing();
    typeText(editor, " Extra");
    expect(findBlock(editor, "ans-p").end - findBlock(editor, "ans-p").start).toBe(
      "Answer words. Extra".length,
    );

    // Fold the Question, then Undo and Redo while folded.
    toggleFold(editor, "q1");
    expect(isQuestionFolded(editor.state, "q1")).toBe(true);

    undoInNote(editor);
    expect(isQuestionFolded(editor.state, "q1")).toBe(true);
    expect(parentInfo(editor).id).not.toBe("ans-p");
    expect(["q1", "after-q"]).toContain(parentInfo(editor).id);

    redoInNote(editor);
    expect(isQuestionFolded(editor.state, "q1")).toBe(true);
    expect(parentInfo(editor).id).not.toBe("ans-p");
    expect(["q1", "after-q"]).toContain(parentInfo(editor).id);

    typeText(editor, "T");
    expect(isQuestionFolded(editor.state, "q1")).toBe(true);
    expect(
      editor.state.doc.textBetween(
        findBlock(editor, "ans-p").start,
        findBlock(editor, "ans-p").end,
      ),
    ).toBe("Answer words. Extra");
  });
});

/**
 * Places in a note: where Add to note puts an Answer (#201), at the cursor or
 * at the end of the Mind when the cursor isn't in it; and the line under a
 * Question and its Answer, where Enter in the Question goes.
 */
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import { ANSWER_BLOCK, BLOCK_ID_ATTRIBUTE, NOTE_TAB_NODE, QUESTION_BLOCK } from "../../../core/api";
import { findBlock } from "./blockCommands";
import { markFoundMeta } from "./findInMind";
import { findMatchesInBlock, footnoteAt } from "./findInMindMatch";
import { openFootnote } from "./footnoteSchema";
import { noteTabsOf, openNoteTab, openTabAt } from "./noteTabs";

/** Where something goes in: it replaces `from`–`to` (an empty line), or goes in at `from` when they are equal. */
export interface NotePlace {
  from: number;
  to: number;
}

const isEmptyLine = (node: ProseMirrorNode | null | undefined) =>
  node?.type.name === "paragraph" && node.content.size === 0;

/** At `end`, the Mind's or its open tab's (#3414): on its empty last line, or after its last Block. */
function atEnd(doc: ProseMirrorNode, end: number): NotePlace {
  const last = doc.resolve(end).nodeBefore;
  return isEmptyLine(last) && last
    ? { from: end - last.nodeSize, to: end }
    : { from: end, to: end };
}

/**
 * Where Blocks put into the note now go, given the Mind's selection, or null
 * when the cursor isn't in the Mind: at its end then, or the end of the tab
 * shown (`end`). On an empty line they take the line's place; in any other
 * Block they go after the Block, never splitting its text; in a Question,
 * after that Question's Answer.
 */
export function notePlace(
  doc: ProseMirrorNode,
  selection: Selection | null,
  end = doc.content.size,
): NotePlace {
  if (!selection) return atEnd(doc, end);
  const { $to } = selection;
  // Between Blocks, or a whole Block selected: right there, or after it.
  if ($to.depth === 0) {
    const at = selection instanceof NodeSelection ? selection.to : $to.pos;
    return { from: at, to: at };
  }
  const index = $to.index(0);
  const block = doc.child(index);
  const start = $to.before(1);
  const after = start + block.nodeSize;
  if (isEmptyLine(block)) return { from: start, to: after };
  if (block.type.name === QUESTION_BLOCK && index + 1 < doc.childCount) {
    const next = doc.child(index + 1);
    const answers =
      next.type.name === ANSWER_BLOCK && next.attrs.questionId === block.attrs[BLOCK_ID_ATTRIBUTE];
    if (answers) return { from: after + next.nodeSize, to: after + next.nodeSize };
  }
  return { from: after, to: after };
}

/**
 * Moves the editor to a Block, opening its tab first, scrolled into view, with focus in the note.
 * When `mark` is given and stands in the Block's text (or footnote), marks those words there;
 * atom Blocks and Blocks whose words live in an attribute open at the Block itself.
 */
export function cursorAtBlock(editor: Editor, blockId: string, mark?: string): boolean {
  const block = findBlock(editor.state.doc, blockId);
  if (!block) return false;
  if (block.node.type.name === NOTE_TAB_NODE) {
    const index = noteTabsOf(editor.state).tabs.findIndex((tab) => tab.id === blockId);
    if (index >= 0) {
      openNoteTab(editor, index, { focus: true });
      return true;
    }
  }
  openTabAt(editor, block.pos);
  const { state, view } = editor;
  if (block.node.isAtom) {
    const selection = NodeSelection.isSelectable(block.node)
      ? NodeSelection.create(state.doc, block.pos)
      : Selection.near(state.doc.resolve(block.pos));
    view.dispatch(state.tr.setSelection(selection).scrollIntoView());
    view.focus();
    return true;
  }
  const hit = mark
    ? findMatchesInBlock(block.node, block.pos, mark, { wordStart: true, skipProposed: true })[0]
    : undefined;
  if (hit) {
    const fn = footnoteAt(state.doc, hit.from);
    if (fn?.id) {
      view.dispatch(
        state.tr.setSelection(Selection.near(state.doc.resolve(fn.pos))).scrollIntoView(),
      );
      openFootnote(editor, fn.id);
      return true;
    }
    const [key, meta] = markFoundMeta(hit);
    view.dispatch(
      state.tr
        .setSelection(TextSelection.create(state.doc, hit.from))
        .setMeta(key, meta)
        .scrollIntoView(),
    );
    view.focus();
    return true;
  }
  view.dispatch(
    state.tr.setSelection(Selection.near(state.doc.resolve(block.pos + 1))).scrollIntoView(),
  );
  view.focus();
  return true;
}

/**
 * Puts the Mind's cursor on an empty line under the Question it is in, after
 * that Question's Answer when it has one, adding the line unless one is there
 * already, so what is typed next goes under them. The focus stays where it is.
 */
export function cursorBelowQuestion(editor: Editor): boolean {
  const { doc, selection } = editor.state;
  if (selection.$from.parent.type.name !== QUESTION_BLOCK) return false;
  const after = notePlace(doc, selection).from;
  const next = doc.nodeAt(after);
  return editor.commands.command(({ tr, state }) => {
    if (!isEmptyLine(next)) {
      const paragraph = state.schema.nodes.paragraph?.create();
      if (!paragraph) return false;
      tr.insert(after, paragraph);
    }
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
    return true;
  });
}

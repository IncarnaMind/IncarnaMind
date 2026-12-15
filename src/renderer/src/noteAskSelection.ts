import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import type { NoteSelectionBlock } from "../../core/api";
import { clipText } from "../../shared/fixRequest";
import { MAX_NOTE_ASK_CHARS } from "../../shared/noteAsk";
import { NODE_CHARACTER } from "../../shared/proposals";

const CARET_WORDS = 80;

/** The opening words of the paragraph the cursor is in, with nothing selected: where to write. */
export function caretOf(state: EditorState): string {
  const { empty, $from } = state.selection;
  if (!empty || $from.depth === 0) return "";
  return state.doc
    .child($from.index(0))
    .textBetween(0, state.doc.child($from.index(0)).content.size, " ", "")
    .trim()
    .slice(0, CARET_WORDS);
}

/**
 * An inline node in the text around a selection, as the core reads it there
 * (src/core/agents/access.ts): a line break as a space, anything else (a Citation, a footnote) as
 * one mark, so a change that drops it is a change outside the selection.
 */
const leafOf = (node: ProseMirrorNode) => (node.type.name === "hardBreak" ? " " : NODE_CHARACTER);

/**
 * The words selected in the Note, as a request's context: their text, and for each top-level
 * Block they are in its plain text before and after them, which a change inside leaves alone.
 * Null when nothing is selected.
 */
export function selectedForRequest(
  state: EditorState,
): { quote: string; selection: NoteSelectionBlock[] } | null {
  const { from, to, empty } = state.selection;
  if (empty) return null;
  const selection: NoteSelectionBlock[] = [];
  state.doc.forEach((node, offset) => {
    const start = offset + 1;
    const end = offset + node.nodeSize - 1;
    if (end <= from || start >= to) return;
    const blockId = node.attrs.id;
    if (typeof blockId !== "string" || blockId === "") return;
    selection.push({
      blockId,
      before: state.doc.textBetween(start, Math.max(start, from), " ", leafOf),
      after: state.doc.textBetween(Math.min(end, to), end, " ", leafOf),
    });
  });
  const quote = state.doc.textBetween(from, to, " ", "").trim();
  return quote !== "" && selection.length > 0
    ? { quote: clipText(quote, MAX_NOTE_ASK_CHARS), selection }
    : null;
}

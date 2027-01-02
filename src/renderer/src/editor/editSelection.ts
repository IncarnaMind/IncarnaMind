/**
 * Which text a selection in the note is, as Edit with AI changes it (#93): in
 * paragraphs and headings, by their Block ids and offsets into their text
 * (`TextPlace`), as the core reads it.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { FOOTNOTE_NODE, PROPOSAL_ATTRIBUTE, type TextPlace } from "../../../core/api";
import { readProposalAttribute } from "../../../shared/proposals";
import { inHiddenBlock } from "./hiddenProposalRanges";
import { VisibleTextSelection } from "./myNotes";
import { hiddenProposalRanges, visibleTextBetween } from "./proposalRewrites";

export { QUOTE_CHARACTERS, quoteOf } from "../../../shared/naming";

/** The text a selection covers, as Edit with AI changes it. */
export interface EditSelection {
  from: TextPlace;
  to: TextPlace;
  /** As the core compares it: an inline node as U+FFFC, a line per paragraph or heading. */
  text: string;
  /** As the User sees and quotes it (new words, never struck or hidden originals), a line per block. */
  quote: string;
  /** Block ids touched by the selection, in document order. */
  blockIds: readonly string[];
  /** Where it is in the editor. */
  range: { from: number; to: number };
}

const TEXT_BLOCKS: ReadonlySet<string> = new Set(["paragraph", "heading"]);
/** What Edit with AI doesn't change: a Question, code and formulas on their own line. */
const NOT_EDITED: ReadonlySet<string> = new Set(["question", "codeBlock", "blockMath"]);

/**
 * The part of a paragraph's or heading's text from `from` to `to` (positions
 * in the editor), as the core reads it: where it starts and ends, an inline
 * node counting as one whatever it holds (a footnote holds its text), and
 * its text, an inline node as U+FFFC.
 */
function readBlock(node: ProseMirrorNode, start: number, from: number, to: number) {
  let offset = 0;
  let first = 0;
  let last = 0;
  let text = "";
  let pos = start;
  node.forEach((child) => {
    const size = child.isText ? child.nodeSize : 1;
    const end = pos + child.nodeSize;
    if (pos < from) first = offset + Math.min(size, from - pos);
    if (pos < to) last = offset + Math.min(size, to - pos);
    if (end > from && pos < to) {
      text += child.isText ? (child.text ?? "").slice(Math.max(0, from - pos), to - pos) : "\uFFFC";
    }
    offset += size;
    pos = end;
  });
  return { from: first, to: last, text };
}

/**
 * The text from `from` to `to` (the selection by default) as Edit with AI
 * changes it, or a footnote's as a check reads it. Null: nothing but spaces
 * is selected, or it starts or ends outside a paragraph or heading (in a
 * Question, in code), or an Answer being written holds it.
 */
export function selectionForEdit(
  state: EditorState,
  range: { from: number; to: number } = state.selection,
): EditSelection | null {
  const { from, to } = range;
  if (from >= to) return null;
  // Across lines My notes hides: its from and to are only the first part that shows.
  if (range === state.selection && state.selection instanceof VisibleTextSelection) return null;
  const { parent: holder, pos: start, parentOffset } = state.doc.resolve(from);
  if (holder.type.name === FOOTNOTE_NODE) {
    if (to > start - parentOffset + holder.content.size) return null;
    const read = readBlock(holder, start - parentOffset, from, to);
    const id: unknown = holder.attrs.id;
    const quote = visibleTextBetween(state, from, to, "\n");
    return typeof id !== "string" || read.text.trim() === "" || quote.trim() === ""
      ? null
      : {
          from: { blockId: id, offset: read.from },
          to: { blockId: id, offset: read.to },
          text: read.text,
          quote,
          blockIds: [id],
          range: { from, to },
        };
  }
  const hidden = hiddenProposalRanges(state);
  const blocks: {
    id: string;
    from: number;
    to: number;
    text: string;
    quote: string;
    deleted: boolean;
  }[] = [];
  let refused = false;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (refused) return false;
    if (node.type.name === "answer" && node.attrs.status === "streaming") refused = true;
    if (refused || NOT_EDITED.has(node.type.name)) return false;
    if (!node.isTextblock) return true;
    if (inHiddenBlock(hidden, pos)) return false;
    const id: unknown = node.attrs.id;
    if (TEXT_BLOCKS.has(node.type.name) && typeof id === "string") {
      const bStart = pos + 1;
      const bEnd = pos + node.nodeSize - 1;
      const deleted = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE])?.kind === "delete";
      const quote = visibleTextBetween(state, Math.max(bStart, from), Math.min(bEnd, to), "\n");
      blocks.push({ id, ...readBlock(node, bStart, from, to), quote, deleted });
    }
    return false;
  });
  const first = blocks[0];
  const last = blocks.at(-1);
  if (refused || !first || !last) return null;
  const text = blocks.map((block) => block.text).join("\n");
  const keptBlocks = blocks.some((block) => !block.deleted && block.quote.trim() !== "")
    ? blocks.filter((block) => !block.deleted)
    : blocks;
  const quote = keptBlocks
    .map((block) => block.quote)
    .filter((line) => line.trim() !== "")
    .join("\n");
  if (text.trim() === "" || quote.trim() === "") return null;
  return {
    from: { blockId: first.id, offset: first.from },
    to: { blockId: last.id, offset: last.to },
    text,
    quote,
    blockIds: keptBlocks.map((block) => block.id),
    range: { from, to },
  };
}

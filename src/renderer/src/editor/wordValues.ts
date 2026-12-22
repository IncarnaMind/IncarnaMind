import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { PROPOSAL_DELETE_MARK, PROPOSAL_INSERT_MARK, WORD_ATOM_NODE } from "../../../core/api";
import { nodePiece } from "../../../shared/inlineText";
import { wordAtomInSentence } from "../../../shared/wordFiles";

const CHANGES: ReadonlySet<string> = new Set([PROPOSAL_INSERT_MARK, PROPOSAL_DELETE_MARK]);

/**
 * Whether words between two places are a Word control's, field's or tracked change's (#4978): a
 * check reads them, but typing over them would take the control or the change out of the file.
 */
export function holdsWordValue(
  doc: ProseMirrorNode,
  { from, to }: { from: number; to: number },
): boolean {
  let holds = false;
  doc.nodesBetween(from, to, (node) => {
    holds ||=
      (node.type.name === WORD_ATOM_NODE && wordAtomInSentence(node.attrs) !== null) ||
      node.marks.some(({ type }) => CHANGES.has(type.name));
    return !holds;
  });
  return holds;
}

/** Whether a table row holds something no words here say, as the core reads it (`rowHoldsHole`). */
export function holdsHole(row: ProseMirrorNode): boolean {
  let holds = false;
  row.descendants((node) => {
    const piece =
      node.type.name === WORD_ATOM_NODE &&
      nodePiece(node.type.name, node.attrs, { from: 0, to: 1 });
    holds ||= piece && piece.kind === "atom" && piece.hole === true;
    return !holds;
  });
  return holds;
}

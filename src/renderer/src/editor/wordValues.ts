import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { WORD_ATOM_NODE } from "../../../core/api";
import { wordAtomInSentence } from "../../../shared/wordFiles";

/**
 * Whether words between two places are a Word control's, field's or tracked change's (#4978): a
 * check reads them, but typing over them would take the control out of the file.
 */
export function holdsWordValue(
  doc: ProseMirrorNode,
  { from, to }: { from: number; to: number },
): boolean {
  let holds = false;
  doc.nodesBetween(from, to, (node) => {
    holds ||= node.type.name === WORD_ATOM_NODE && wordAtomInSentence(node.attrs) !== null;
    return !holds;
  });
  return holds;
}

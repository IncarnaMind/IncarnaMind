import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { WORD_ATOM_NODE, WORD_CHANGE_ID } from "../../../core/api";
import { wordAtomInSentence } from "../../../shared/wordFiles";
import { underReview } from "./changePlacement";
import type { ShownClaim } from "./claimChecks";

/**
 * Whether words between two places are a Word control's, field's or tracked change's (#4978): a
 * check reads them, but typing over them would take the control or the change out of the file.
 */
export function holdsWordValue(
  doc: ProseMirrorNode,
  { from, to }: { from: number; to: number },
): boolean {
  let holds = underReview(
    { doc },
    from,
    to,
    (change) => change?.id.startsWith(WORD_CHANGE_ID) === true,
  );
  doc.nodesBetween(from, to, (node) => {
    holds ||= node.type.name === WORD_ATOM_NODE && wordAtomInSentence(node.attrs) !== null;
    return !holds;
  });
  return holds;
}

/** Whether a claim's sentence can be written anew as a whole. An AI reads a footnote's as its number alone (#4978). */
export const canRewrite = (editor: Editor, claim: ShownClaim): boolean =>
  claim.kind !== "chart" &&
  !claim.footnote &&
  editor.isEditable &&
  !holdsWordValue(editor.state.doc, claim.sentence);

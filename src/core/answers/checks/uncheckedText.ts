import type * as Y from "yjs";
import { mindCheckOf } from "../../../shared/mindCheck";
import { verificationOf } from "../../../shared/verification";
import { checkedSentences, everySentence } from "./sentences";

/** Whether a Note or verified file's blocks still hold any unchecked sentence (#4374). */
export function fragmentHasUncheckedText(fragment: Y.XmlFragment): boolean {
  const verification = fragment.doc ? verificationOf(fragment.doc) : null;
  const sentences = everySentence(fragment, { headings: verification !== null });
  if (sentences.length === 0) return false;
  const run = fragment.doc ? mindCheckOf(fragment.doc) : null;
  if (run && run.stop === null) {
    return (
      (run.unchecked?.length ?? 0) > 0 ||
      (run.uncheckedBlocks?.length ?? 0) > 0 ||
      run.unexamined.length > 0
    );
  }
  const marked = checkedSentences(fragment);
  if (marked.length === 0) return true;
  const markedElements = new Set(marked.map((each) => each.element));
  return sentences.some((sentence) => !markedElements.has(sentence.element));
}

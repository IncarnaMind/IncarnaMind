import * as Y from "yjs";
import { mindCheckOf, sentenceKey } from "../../../shared/mindCheck";
import { verificationOf } from "../../../shared/verification";
import { BLOCK_ID_ATTRIBUTE } from "../../api";
import { withoutMailThread } from "./mailThread";
import { checkedSentences, everySentence } from "./sentences";
import { cellAround } from "./workbookCellTree";

/**
 * How a file's record keeps the lines left to check: each by its words, but a table's by the table,
 * as a big sheet has thousands.
 */
export function asLeft(lines: readonly { element: Y.XmlElement; said: string }[]) {
  const unchecked = new Set<string>();
  const uncheckedBlocks = new Set<string>();
  for (const { element, said } of lines) {
    const table = cellAround(element)?.parent?.parent;
    const id = table instanceof Y.XmlElement && table.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id === "string") uncheckedBlocks.add(id);
    else unchecked.add(sentenceKey(said));
  }
  return { unchecked: [...unchecked], uncheckedBlocks: [...uncheckedBlocks] };
}

/** Whether a Note or verified file's blocks still hold any unchecked sentence (#4374). */
export function fragmentHasUncheckedText(fragment: Y.XmlFragment): boolean {
  const verification = fragment.doc ? verificationOf(fragment.doc) : null;
  const sentences = withoutMailThread(
    fragment,
    everySentence(fragment, { headings: verification !== null }),
  );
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

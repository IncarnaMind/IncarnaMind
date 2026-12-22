import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { FOOTNOTE_NODE } from "../../../core/api";
import { citationBackstep } from "../../../shared/citationStop";
import { INLINE_NODE } from "../../../shared/sentences";

/**
 * Where a new Citation of the words `from`–`to` of a paragraph goes: at their end, before the
 * closing punctuation they end with, and after the Citations before it; a footnote's number at their
 * end stays after the stop. Every add asks here (`citationBackstep` is the rule), so none puts one
 * after the stop.
 */
export function citationInsertionPoint(doc: ProseMirrorNode, from: number, end: number): number {
  let to = end;
  for (let last = doc.resolve(to).nodeBefore; last?.type.name === FOOTNOTE_NODE; ) {
    to -= last.nodeSize;
    last = doc.resolve(to).nodeBefore;
  }
  return to - citationBackstep(doc.textBetween(from, to, "\n", INLINE_NODE));
}

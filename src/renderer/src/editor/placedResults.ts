import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  FOOTNOTE_NODE,
} from "../../../core/api";
import { madeForFootnote } from "../../../shared/footnoteChecks";
import type { PlacedResult } from "../../../shared/sentenceCuts";

/** The checks' results on a paragraph's text, in order, by their places in the document. */
export function resultsOn(paragraph: ProseMirrorNode, pos: number): PlacedResult[] {
  const found = new Map<string, PlacedResult>();
  paragraph.forEach((child, offset) => {
    if (child.type.name === CITATION_NODE || (child.isText && child.text?.trim() === "")) return;
    const check: unknown =
      child.type.name === CALCULATED_FIGURE_NODE
        ? child.attrs[CLAIM_CHECK_MARK]
        : child.marks.find((each) => each.type.name === CLAIM_CHECK_MARK)?.attrs;
    if (typeof check !== "object" || check === null) return;
    const { id, text } = check as { id?: unknown; text?: unknown };
    if (typeof id !== "string" || typeof text !== "string") return;
    if (paragraph.type.name === FOOTNOTE_NODE && !madeForFootnote(check)) return;
    const from = pos + 1 + offset;
    const to = from + child.nodeSize;
    const known = found.get(id);
    if (known) known.to = to;
    else found.set(id, { from, to, text });
  });
  return [...found.values()];
}

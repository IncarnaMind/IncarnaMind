import * as Y from "yjs";
import { type CitingNodes, citationKey, citingKey, tally, tallyCiting } from "../proposals/placed";
import type { Selection } from "../proposals/write";

export interface KeptSelection {
  citations: Record<string, unknown>[];
  footnotes: Y.XmlElement[];
  figures: Y.XmlElement[];
  plain?: string;
}

/** Looks up a 0-based citation index from `selection.movedCitations` or `selection.citations`. */
export const keptCitationAt = (selection: Selection, index: number): Record<string, unknown>[] => {
  const cit = selection.movedCitations?.get(index + 1) ?? selection.citations[index];
  return cit ? [cit] : [];
};

/** Puts what a change keeps by handle into `placed`. */
export function tallyBack(placed: CitingNodes, kept: KeptSelection, request: string, by = 1): void {
  for (const footnote of kept.footnotes) {
    tally(placed, citingKey(footnote), by);
    tallyCiting(placed, footnote, request, by);
  }
  for (const citation of kept.citations) tally(placed, citationKey(citation), by);
  for (const figure of kept.figures) tally(placed, citingKey(figure), by);
}

/** Takes the citing nodes of what a change rewrites out of `placed`, and puts what it keeps back in. */
export function tallyKept(
  placed: CitingNodes,
  rewritten: Y.XmlElement | KeptSelection,
  request: string,
  kept: KeptSelection,
): void {
  if (rewritten instanceof Y.XmlElement) tallyCiting(placed, rewritten, request, -1);
  else tallyBack(placed, rewritten, request, -1);
  tallyBack(placed, kept, request);
}

/** Queued single-paragraph rewrite resolved once every removal in the call has populated `removedPool`. */
export interface PendingRewrite<P, K> {
  at: number;
  element: Y.XmlElement;
  part: P;
  selection: Selection;
  keeps: K;
  name: string;
  text: string;
  inAnyTable: boolean;
  remove: boolean;
}

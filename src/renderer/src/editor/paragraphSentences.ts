/** The sentences of a Note's paragraph, or of a footnote's text, that a check reads. */

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  type CitationAttributes,
  FOOTNOTE_NODE,
} from "../../../core/api";
import { isLeftBlank } from "../../../shared/blankLines";
import {
  checkableSentenceSpans,
  claimSentenceFrame,
  type WaitingProposalRange,
} from "../../../shared/claimSentences";
import { holdsFigures } from "../../../shared/figures";
import { atomPiece, type InlineTextPiece } from "../../../shared/inlineText";
import { memoized } from "../../../shared/memo";
import { sentenceKey } from "../../../shared/mindCheck";
import { INLINE_NODE } from "../../../shared/sentences";
import { onlyNamesItsSource } from "../../../shared/sourceNames";
import { isUnitLine } from "../../../shared/unitLines";
import { changeOf } from "../../../shared/wordChanges";
import { resultsOn } from "./placedResults";

/** Whether a sentence holds a figure, read once while its words stay the same: the health is counted again after every change. */
const holdsFiguresOnce = memoized(20_000, (words: string) => words, holdsFigures);

/** Where a paragraph stands: the same words can be a line of text or a cell's (`isUnitLine`). */
export type SentencesPlace = "text" | "tableCell" | "workbookCell";

/** A paragraph's sentence a check reads, its places counted from the paragraph's own position. */
export interface ParagraphSentence {
  from: number;
  to: number;
  text: string;
  cited: { attributes: CitationAttributes; at: number; pos: number }[];
  hasFigures: boolean;
  key: string;
  occurrence: number;
}

/**
 * Each paragraph's sentences, read once while the paragraph stays the same: the health is counted
 * again after every change, and a synced change keeps every paragraph it didn't reach (#3943).
 */
const readAt: Record<SentencesPlace, WeakMap<ProseMirrorNode, readonly ParagraphSentence[]>> = {
  text: new WeakMap(),
  tableCell: new WeakMap(),
  workbookCell: new WeakMap(),
};

function readParagraphSentences(
  paragraph: ProseMirrorNode,
  place: SentencesPlace,
): readonly ParagraphSentence[] {
  const pieces: InlineTextPiece[] = [];
  const waitingProposals: WaitingProposalRange[] = [];
  const citations: { attributes: CitationAttributes; at: number; pos: number }[] = [];
  const figures: { from: number; to: number }[] = [];
  let projectedAt = 0;
  paragraph.forEach((child, offset) => {
    const from = 1 + offset;
    const to = from + child.nodeSize;
    const change = changeOf(child);
    if (change === "removed") return;
    if (change === "waiting") waitingProposals.push({ from, to });
    if (child.isText) {
      const words = child.text ?? "";
      pieces.push({ kind: "text", text: words, from, to });
      projectedAt += words.length;
      return;
    }
    const type = child.type.name;
    if (type === CITATION_NODE) {
      citations.push({ attributes: child.attrs as CitationAttributes, at: projectedAt, pos: from });
      pieces.push({ kind: "citation", from, to });
      return;
    }
    if (type === "hardBreak") {
      pieces.push({ kind: "break", from, to });
      projectedAt += 1;
      return;
    }
    if (type === CALCULATED_FIGURE_NODE) figures.push({ from, to });
    const piece = atomPiece(type, child.attrs, { from, to });
    pieces.push(piece);
    projectedAt += (piece.shown ?? INLINE_NODE).length;
  });
  const frame = claimSentenceFrame(pieces, {
    waitingProposals,
    workbookCell: place === "workbookCell",
    footnote: paragraph.type.name === FOOTNOTE_NODE,
    results: resultsOn(paragraph, 0),
  });
  return checkableSentenceSpans(frame).flatMap((span) => {
    const cited = citations.filter((each) => each.pos >= span.from && each.pos < span.extent);
    // As the core reads it: a sentence that only names its source (#3093), a line left to be
    // filled in, or one that only gives a table's unit (#5023), is no check's.
    if (
      isLeftBlank(span.text) ||
      isUnitLine(span.text, place !== "text") ||
      onlyNamesItsSource(
        span.text,
        cited.map((each) => each.attributes),
      )
    )
      return [];
    const hasFigures =
      figures.some((figure) => figure.from >= span.from && figure.to <= span.to) ||
      holdsFiguresOnce(span.text);
    return [
      {
        from: span.from,
        to: span.extent,
        text: span.text,
        cited,
        hasFigures,
        key: sentenceKey(span.text),
        occurrence: span.occurrence,
      },
    ];
  });
}

export function sentencesOf(
  paragraph: ProseMirrorNode,
  place: SentencesPlace = "text",
): readonly ParagraphSentence[] {
  const known = readAt[place].get(paragraph);
  if (known) return known;
  const read = readParagraphSentences(paragraph, place);
  readAt[place].set(paragraph, read);
  return read;
}

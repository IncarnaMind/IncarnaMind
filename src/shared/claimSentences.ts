import {
  holdsMark,
  type InlineTextPiece,
  type InlineTextProjection,
  inlineRange,
  projectInlineText,
  sentenceIn,
} from "./inlineText";
import { readNote } from "./noteSources";
import { ENDS_A_SENTENCE } from "./saidIn";
import { type PlacedResult, sentenceSpansWith } from "./sentenceCuts";
import { earlierSentenceSpans, INLINE_NODE } from "./sentences";
import { workbookCellSpans } from "./workbookTable";

export interface WaitingProposalRange {
  from: number;
  to: number;
}

export interface ClaimSentenceSpan {
  start: number;
  end: number;
  from: number;
  to: number;
  extent: number;
  text: string;
  occurrence: number;
  projection: InlineTextProjection;
  hasWaitingProposal: boolean;
}

export interface ClaimSentenceFrame {
  text: string;
  pieces: readonly InlineTextPiece[];
  projection: InlineTextProjection;
  spans: ClaimSentenceSpan[];
  /** The sentences left out of `spans` for a hole in them, each with where its holes are. */
  holed: { from: number; to: number; text: string; holes: readonly number[] }[];
}

/**
 * The sentence each hole of a text is in: one a hole starts begins after it for `sentenceSpans`,
 * and one that ended before it isn't it.
 */
function holesOf(
  { starts, text }: InlineTextProjection,
  pieces: readonly InlineTextPiece[],
  spans: readonly { from: number; to: number }[],
): Map<number, number[]> {
  const found = new Map<number, number[]>();
  const blank = (from: number, to: number) =>
    text.slice(from, to).replaceAll(INLINE_NODE, "").trim() === "";
  for (const piece of pieces) {
    if (piece.kind !== "atom" || !piece.hole) continue;
    const at = starts.indexOf(piece.from);
    const starting = spans.findIndex(({ from }) => from > at && blank(at, from));
    const index =
      starting >= 0
        ? starting
        : spans.findIndex(
            ({ from, to }) =>
              from <= at &&
              at < to &&
              !(blank(at, to) && ENDS_A_SENTENCE.test(text.slice(from, at).trimEnd())),
          );
    if (index >= 0) found.set(index, [...(found.get(index) ?? []), piece.from]);
  }
  return found;
}

/** Results by their places in the pieces, as places in the projection's text. */
export function resultsInText(
  { starts, ends }: InlineTextProjection,
  results: readonly PlacedResult[],
): PlacedResult[] {
  let at = 0;
  return results.flatMap((result) => {
    while (at < starts.length && (starts[at] ?? -1) < result.from) at++;
    const from = at;
    let to = from;
    for (; at < ends.length && (ends[at] ?? -1) <= result.to; at++)
      if (ends[at] !== null) to = at + 1;
    at = to;
    return to > from ? [{ ...result, from, to }] : [];
  });
}

/**
 * Projects a block's inline pieces (waiting proposals included), finds sentence
 * boundaries identically in core and renderer, and marks any span that touches
 * a waiting proposal across `[from, extent]` (through its trailing Citations).
 */
export function claimSentenceFrame(
  pieces: readonly InlineTextPiece[],
  {
    waitingProposals = [],
    workbookCell = false,
    footnote = false,
    results = [],
    earlier = false,
  }: {
    waitingProposals?: readonly WaitingProposalRange[];
    workbookCell?: boolean;
    footnote?: boolean;
    /** The checks' results on the block, in order, by their places in `pieces`. */
    results?: readonly PlacedResult[];
    /** Whether its sentences are cut as they were before #5013. */
    earlier?: boolean;
  } = {},
): ClaimSentenceFrame {
  const projection = projectInlineText(pieces);
  const { text } = projection;
  const citations = pieces.filter((piece) => piece.kind === "citation");
  const cut = () =>
    earlier
      ? earlierSentenceSpans(text)
      : sentenceSpansWith(text, resultsInText(projection, results));
  const rawSpans = workbookCell
    ? workbookCellSpans(text)
    : footnote
      ? readNote(text, cut()).asked
      : cut();
  const holes = holesOf(projection, pieces, rawSpans);
  const holed: ClaimSentenceFrame["holed"] = [];
  const occurrences = new Map<string, number>();
  const spans = rawSpans.flatMap((span, index, all) => {
    const range = inlineRange(projection, span.from, span.to);
    const sliced = sentenceIn(projection, span.from, span.to);
    if (!range || !sliced || !holdsMark(projection, pieces, span.from, span.to)) return [];
    const { from, to } = range;
    const inIt = holes.get(index);
    if (inIt) {
      holed.push({ from, to, text: sliced.text, holes: inIt });
      return [];
    }
    const next = projection.starts[all[index + 1]?.from ?? text.length] ?? Infinity;
    const extent = citations
      .filter((cite) => cite.from >= to && cite.to <= next)
      .reduce((end, cite) => Math.max(end, cite.to), to);
    const occurrence = occurrences.get(sliced.text) ?? 0;
    occurrences.set(sliced.text, occurrence + 1);
    const hasWaitingProposal = waitingProposals.some(
      (proposal) => proposal.from < extent && proposal.to > from,
    );
    return [
      {
        start: span.from,
        end: span.to,
        from,
        to,
        extent,
        text: sliced.text,
        occurrence,
        projection: sliced,
        hasWaitingProposal,
      },
    ];
  });
  return { text, pieces, projection, spans, holed };
}

/** The sentence spans of `frame` that hold no waiting proposal. */
export function checkableSentenceSpans<Span extends ClaimSentenceSpan>(frame: {
  spans: readonly Span[];
}): Span[] {
  return frame.spans.filter((span) => !span.hasWaitingProposal);
}

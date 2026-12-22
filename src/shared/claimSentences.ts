import {
  holdsMark,
  type InlineTextPiece,
  type InlineTextProjection,
  inlineRange,
  projectInlineText,
  sliceInlineText,
} from "./inlineText";
import { sentenceSpans } from "./sentences";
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
  }: {
    waitingProposals?: readonly WaitingProposalRange[];
    workbookCell?: boolean;
  } = {},
): ClaimSentenceFrame {
  const projection = projectInlineText(pieces);
  const { text } = projection;
  const citations = pieces.filter((piece) => piece.kind === "citation");
  const rawSpans = workbookCell ? workbookCellSpans(text) : sentenceSpans(text);
  const occurrences = new Map<string, number>();
  const spans = rawSpans.flatMap((span, index, all) => {
    const range = inlineRange(projection, span.from, span.to);
    const sliced = sliceInlineText(projection, span.from, span.to);
    if (!range || !sliced || !holdsMark(projection, pieces, span.from, span.to)) return [];
    const { from, to } = range;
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
  return { text, pieces, projection, spans };
}

/** The sentence spans of `frame` that hold no waiting proposal. */
export function checkableSentenceSpans<Span extends ClaimSentenceSpan>(frame: {
  spans: readonly Span[];
}): Span[] {
  return frame.spans.filter((span) => !span.hasWaitingProposal);
}

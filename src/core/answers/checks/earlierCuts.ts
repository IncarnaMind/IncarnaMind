/** The Blocks an earlier check's results keep cut as they were when it read them (#5013). */
import * as Y from "yjs";
import { resultsInText } from "../../../shared/claimSentences";
import { madeForFootnote } from "../../../shared/footnoteChecks";
import { inlineRange, projectInlineText } from "../../../shared/inlineText";
import { countingCheckOf } from "../../../shared/markKeys";
import { perBlock, perElement, perNote } from "../../../shared/memo";
import { type PlacedResult, recutsOf, sentenceSpansWith } from "../../../shared/sentenceCuts";
import { type SentenceSpan, sentenceSpans } from "../../../shared/sentences";
import { CALCULATED_FIGURE_NODE, CLAIM_CHECK_MARK, FOOTNOTE_NODE } from "../../api";
import { layout, textBlocksOf } from "../../proposals/write";
import { inlinePieces, isRemoved, type Run } from "./inlinePieces";

/** A letter or digit: a line with none states nothing to sort. */
export const WORDS = /[\p{L}\p{N}]/u;

/** The results on a Block's text, in order, by their places in it. */
function resultsOn(element: Y.XmlElement): PlacedResult[] {
  const found = new Map<string, PlacedResult>();
  const add = (check: unknown, from: number, to: number) => {
    if (typeof check !== "object" || check === null) return;
    const { id, text } = check as { id?: unknown; text?: unknown };
    if (typeof id !== "string" || typeof text !== "string") return;
    if (element.nodeName === FOOTNOTE_NODE && !madeForFootnote(check)) return;
    const known = found.get(id);
    if (known) known.to = to;
    else found.set(id, { from, to, text });
  };
  for (const { node, start } of layout(element)) {
    if (node instanceof Y.XmlElement) {
      if (node.nodeName === CALCULATED_FIGURE_NODE)
        add(node.getAttribute(CLAIM_CHECK_MARK), start, start + 1);
      continue;
    }
    let from = start;
    for (const { insert, attributes } of node.toDelta() as Run[]) {
      const to = from + (typeof insert === "string" ? insert.length : 1);
      if (attributes && !(typeof insert === "string" && insert.trim() === ""))
        add(countingCheckOf(attributes)?.attrs, from, to);
      from = to;
    }
  }
  return [...found.values()];
}

const earlierCutsInner = perElement((element): readonly SentenceSpan[] => {
  const results = resultsOn(element);
  if (results.length === 0) return [];
  const projection = projectInlineText(inlinePieces(element));
  const { text } = projection;
  const spans = sentenceSpansWith(text, resultsInText(projection, results));
  const now = sentenceSpans(text);
  const same = (span: SentenceSpan, index: number) =>
    span.from === now[index]?.from && span.to === now[index]?.to;
  if (spans.length === now.length && spans.every(same)) return [];
  return spans.flatMap(({ from, to }) => inlineRange(projection, from, to) ?? []);
});

/**
 * Where the sentences of a Block's text are while an earlier check's results keep some of them cut
 * as they were; none for any other Block.
 */
export const earlierCutsOf = (element: Y.XmlElement): readonly SentenceSpan[] =>
  isRemoved(element) ? [] : earlierCutsInner(element);

/** A piece of a Block's text as it was cut before #5013, where it is in it. */
export interface EarlierPiece extends SentenceSpan {
  text: string;
}

const recutsInner = perElement(
  (element): readonly { now: readonly SentenceSpan[]; earlier: readonly EarlierPiece[] }[] => {
    const projection = projectInlineText(inlinePieces(element));
    const { text } = projection;
    const placed = ({ from, to }: SentenceSpan) => inlineRange(projection, from, to) ?? [];
    return recutsOf(text).map(({ now, earlier }) => ({
      now: now.flatMap(placed),
      earlier: earlier.flatMap((span) => {
        const words = text.slice(span.from, span.to);
        return WORDS.test(words)
          ? [placed(span)].flat().map((range) => ({ ...range, text: words }))
          : [];
      }),
    }));
  },
);

/**
 * The stretches of a Block's text cut differently since #5013: where the sentences of each are now,
 * and its pieces as they were cut then, each a line a file's check read.
 */
export const recutsIn = (
  element: Y.XmlElement,
): readonly { now: readonly SentenceSpan[]; earlier: readonly EarlierPiece[] }[] =>
  isRemoved(element) ? [] : recutsInner(element);

/** `earlierCutsOf` each text in a top-level Block, as one key; "" where there are none. */
export const earlierCutsKey = perBlock((block): string =>
  textBlocksOf(block, { notes: true })
    .flatMap(({ element }, index) =>
      earlierCutsOf(element).map(({ from, to }) => `${index}:${from}-${to}`),
    )
    .join(),
);

/**
 * As `perNote`, for a read of where the Note's sentences are cut: it is read again too once a
 * change of a check's marks leaves the earlier cuts it keeps different.
 */
export function perNoteAsCut<T>(read: (blocks: Y.XmlFragment) => T): (blocks: Y.XmlFragment) => T {
  const kept = perNote((_blocks): { last?: { cuts: string; value: T } } => ({}));
  return (blocks) => {
    const known = kept(blocks);
    const cuts = blocks
      .toArray()
      .map((block) => (block instanceof Y.XmlElement ? earlierCutsKey(block) : ""))
      .join("\n");
    if (known.last?.cuts !== cuts) known.last = { cuts, value: read(blocks) };
    return known.last.value;
  };
}

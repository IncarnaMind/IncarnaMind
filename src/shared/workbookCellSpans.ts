import { memoized } from "./memo";
import { INLINE_NODE, type SentenceSpan, sentenceSpans } from "./sentences";

const splitWorkbookCell = memoized(
  2048,
  (text: string) => text,
  (text): SentenceSpan[] => {
    const spans = sentenceSpans(text);
    if (spans.length > 0) return spans;
    let from = 0;
    let to = text.length;
    while (from < to && (text[from] === INLINE_NODE || /\s/u.test(text[from] ?? ""))) from++;
    while (to > from && (text[to - 1] === INLINE_NODE || /\s/u.test(text[to - 1] ?? ""))) to--;
    return from < to ? [{ from, to }] : [];
  },
);

/** Sentences in a cell, including a single span for a nonempty symbol-only cell. */
export function workbookCellSpans(text: string): SentenceSpan[] {
  return splitWorkbookCell(text).map((span) => ({ ...span }));
}

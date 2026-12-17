import type { TextRange } from "../../shared/quoteMatch";
import {
  type CachedDocumentText,
  coveredPagesOf,
  unitSlicesForRange,
} from "./reportFileQuoteMatch";

// A page's line in a Document's file ("[Page 2]", "[Page 2 (ii)]"), a line of its own there, or
// a page mark ("[p. 2]"). "[Page 9]" with other words on its line is the Document's own words.
const PAGE_MARK =
  /^[ \t]*\[Page\s+(\d+)(?:\s*\([^)\]\n]*\))?\][ \t]*$|\[p\.\s*(\d+)(?:\s*\([^)\]\n]*\))?\]/gim;

/**
 * A file quote without the page lines or marks the AI copied with it, and the one page they name:
 * null when they name none, or more than one (#4392).
 */
export function quotedPage(quote: string): { quote: string; page: number | null } {
  const marks = [...quote.matchAll(PAGE_MARK)];
  if (marks.length === 0) return { quote, page: null };
  const pages = new Set(marks.map((mark) => Number(mark[1] ?? mark[2])));
  const page = pages.size === 1 ? ([...pages][0] ?? null) : null;
  return { quote: quote.replace(PAGE_MARK, "\n").trim(), page };
}

/** Whether a match touches the page the quote named, or no page was named. */
export const onQuotedPage = (
  docText: CachedDocumentText,
  ranges: readonly TextRange[],
  page: number | null,
): boolean => page === null || coveredPagesOf(docText, ranges).includes(page);

/**
 * Where a match lies whole within the page the quote named: that page and the match's place in
 * it, to cite that page alone. A phrase a Passage holds on two of its pages is cited with the
 * Passage's pages unless the quote said which (#4392).
 */
export function placeOnQuotedPage(
  docText: CachedDocumentText,
  ranges: readonly TextRange[],
  page: number | null,
): { page: number; at: { start: number; end: number } } | null {
  const [range] = ranges;
  if (page === null || ranges.length !== 1 || !range) return null;
  const slices = unitSlicesForRange(docText, range);
  const [only] = slices;
  return slices.length === 1 && only?.page === page ? { page, at: only.inUnit } : null;
}

import { foldString, foldWithPositions } from "../../../shared/findFold";

/** A stretch of a text, by its UTF-16 offsets: `start` in it, `end` after it. */
export interface TextSpan {
  start: number;
  end: number;
}

/** `text` folded through the shared Find folder (case, width, accents, traditional/simplified). */
export function foldText(text: string): string {
  return foldString(text);
}

/** What a query looks for: its words folded, without the spaces around them; "" finds nothing. */
export function findNeedle(query: string): string {
  return foldString(query.trim());
}

/**
 * Put between two blocks of words, or two cells: white space in a query never matches it, so no
 * match runs from one block into the next.
 */
export const BLOCK_BREAK = "\u0000";

const SPACE = /\s+/;

/**
 * Every place `needle` (from `findNeedle`) is in the folded `haystack`, none overlapping. White
 * space in the needle matches any run of white space, as a page draws a line break or several
 * spaces in its source as one space.
 */
export function spansOf(haystack: string, needle: string): TextSpan[] {
  if (needle === "") return [];
  const spans: TextSpan[] = [];
  if (!SPACE.test(needle)) {
    let from = 0;
    for (;;) {
      const at = haystack.indexOf(needle, from);
      if (at === -1) return spans;
      spans.push({ start: at, end: at + needle.length });
      from = at + needle.length;
    }
  }
  const words = needle.split(SPACE).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  for (const found of haystack.matchAll(new RegExp(words.join("\\s+"), "g"))) {
    spans.push({ start: found.index, end: found.index + found[0].length });
  }
  return spans;
}

/**
 * Every place `query` is in `text`, ignoring case, width, accents and traditional/simplified
 * variants, none overlapping, with UTF-16 spans mapped back to `text` even when folding changes
 * the string's length.
 */
export function findInText(text: string, query: string): TextSpan[] {
  const needle = findNeedle(query);
  if (needle === "") return [];
  const folded = foldWithPositions(text);
  const rawSpans = spansOf(folded.text, needle);
  if (folded.from === null || folded.to === null) return rawSpans;
  const spans: TextSpan[] = [];
  let lastEnd = -1;
  for (const span of rawSpans) {
    const start = folded.from[span.start];
    const end = folded.to[span.end - 1];
    if (start !== undefined && end !== undefined && start >= lastEnd) {
      spans.push({ start, end });
      lastEnd = end;
    }
  }
  return spans;
}

export { foldWithPositions };

/** A stretch of a text, by its UTF-16 offsets: `start` in it, `end` after it. */
export interface TextSpan {
  start: number;
  end: number;
}

/**
 * One character as Find in Document compares it: case and full- or half-width forms ignored, so
 * "ＡＢＣ" finds "abc" and "，" finds ",". A character whose folded form isn't one character keeps
 * its own lower case, so a folded text has the same offsets as the text.
 */
export function foldForFind(char: string): string {
  if (char < "\u0080") return char.toLowerCase();
  const folded = char.normalize("NFKC").toLocaleLowerCase();
  return folded.length === 1 ? folded : char.toLocaleLowerCase();
}

/** `text` folded one character at a time (`foldForFind`), as long as `text`. */
export function foldText(text: string): string {
  let folded = "";
  for (let index = 0; index < text.length; index++) folded += foldForFind(text[index] ?? "");
  return folded;
}

/** What a query looks for: its words folded, without the spaces around them; "" finds nothing. */
export function findNeedle(query: string): string {
  return foldText(query.trim());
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

/** Every place `query` is in `text`, ignoring case and width, none overlapping. */
export function findInText(text: string, query: string): TextSpan[] {
  return spansOf(foldText(text), findNeedle(query));
}

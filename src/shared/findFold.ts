/**
 * Shared text folding with UTF-16 character positions, for Find in a Note, Find in a Document,
 * Find in a PDF, and ⌘K name/text matching: case (unless `matchCase`), full- and half-width
 * forms (NFKC), CJK radical look-alikes, combining accents, and traditional ↔ simplified Chinese
 * all fold one way, and every emitted UTF-16 code unit remembers the exact span of the original
 * text it came from, even when folding changes the string's length (e.g. "ﬁ" → "fi", "e\u0301" → "e").
 */
import { SIMPLIFIED } from "./hanVariants";
import { foldRadicals } from "./text";

export interface FoldedText {
  text: string;
  /** Inclusive UTF-16 start offset in the input for each UTF-16 code unit of `text`. */
  from: number[];
  /** Exclusive UTF-16 end offset in the input for each UTF-16 code unit of `text`. */
  to: number[];
}

export interface FoldOptions {
  /** Keep upper and lower case apart (default false). */
  matchCase?: boolean;
}

const SEGMENT = /\P{M}\p{M}*|\p{M}+/gsu;
const COMBINING_MARKS = /\p{Mn}/gu;

/** Folds one grapheme-like segment (`base + combining marks`) for Find / matching. */
export function foldSegment(segment: string, matchCase = false): string {
  if (segment.length === 1 && segment < "\u0080") {
    return matchCase ? segment : segment.toLowerCase();
  }
  const width = foldRadicals(segment).normalize("NFKC");
  let simplified = "";
  for (const ch of width) simplified += SIMPLIFIED.get(ch) ?? ch;
  const cased = matchCase ? simplified : simplified.toLowerCase();
  return cased.normalize("NFD").replace(COMBINING_MARKS, "").normalize("NFC");
}

/**
 * Folds `text` for Find / name matching and keeps a parallel `from`/`to` map back into `text`'s
 * UTF-16 offsets, so highlights always sit on the exact original characters even when NFKC or
 * diacritic stripping changes length.
 */
export function foldWithPositions(text: string, options: FoldOptions = {}): FoldedText {
  const matchCase = options.matchCase === true;
  let folded = "";
  const from: number[] = [];
  const to: number[] = [];
  for (const match of text.matchAll(SEGMENT)) {
    const start = match.index;
    const end = start + match[0].length;
    const out = foldSegment(match[0], matchCase);
    if (out === "") continue;
    folded += out;
    for (let i = 0; i < out.length; i++) {
      from.push(start);
      to.push(end);
    }
  }
  return { text: folded, from, to };
}

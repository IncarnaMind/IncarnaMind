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
  /**
   * Inclusive UTF-16 start offset in the input for each UTF-16 code unit of `text`,
   * or `null` when every unit maps 1:1 to its own index (`from = i, to = i + 1`).
   */
  from: number[] | null;
  /**
   * Exclusive UTF-16 end offset in the input for each UTF-16 code unit of `text`,
   * or `null` when every unit maps 1:1 to its own index.
   */
  to: number[] | null;
}

export interface FoldOptions {
  /** Keep upper and lower case apart (default false). */
  matchCase?: boolean;
}

const SEGMENT = /\P{M}\p{M}*|\p{M}+/gsu;
const COMBINING_MARKS = /\p{Mn}/gu;

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 0x80) return false;
  }
  return true;
}

const singleCharFold = new Map<string, string>();
const singleCharFoldCased = new Map<string, string>();

function computeFold(segment: string, matchCase: boolean): string {
  const width = foldRadicals(segment).normalize("NFKC");
  let simplified = "";
  for (const ch of width) simplified += SIMPLIFIED.get(ch) ?? ch;
  const cased = matchCase ? simplified : simplified.toLowerCase();
  return cased.normalize("NFD").replace(COMBINING_MARKS, "").normalize("NFC");
}

/** Folds one grapheme-like segment (`base + combining marks`) for Find / matching. */
export function foldSegment(segment: string, matchCase = false): string {
  if (segment.length === 1) {
    const code = segment.charCodeAt(0);
    if (code < 0x80) {
      return !matchCase && code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : segment;
    }
    const cache = matchCase ? singleCharFoldCased : singleCharFold;
    const cached = cache.get(segment);
    if (cached !== undefined) return cached;
    const folded = computeFold(segment, matchCase);
    cache.set(segment, folded);
    return folded;
  }
  return computeFold(segment, matchCase);
}

/**
 * Case-insensitive key for exact ("as typed") matching: accents, width, ligatures and
 * traditional/simplified variants stay apart, while upper and lower case fold 1:1 (including İ → i,
 * the only Unicode character whose `.toLowerCase()` changes UTF-16 length).
 */
export function lowerExact(text: string): string {
  const lower = text.toLowerCase();
  return lower.length === text.length ? lower : text.replace(/\u0130/g, "i").toLowerCase();
}

function backfillMap(count: number): { from: number[]; to: number[] } {
  const from = new Array<number>(count);
  const to = new Array<number>(count);
  for (let k = 0; k < count; k++) {
    from[k] = k;
    to[k] = k + 1;
  }
  return { from, to };
}

/**
 * Folds `text` for Find / name matching and keeps a parallel `from`/`to` map back into `text`'s
 * UTF-16 offsets (`null` when every unit maps 1:1), so highlights always sit on the exact original
 * characters even when NFKC or diacritic stripping changes length.
 */
export function foldWithPositions(text: string, options: FoldOptions = {}): FoldedText {
  if (text === "") return { text: "", from: null, to: null };
  const matchCase = options.matchCase === true;
  if (isAscii(text)) {
    return { text: matchCase ? text : text.toLowerCase(), from: null, to: null };
  }
  const parts: string[] = [];
  let sameStart = 0;
  let from: number[] | null = null;
  let to: number[] | null = null;
  let outLen = 0;
  for (const match of text.matchAll(SEGMENT)) {
    const seg = match[0];
    const start = match.index;
    const end = start + seg.length;
    const out = foldSegment(seg, matchCase);
    if (out !== seg) {
      if (start > sameStart) parts.push(text.slice(sameStart, start));
      if (out !== "") parts.push(out);
      sameStart = end;
    }
    if ((seg.length !== 1 || out.length !== 1) && (from === null || to === null)) {
      ({ from, to } = backfillMap(outLen));
    }
    if (from !== null && to !== null) {
      for (let i = 0; i < out.length; i++) {
        from.push(start);
        to.push(end);
      }
    }
    outLen += out.length;
  }
  const folded =
    parts.length === 0
      ? text
      : sameStart < text.length
        ? `${parts.join("")}${text.slice(sameStart)}`
        : parts.join("");
  return { text: folded, from, to };
}

/** Folds `text` for Find / name matching without keeping its position map. */
export const foldString = (text: string, options?: FoldOptions): string =>
  foldWithPositions(text, options).text;

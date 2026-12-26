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

const COMBINING_MARKS = /\p{Mn}/gu;
const MARK_CHAR = /^\p{M}$/u;

/** 0 = unknown, 1 = not a Unicode Mark (\p{M}), 2 = Mark. */
const markCache = new Uint8Array(65_536);

/** Whether a BMP UTF-16 code unit has Unicode General_Category Mark (\p{M}). */
export function isCombiningMarkCode(code: number): boolean {
  if (
    code < 0x0300 ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xd800 && code <= 0xdfff)
  ) {
    return false;
  }
  const seen = markCache[code];
  if (seen !== 0) return seen === 2;
  const mark = MARK_CHAR.test(String.fromCharCode(code));
  markCache[code] = mark ? 2 : 1;
  return mark;
}

/** Whether the code point starting at `at` in `text` is a Unicode Mark, with its UTF-16 length. */
export function markCodePointAt(text: string, at: number): { mark: boolean; width: number } {
  const code = text.charCodeAt(at);
  if (code >= 0xd800 && code <= 0xdbff && at + 1 < text.length) {
    const low = text.charCodeAt(at + 1);
    if (low >= 0xdc00 && low <= 0xdfff) {
      return { mark: MARK_CHAR.test(text.slice(at, at + 2)), width: 2 };
    }
  }
  return { mark: isCombiningMarkCode(code), width: 1 };
}

/** End of the segment (`\P{M}\p{M}*` or `\p{M}+`) starting at `at` in `text`. */
export function segmentEndAt(text: string, at: number): number {
  const first = markCodePointAt(text, at);
  let end = at + first.width;
  while (end < text.length) {
    const next = markCodePointAt(text, end);
    if (!next.mark) break;
    end += next.width;
  }
  return end;
}

function computeFold(segment: string, matchCase: boolean): string {
  const width = foldRadicals(segment).normalize("NFKC");
  let simplified = "";
  for (const ch of width) simplified += SIMPLIFIED.get(ch) ?? ch;
  const cased = matchCase ? simplified : simplified.toLowerCase();
  return cased.normalize("NFD").replace(COMBINING_MARKS, "").normalize("NFC");
}

let bmpFold: (string | undefined)[] | null = null;
let bmpFoldCased: (string | undefined)[] | null = null;

/** Folds a single non-surrogate BMP character once and caches the result. */
export function foldBmpCode(code: number, matchCase = false): string {
  if (code < 0x80) {
    return !matchCase && code >= 65 && code <= 90
      ? String.fromCharCode(code + 32)
      : String.fromCharCode(code);
  }
  let table = matchCase ? bmpFoldCased : bmpFold;
  if (!table) {
    table = new Array<string | undefined>(65_536);
    if (matchCase) bmpFoldCased = table;
    else bmpFold = table;
  }
  const cached = table[code];
  if (cached !== undefined) return cached;
  const folded = computeFold(String.fromCharCode(code), matchCase);
  table[code] = folded;
  return folded;
}

/** Folds one grapheme-like segment (`base + combining marks`) for Find / matching. */
export function foldSegment(segment: string, matchCase = false): string {
  if (segment.length === 1) {
    const code = segment.charCodeAt(0);
    if (code < 0xd800 || code > 0xdfff) return foldBmpCode(code, matchCase);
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

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 0x80) return false;
  }
  return true;
}

/** Folds `text` for Find / name matching without building a position map. */
export function foldString(text: string, options: FoldOptions = {}): string {
  if (text === "") return "";
  const matchCase = options.matchCase === true;
  if (isPureAscii(text)) return matchCase ? text : text.toLowerCase();
  const len = text.length;
  const parts: string[] = [];
  let sameStart = 0;
  for (let i = 0; i < len; ) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      if (i + 1 === len || text.charCodeAt(i + 1) < 0x0300) {
        if (!matchCase && code >= 65 && code <= 90) {
          if (i > sameStart) parts.push(text.slice(sameStart, i));
          parts.push(String.fromCharCode(code + 32));
          sameStart = i + 1;
        }
        i++;
        continue;
      }
    } else if (
      (code < 0xd800 || code > 0xdfff) &&
      !isCombiningMarkCode(code) &&
      (i + 1 === len || !markCodePointAt(text, i + 1).mark)
    ) {
      const out = foldBmpCode(code, matchCase);
      if (out.length !== 1 || out.charCodeAt(0) !== code) {
        if (i > sameStart) parts.push(text.slice(sameStart, i));
        if (out !== "") parts.push(out);
        sameStart = i + 1;
      }
      i++;
      continue;
    }
    const end = segmentEndAt(text, i);
    const seg = text.slice(i, end);
    const out = foldSegment(seg, matchCase);
    if (out !== seg) {
      if (i > sameStart) parts.push(text.slice(sameStart, i));
      if (out !== "") parts.push(out);
      sameStart = end;
    }
    i = end;
  }
  if (parts.length === 0) return text;
  if (sameStart < len) parts.push(text.slice(sameStart));
  return parts.join("");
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
  if (isPureAscii(text)) {
    return { text: matchCase ? text : text.toLowerCase(), from: null, to: null };
  }
  const len = text.length;
  const parts: string[] = [];
  let sameStart = 0;
  let from: number[] | null = null;
  let to: number[] | null = null;
  let outLen = 0;

  for (let i = 0; i < len; ) {
    const code = text.charCodeAt(i);
    if (code < 0x80 && (i + 1 === len || text.charCodeAt(i + 1) < 0x0300)) {
      if (!matchCase && code >= 65 && code <= 90) {
        if (i > sameStart) parts.push(text.slice(sameStart, i));
        parts.push(String.fromCharCode(code + 32));
        sameStart = i + 1;
      }
      if (from !== null && to !== null) {
        from.push(i);
        to.push(i + 1);
      }
      outLen++;
      i++;
      continue;
    }
    if (
      code >= 0x80 &&
      (code < 0xd800 || code > 0xdfff) &&
      !isCombiningMarkCode(code) &&
      (i + 1 === len || !markCodePointAt(text, i + 1).mark)
    ) {
      const out = foldBmpCode(code, matchCase);
      if (out.length === 1) {
        if (out.charCodeAt(0) !== code) {
          if (i > sameStart) parts.push(text.slice(sameStart, i));
          parts.push(out);
          sameStart = i + 1;
        }
        if (from !== null && to !== null) {
          from.push(i);
          to.push(i + 1);
        }
        outLen++;
      } else {
        if (from === null || to === null) ({ from, to } = backfillMap(outLen));
        if (i > sameStart) parts.push(text.slice(sameStart, i));
        if (out !== "") parts.push(out);
        sameStart = i + 1;
        for (let k = 0; k < out.length; k++) {
          from.push(i);
          to.push(i + 1);
        }
        outLen += out.length;
      }
      i++;
      continue;
    }
    const end = segmentEndAt(text, i);
    const seg = text.slice(i, end);
    const out = foldSegment(seg, matchCase);
    if (out !== seg) {
      if (i > sameStart) parts.push(text.slice(sameStart, i));
      if (out !== "") parts.push(out);
      sameStart = end;
    }
    if ((end - i !== 1 || out.length !== 1) && (from === null || to === null)) {
      ({ from, to } = backfillMap(outLen));
    }
    if (from !== null && to !== null) {
      for (let k = 0; k < out.length; k++) {
        from.push(i);
        to.push(end);
      }
    }
    outLen += out.length;
    i = end;
  }

  const folded =
    parts.length === 0
      ? text
      : sameStart < len
        ? [...parts, text.slice(sameStart)].join("")
        : parts.join("");
  return { text: folded, from, to };
}

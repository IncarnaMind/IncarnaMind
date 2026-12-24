/** Pure inline delimiter and URL scanners shared by `markdownParse.ts`. */

const BARE_URL = /^(?:https?:\/\/|www\.)[^\s<]+/i;

export const isWordCharacter = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char);
const isSpace = (char: string | undefined) => !char || /\s/u.test(char);

/** Quotes, lists and emphasis inside one another deeper than this read as plain text. */
const MAX_DEPTH = 100;
/** CommonMark asks for 32 levels of parentheses in a link's destination. */
const MAX_PARENTHESES = 32;

export const tooDeep = (context: { depth: number }) => context.depth > MAX_DEPTH;
export const deeper = <C extends { depth: number }>(context: C): C => ({
  ...context,
  depth: context.depth + 1,
});

export interface Scanner {
  /** Where `needle` next stands at or after `from`, or -1. */
  next(needle: string, from: number): number;
  /** The closing delimiter for emphasis opened at `from`, or -1. */
  closingDelimiter(delimiter: string, from: number, end: number): number;
  /** A link's destination after "](": up to its ")", with parentheses inside balanced. */
  destination(open: number, end: number): { href: string; close: number } | null;
}

/**
 * The searches of one text. Each remembers what it last looked through, so thousands of marks that
 * nothing closes don't each read the rest of the file again and freeze the window.
 */
export function createScanner(source: string): Scanner {
  const found = new Map<string, { from: number; at: number }>();
  const unclosed = new Map<string, { from: number; end: number }>();
  const next = (needle: string, from: number): number => {
    const last = found.get(needle);
    if (last && last.from <= from && (last.at < 0 || last.at >= from)) return last.at;
    const at = source.indexOf(needle, from);
    found.set(needle, { from, at });
    return at;
  };
  return {
    next,
    closingDelimiter(delimiter, from, end) {
      if (isSpace(source[from])) return -1;
      const none = unclosed.get(delimiter);
      if (none && none.from <= from && end <= none.end) return -1;
      let at = next(delimiter, from);
      while (at >= 0 && at + delimiter.length <= end) {
        const single = delimiter.length === 1;
        const doubled = single && (source[at + 1] === delimiter || source[at - 1] === delimiter);
        const underscoreInsideWord =
          delimiter[0] === "_" && isWordCharacter(source[at + delimiter.length]);
        if (at > from && !isSpace(source[at - 1]) && !doubled && !underscoreInsideWord) return at;
        at = next(delimiter, at + delimiter.length);
      }
      unclosed.set(delimiter, { from, end });
      return -1;
    },
    destination: (open, end) => destination(source, open, end, next),
  };
}

/** Where `needle` next starts at or after `from` and ends by `end`, or -1, reading no further. */
export function indexWithin(source: string, needle: string, from: number, end: number): number {
  const at = source.slice(from, end).indexOf(needle);
  return at < 0 ? -1 : from + at;
}

/** Each "[" of the range by the "]" that closes it, with brackets inside balanced. */
export function bracketPairs(source: string, start: number, end: number): Map<number, number> {
  const pairs = new Map<number, number>();
  const open: number[] = [];
  for (let at = start; at < end; at++) {
    const char = source[at];
    if (char === "\\") at++;
    else if (char === "[") open.push(at);
    else if (char === "]") {
      const from = open.pop();
      if (from !== undefined) pairs.set(from, at);
    }
  }
  return pairs;
}

/** The code span whose backticks start at `at`: their number, and where the closing ones start, or -1. */
export function codeSpan(
  source: string,
  at: number,
  end: number,
): { ticks: number; close: number } {
  let ticks = 1;
  while (source[at + ticks] === "`") ticks++;
  const fence = "`".repeat(ticks);
  let close = indexWithin(source, fence, at + ticks, end);
  while (close >= 0 && source[close + ticks] === "`") {
    close = indexWithin(source, fence, close + ticks + 1, end);
  }
  return { ticks, close };
}

function destination(
  source: string,
  open: number,
  end: number,
  next: Scanner["next"],
): { href: string; close: number } | null {
  let at = open;
  while (at < end && /[ \t]/.test(source[at] as string)) at++;
  if (source[at] === "<") {
    const close = next(">", at);
    if (close < 0 || close >= end) return null;
    const after = next(")", close);
    return after >= 0 && after < end ? { href: source.slice(at + 1, close), close: after } : null;
  }
  let depth = 0;
  const from = at;
  for (; at < end; at++) {
    const char = source[at] as string;
    if (char === "\\") at++;
    else if (char === "(") {
      if (++depth > MAX_PARENTHESES) return null;
    } else if (char === ")") {
      if (depth === 0) break;
      depth--;
    } else if (/\s/.test(char)) break;
  }
  const href = source.slice(from, at);
  const close = next(")", at);
  if (close < 0 || close >= end) return null;
  const between = source.slice(at, close).trim();
  if (between && !/^(?:"[^"]*"|'[^']*'|\([^)]*\))$/.test(between)) return null;
  return { href, close };
}

/** A web address written as it is, without the punctuation after it. */
export function bareUrl(source: string, at: number, end: number): number {
  const match = BARE_URL.exec(source.slice(at, end));
  if (!match) return -1;
  let url = match[0];
  for (;;) {
    const trimmed = url.replace(/[.,:;!?"'*_~]+$/, "");
    if (
      trimmed.endsWith(")") &&
      (trimmed.match(/\(/g) ?? []).length < (trimmed.match(/\)/g) ?? []).length
    ) {
      url = trimmed.slice(0, -1);
      continue;
    }
    url = trimmed;
    break;
  }
  return url.length > 0 ? at + url.length : -1;
}

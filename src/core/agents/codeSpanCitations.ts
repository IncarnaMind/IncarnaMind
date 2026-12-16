/**
 * Code-span Citation handle rule and streaming tail trimming (#4380, #4383):
 * An inline code span counts as a Citation tag only when its entire CommonMark content is a
 * single sentence handle, handle list/range, or passage quote tag whose handles/Passage this
 * conversation was given. Every other code span stays literal. Shared by writes, deck changes,
 * replies, streamed drafts, and streaming tail trimming.
 */

import type { SentenceRef } from "./inlineCitations";

export const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^\n]*)/;
const MAX_SHORT_TAG_LENGTH = 600;
const STREAMING_SHORT_PREFIX = /^[ \t]*\d[ \t\d.,，、;；:a-zA-Z_-]*$/;

export interface InlineScanOptions {
  /**
   * When present, an inline code span whose entire CommonMark content is a sentence handle or
   * list/range of sentence handles where every handle passes this predicate counts as that tag;
   * every other code span stays literal (#4380, #4383).
   */
  isGivenCodeSpanHandle?: (ref: SentenceRef) => boolean;
  /**
   * When present, an inline code span whose entire CommonMark content is a passage quote tag
   * (`[cite:passageId: exact quote]`) whose Passage ref passes this predicate counts as that tag;
   * every other code span stays literal (#4383).
   */
  isGivenCodeSpanPassage?: (ref: string) => boolean;
  /** When true, also match 8-char minted `[cite:xxxxxxxx]` tokens in running text (#4392). */
  includeMinted?: boolean;
  /**
   * When true, removing a tag takes at most one adjacent space so code indentation, nested lists,
   * and two-space hard line breaks stay intact byte-for-byte (#4392).
   */
  preserveSpacing?: boolean;
}

export function isEscaped(source: string, at: number): boolean {
  let slashes = 0;
  for (let i = at - 1; i >= 0 && source[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

export function endOfFence(source: string, from: number, char: string, length: number): number {
  let at = from;
  while (at < source.length) {
    const lineEnd = source.indexOf("\n", at);
    const end = lineEnd === -1 ? source.length : lineEnd + 1;
    const rawLine = source.slice(at, lineEnd === -1 ? source.length : lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    let i = 0;
    while (i < 3 && i < line.length && line[i] === " ") i++;
    let run = 0;
    while (i + run < line.length && line[i + run] === char) run++;
    if (run >= length && /^[ \t]*$/.test(line.slice(i + run))) return end;
    at = end;
  }
  return source.length;
}

export function endOfCodeSpan(source: string, from: number, ticks: number): number {
  const len = source.length;
  if (ticks === 1) {
    for (let i = from; i < len; i++) {
      const c = source.charCodeAt(i);
      if (c === 96) {
        if (source.charCodeAt(i + 1) !== 96) return i + 1;
        while (i + 1 < len && source.charCodeAt(i + 1) === 96) i++;
      } else if (c === 10 && source.charCodeAt(i + 1) === 10) {
        return -1;
      }
    }
    return -1;
  }
  let at = from;
  while (at < len) {
    if (source.charCodeAt(at) === 10 && source.charCodeAt(at + 1) === 10) return -1;
    if (source.charCodeAt(at) === 96) {
      let run = 0;
      while (at + run < len && source.charCodeAt(at + run) === 96) run++;
      if (run === ticks) return at + run;
      at += run;
      continue;
    }
    at++;
  }
  return -1;
}

/**
 * CommonMark §6.1 inline code-span content: line endings become spaces, and when the span both
 * begins and ends with a space (and is not all spaces) one space is stripped from each end.
 */
export function codeSpanContent(raw: string): string {
  const normalized = raw.includes("\n") || raw.includes("\r") ? raw.replace(/\r?\n/g, " ") : raw;
  if (
    normalized.length >= 2 &&
    normalized.startsWith(" ") &&
    normalized.endsWith(" ") &&
    /[^ ]/.test(normalized)
  ) {
    return normalized.slice(1, -1);
  }
  return normalized;
}

function closingBracketOf(body: string): number {
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "[" && !isEscaped(body, i)) {
      depth++;
    } else if (ch === "]" && !isEscaped(body, i)) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Extracts a syntactically complete bracketed tag from an unclosed inline code span at the end of
 * a reply (allowing CommonMark's optional leading/trailing space and fewer than `ticks` trailing
 * backticks), or null when the tail is incomplete or carries other text (#4383).
 */
export function unclosedWrappedTail(afterTicks: string, ticks: number): string | null {
  if (afterTicks.includes("\n") || afterTicks.includes("\r")) return null;
  const hasLeadingSpace = afterTicks.startsWith(" ");
  const body = hasLeadingSpace ? afterTicks.slice(1) : afterTicks;
  if (body === "" || !body.startsWith("[")) return null;
  const closeBracket = closingBracketOf(body);
  if (closeBracket === -1) return null;
  const tag = body.slice(0, closeBracket + 1);
  let rest = body.slice(closeBracket + 1);
  if (hasLeadingSpace && rest.startsWith(" ")) rest = rest.slice(1);
  if (rest.length >= ticks || !/^`*$/.test(rest)) return null;
  return tag;
}

/**
 * Whether an unclosed inline code span's trailing text (after `ticks` opening backticks) is a
 * wrapped Citation tag still awaiting its closing backticks (or cut off mid-tag) (#4380, #4383).
 */
export function isIncompleteWrappedTag(
  afterTicks: string,
  ticks: number,
  isCompleteTag: (tag: string) => boolean,
  options?: { landed?: boolean },
): boolean {
  if (afterTicks.includes("\n") || afterTicks.includes("\r")) return false;
  const hasLeadingSpace = afterTicks.startsWith(" ");
  const body = hasLeadingSpace ? afterTicks.slice(1) : afterTicks;
  if (body === "" || !body.startsWith("[")) return false;
  const closeBracket = closingBracketOf(body);
  if (closeBracket === -1) {
    return isIncompleteCitationPrefix(body, options);
  }
  const tag = body.slice(0, closeBracket + 1);
  if (!isCompleteTag(tag)) return false;
  let rest = body.slice(closeBracket + 1);
  if (hasLeadingSpace && rest.startsWith(" ")) rest = rest.slice(1);
  return rest.length < ticks && /^`*$/.test(rest);
}

/** Whether `tail`, from its `[`, may still become a tag; a closing `]` in it is not looked for. */
export function isIncompleteCitationPrefix(tail: string, options?: { landed?: boolean }): boolean {
  if (tail === "[" || tail === "[:") return tail === "[:" || !options?.landed;
  if ("[cite:".startsWith(tail) || tail.startsWith("[cite:")) return true;
  if (tail.startsWith("[:")) {
    return tail.length <= MAX_SHORT_TAG_LENGTH && STREAMING_SHORT_PREFIX.test(tail.slice(2));
  }
  return false;
}

/**
 * Trims an unfinished trailing citation handle or `[cite:...` prefix at the end of a streaming
 * reply (outside fenced code blocks and literal inline code spans, while holding back an unclosed
 * code span that is a wrapped handle/list/quote tag so neither raw fragments nor stray backticks
 * appear while streaming or on landing, #4380, #4383). Complete handles and non-citation brackets
 * stay intact; when `landed` is true, a bare literal trailing `[` stays intact too.
 */
export function trimIncompleteTail(
  source: string,
  isCompleteTag: (tag: string) => boolean,
  options?: { landed?: boolean },
): string {
  if (!source.includes("[")) return source;
  const trimFrom = (openPos: number): string => {
    let cut = openPos;
    if (
      cut >= 2 &&
      (source[cut - 1] === " " || source[cut - 1] === "\t") &&
      source[cut - 2] !== " " &&
      source[cut - 2] !== "\t" &&
      source[cut - 2] !== "\n"
    ) {
      cut -= 1;
    }
    return source.slice(0, cut);
  };
  let at = 0;
  let lineStart = true;
  let openAt = -1;
  let depth = 0;

  while (at < source.length) {
    if (lineStart) {
      const fence = FENCE_OPEN.exec(source.slice(at));
      if (fence?.[1]) {
        const mark = fence[1];
        const info = fence[2] ?? "";
        if (mark[0] !== "`" || !info.includes("`")) {
          const newline = source.indexOf("\n", at);
          if (newline === -1) return source;
          const end = endOfFence(source, newline + 1, mark[0] ?? "`", mark.length);
          if (end >= source.length) return source;
          at = end;
          lineStart = true;
          openAt = -1;
          depth = 0;
          continue;
        }
      }
    }
    const ch = source[at];
    if (ch === "`") {
      let ticks = 0;
      while (at + ticks < source.length && source[at + ticks] === "`") ticks++;
      const close = endOfCodeSpan(source, at + ticks, ticks);
      if (close !== -1) {
        if (source[close - 1] === "\n") {
          lineStart = true;
          openAt = -1;
          depth = 0;
        } else {
          lineStart = false;
        }
        at = close;
        continue;
      }
      if (
        !options?.landed &&
        isIncompleteWrappedTag(source.slice(at + ticks), ticks, isCompleteTag, options)
      ) {
        return trimFrom(at);
      }
      return source;
    }
    if (ch === "\n") {
      lineStart = true;
      openAt = -1;
      depth = 0;
      at++;
      continue;
    }
    if (ch === "[" && !isEscaped(source, at)) {
      if (openAt === -1) {
        openAt = at;
        depth = 0;
      } else if (
        source.startsWith("[cite:", at) ||
        source.startsWith("[:", at) ||
        isIncompleteCitationPrefix(source.slice(at), options)
      ) {
        openAt = at;
        depth = 0;
      } else {
        depth++;
      }
    } else if (ch === "]" && !isEscaped(source, at) && openAt !== -1) {
      if (depth === 0) openAt = -1;
      else depth--;
    }
    lineStart = false;
    at++;
  }

  if (openAt === -1) return source;
  const tail = source.slice(openAt);
  if (!isIncompleteCitationPrefix(tail, options)) return source;
  return trimFrom(openAt);
}

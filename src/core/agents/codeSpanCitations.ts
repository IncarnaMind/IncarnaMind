/**
 * Code-span Citation handle rule and streaming tail trimming (#4380):
 * An inline code span counts as a Citation handle only when its entire CommonMark content is a
 * single sentence handle (`[:P.Sxx]` or `[cite:xxxxxx.S]`) that this conversation was given.
 * Every other code span stays literal. Shared by writes, replies, and streaming tail trimming.
 */

import type { ParsedInlineTag, SentenceRef } from "./inlineCitations";

export const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^\n]*)/;
const MAX_SHORT_TAG_LENGTH = 600;
const STREAMING_SHORT_PREFIX = /^[ \t]*\d[ \t\d.,，、;；:a-zA-Z_-]*$/;
const WRAPPED_SHORT_TAG = /^\[:([1-9]\d{0,8})\.([1-9]\d{0,4})([a-z]{2})\]$/;
const WRAPPED_LEGACY_TAG = /^\[cite:([a-z2-9]{5,6})\.([1-9]\d{0,4})\]$/;
const WRAPPED_SHORT_INCOMPLETE = /^\[:(?:[1-9]\d{0,8}(?:\.(?:[1-9]\d{0,4}[a-z]{0,2})?)?)?$/;
const WRAPPED_LEGACY_INCOMPLETE =
  /^\[(?:c|ci|cit|cite|cite:(?:[a-z2-9]{0,6}|[a-z2-9]{5,6}\.(?:[1-9]\d{0,4})?))$/;

export interface InlineScanOptions {
  /**
   * When present, an inline code span whose entire CommonMark content is a single sentence handle
   * for which this predicate returns true counts as that handle; every other code span stays
   * literal (#4380).
   */
  isGivenCodeSpanHandle?: (ref: SentenceRef) => boolean;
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
  let at = from;
  while (at < source.length) {
    if (source[at] === "\n" && source[at + 1] === "\n") return -1;
    if (source[at] === "`") {
      let run = 0;
      while (at + run < source.length && source[at + run] === "`") run++;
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
  const normalized = raw.replace(/\r?\n/g, " ");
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

/**
 * Parses an inline code span's inner text as a single sentence handle when its whole CommonMark
 * content is one handle that `isGiven` confirms this conversation was given.
 */
export function matchCodeSpanHandle(
  rawInner: string,
  isGiven: (ref: SentenceRef) => boolean,
): ParsedInlineTag | null {
  const content = codeSpanContent(rawInner);
  const shortMatch = WRAPPED_SHORT_TAG.exec(content);
  if (shortMatch?.[1] && shortMatch[2] && shortMatch[3]) {
    const ref: SentenceRef = {
      handle: shortMatch[1],
      index: Number(shortMatch[2]),
      passageNumber: Number(shortMatch[1]),
      check: shortMatch[3],
    };
    return isGiven(ref) ? { kind: "sentence", ...ref, raw: content } : null;
  }
  const legacyMatch = WRAPPED_LEGACY_TAG.exec(content);
  if (legacyMatch?.[1] && legacyMatch[2]) {
    const ref: SentenceRef = {
      handle: legacyMatch[1],
      index: Number(legacyMatch[2]),
    };
    return isGiven(ref) ? { kind: "sentence", ...ref, raw: content } : null;
  }
  return null;
}

/**
 * Whether an unclosed inline code span's trailing text (after `ticks` opening backticks) can still
 * become a single wrapped sentence handle once its closing backticks arrive (#4380).
 */
export function isIncompleteWrappedHandle(afterTicks: string, ticks: number): boolean {
  if (afterTicks.includes("\n") || afterTicks.includes("\r")) return false;
  const hasLeadingSpace = afterTicks.startsWith(" ");
  const body = hasLeadingSpace ? afterTicks.slice(1) : afterTicks;
  if (body === "") return false;
  if (!body.includes("]")) {
    return (
      body === "[" || WRAPPED_SHORT_INCOMPLETE.test(body) || WRAPPED_LEGACY_INCOMPLETE.test(body)
    );
  }
  const closeBracket = body.indexOf("]");
  const tag = body.slice(0, closeBracket + 1);
  if (!WRAPPED_SHORT_TAG.test(tag) && !WRAPPED_LEGACY_TAG.test(tag)) return false;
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
 * code span that can still become one wrapped handle) so raw handle fragments never appear while
 * tokens arrive. Complete handles and non-citation brackets stay intact; when `landed` is true, a
 * bare literal trailing `[` or unclosed code span stays intact too.
 */
export function trimIncompleteCitationTail(source: string, options?: { landed?: boolean }): string {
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
      if (!options?.landed && isIncompleteWrappedHandle(source.slice(at + ticks), ticks)) {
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

/**
 * Code-span Citation handle rule and streaming tail trimming (#4380, #4383):
 * An inline code span counts as a Citation tag only when its entire CommonMark content is a
 * single sentence handle, handle list/range with a given handle, or given passage quote tag.
 * Every other code span stays literal. Shared by writes, deck changes,
 * replies, streamed drafts, and streaming tail trimming.
 */

import { markdownBlockRanges, type TextRange } from "../answers/markdown";
import { startsBlock } from "../answers/markdownLines";
import { isIncompleteEscapedTagPrefix } from "./escapedTagPrefix";
import type { SentenceRef } from "./inlineCitations";

const MAX_SHORT_TAG_LENGTH = 600;
const STREAMING_SHORT_PREFIX = /^[ \t]*\d[ \t\d.,，、;；:a-zA-Z_-]*$/;
const CLOSING_PUNCT = /[.,;:!?)\]。，、；：！？）》】」』]/;

const restOfLine = (source: string, from: number): string => {
  const nl = source.indexOf("\n", from);
  const raw = nl === -1 ? source.slice(from) : source.slice(from, nl);
  return raw.endsWith("\r") ? raw.slice(0, -1) : raw;
};

/** Only list markers, quote markers and spaces: where a line's own text starts. */
const CONTAINER_ONLY = /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*$/;

/**
 * Where a removed tag started a line's text, skips the spaces after it and escapes a marker there,
 * so the rest of the line stays text rather than becoming code, a list item, a quote or a heading
 * (#4392).
 */
function keepLineAsText(source: string, from: number): { escape: string; next: number } {
  let next = from;
  while (next < source.length && (source[next] === " " || source[next] === "\t")) next++;
  const line = restOfLine(source, next);
  if (!startsBlock(line)) return { escape: "", next };
  const number = /^\d{1,9}(?=[.)])/.exec(line)?.[0];
  return number ? { escape: `${number}\\`, next: next + number.length } : { escape: "\\", next };
}

/**
 * Removes spacing left behind when a matched tag is stripped, keeping two-space hard line breaks
 * and escaping a following block marker so stripping a leading tag cannot start a new block.
 */
export function stripRemovedTag(
  out: string,
  source: string,
  after: number,
  preserveSpacing: boolean,
): { out: string; next: number } {
  const atLineEnd =
    after >= source.length ||
    source[after] === "\n" ||
    (source[after] === "\r" && source[after + 1] === "\n");
  const lineStartIdx = out.lastIndexOf("\n") + 1;
  const beforeLine = out.slice(lineStartIdx);
  if (!atLineEnd && CONTAINER_ONLY.test(beforeLine) && (preserveSpacing || /\S/.test(beforeLine))) {
    const kept = keepLineAsText(source, after);
    return { out: `${out}${kept.escape}`, next: kept.next };
  }
  if (preserveSpacing) {
    const nextChar = source[after];
    const keepHardBreak = atLineEnd && / {2,}$/.test(beforeLine);
    const trimmedOut =
      out[out.length - 1] === " " &&
      !keepHardBreak &&
      (atLineEnd || nextChar === " " || (nextChar !== undefined && CLOSING_PUNCT.test(nextChar)))
        ? out.slice(0, -1)
        : out;
    return { out: trimmedOut, next: after };
  }
  let trimmed = out.length;
  while (trimmed > 0 && (out[trimmed - 1] === " " || out[trimmed - 1] === "\t")) trimmed--;
  const trailing = out.slice(trimmed);
  const keepHardBreak = atLineEnd && /^ {2,}$/.test(trailing);
  const followedByNextTag =
    after < source.length && (source.startsWith("[cite:", after) || source.startsWith("[:", after));
  let nextOut = out;
  if (!keepHardBreak) {
    nextOut = out.slice(0, trimmed);
    if (
      followedByNextTag &&
      trailing.length > 0 &&
      nextOut.length > 0 &&
      nextOut[nextOut.length - 1] !== "\n"
    ) {
      nextOut += " ";
    }
  }
  let next = after;
  if (nextOut.length === 0 || nextOut[nextOut.length - 1] === "\n") {
    const kept = keepLineAsText(source, next);
    nextOut += kept.escape;
    next = kept.next;
  }
  return { out: nextOut, next };
}

export interface InlineScanOptions {
  /**
   * When present, an inline code span whose entire CommonMark content is a sentence handle or
   * list/range of sentence handles where any handle passes this predicate counts as that tag;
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
  /**
   * When true, also match backslash-escaped tags (`\[cite:…]`, `\[:…]`) in running text and
   * remove their escaping backslash along with the tag while leaving code untouched (#4392).
   */
  stripEscaped?: boolean;
  /** On the conversation-files path, also catch invented `[:…]` tokens so none land as text (#4392). */
  catchAnyShortToken?: boolean;
}

export function isEscaped(source: string, at: number): boolean {
  let slashes = 0;
  for (let i = at - 1; i >= 0 && source[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

export function inlineLimitAt(
  ranges: readonly TextRange[],
  at: number,
  cursor: { index: number },
): number {
  while (cursor.index < ranges.length && (ranges[cursor.index]?.end ?? 0) <= at) cursor.index++;
  const range = ranges[cursor.index];
  return range && at >= range.start ? range.end : -1;
}

export function endOfCodeSpan(
  source: string,
  from: number,
  ticks: number,
  limit = source.length,
): number {
  const end = Math.min(limit, source.length);
  let at = from;
  while (at < end) {
    if (source.charCodeAt(at) === 96) {
      let run = 0;
      while (at + run < end && source.charCodeAt(at + run) === 96) run++;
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
  if ("[cite:".startsWith(tail)) return true;
  // Once the reply is finished, only what could still have been a tag is cut, never words (#4392).
  if (tail.startsWith("[cite:")) return !options?.landed || isIncompleteEscapedTagPrefix(tail);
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
  options?: { landed?: boolean; stripEscaped?: boolean },
): string {
  const checkTrailingSlash = options?.stripEscaped === true && !options?.landed;
  if (!source.includes("[") && !(checkTrailingSlash && source.endsWith("\\"))) return source;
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
  const { fenced: codeRanges, inline: inlineRanges } = markdownBlockRanges(source);
  const inlineCursor = { index: 0 };
  let rangeIdx = 0;
  let at = 0;
  let openAt = -1;
  let openCut = -1;
  let depth = 0;

  while (at < source.length) {
    while (rangeIdx < codeRanges.length && (codeRanges[rangeIdx]?.end ?? 0) <= at) rangeIdx++;
    const activeRange = codeRanges[rangeIdx];
    if (activeRange && at >= activeRange.start) {
      if (activeRange.end >= source.length) return source;
      at = activeRange.end;
      openAt = -1;
      openCut = -1;
      depth = 0;
      continue;
    }
    const ch = source[at];
    if (ch === "`" && !isEscaped(source, at)) {
      let ticks = 0;
      while (at + ticks < source.length && source[at + ticks] === "`") ticks++;
      const limit = inlineLimitAt(inlineRanges, at, inlineCursor);
      const close = limit !== -1 ? endOfCodeSpan(source, at + ticks, ticks, limit) : -1;
      if (close !== -1) {
        const nl = source.indexOf("\n", at);
        if (nl !== -1 && nl < close) {
          openAt = -1;
          openCut = -1;
          depth = 0;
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
      if (limit >= source.length) return source;
      at += ticks;
      continue;
    }
    if (ch === "\n") {
      openAt = -1;
      openCut = -1;
      depth = 0;
      at++;
      continue;
    }
    const escapedOpen = ch === "[" && isEscaped(source, at);
    if (ch === "[" && (!escapedOpen || options?.stripEscaped)) {
      const cutAt = escapedOpen ? at - 1 : at;
      if (openAt === -1) {
        openAt = at;
        openCut = cutAt;
        depth = 0;
      } else if (
        source.startsWith("[cite:", at) ||
        source.startsWith("[:", at) ||
        isIncompleteCitationPrefix(source.slice(at), options)
      ) {
        openAt = at;
        openCut = cutAt;
        depth = 0;
      } else {
        depth++;
      }
    } else if (
      ch === "]" &&
      (!isEscaped(source, at) || (options?.stripEscaped && openCut < openAt)) &&
      openAt !== -1
    ) {
      if (depth === 0) {
        openAt = -1;
        openCut = -1;
      } else {
        depth--;
      }
    }
    at++;
  }

  if (openAt !== -1) {
    const tail = source.slice(openAt);
    if (openCut < openAt) {
      if (!options?.landed && isIncompleteEscapedTagPrefix(tail)) return trimFrom(openCut);
      return source;
    }
    if (isIncompleteCitationPrefix(tail, options)) return trimFrom(openCut);
  }
  if (checkTrailingSlash && isEscaped(source, source.length)) {
    return trimFrom(source.length - 1);
  }
  return source;
}

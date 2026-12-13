/**
 * Inline citations carried inside `propose_changes`, `create_mind`, and `save_as_word` (#3753, #4065):
 * - short sentence handles from `cited: true` (`[:P.Sxx]`, plus comma lists such as
 *   `[:7.2ka, 7.3bd]` or `[:7.2ka, .3bd]`)
 * - legacy sentence handles (`[cite:<handle>.<n>]`, plus lists/ranges such as
 *   `[cite:<handle>.2-3]` or `[cite:<handle>.2, <handle>.3]`)
 * - inline exact quotes (`[cite:passageId: exact quote]` or `[cite:path: exact quote]`, with
 *   ASCII or full-width `:`/`：` and `|`/`｜` separators)
 * Every non-minted citation tag (including malformed or unclosed tags and slipped short handles)
 * is parsed and either confirmed word-for-word into real minted tokens or stripped cleanly with a
 * plain-words report so no raw handle or `[quote not found]` lands in the Note.
 *
 * Known limit (#4065): prose outside Markdown code spans and fenced code blocks that looks like a
 * short handle or slipped handle (for example `[:1.2ka]` or `[:1.2]`) is treated as a handle —
 * stripped when it does not resolve and always reported back to the caller, never silently removed.
 * Code spans (`` `[:1.2ka]` ``) and fenced code blocks stay literal.
 */

import { shortSentenceTag } from "./shortCiteHandles";

export interface SentenceRef {
  /** Legacy 5-6 char passage handle, or stringified passage number for short handles. */
  handle: string;
  index: number;
  /** Present on short handles (`[:P.Sxx]`, #4065). */
  passageNumber?: number;
  check?: string;
}

export type ParsedInlineTag =
  | {
      kind: "sentence";
      handle: string;
      index: number;
      passageNumber?: number;
      check?: string;
      raw: string;
    }
  | { kind: "sentence-list"; refs: readonly SentenceRef[]; raw: string }
  | { kind: "passage"; ref: string; quote: string; raw: string }
  | { kind: "file"; ref: string; quote: string; raw: string }
  | { kind: "malformed"; raw: string };

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^\n]*)/;
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const MINTED_TOKEN_INNER = /^[a-z0-9]{8}$/;
export const SENTENCE_REF_INNER = /^([a-z2-9]{5,6})\.([1-9]\d{0,4})$/;
export const SENTENCE_REF_TAG = /^\[cite:([a-z2-9]{5,6})\.([1-9]\d{0,4})\]$/;
export const SENTENCE_REF_GLOBAL = /\[cite:([a-z2-9]{5,6})\.([1-9]\d{0,4})\]/g;
export const SHORT_SENTENCE_REF_INNER = /^([1-9]\d{0,8})\.([1-9]\d{0,4})([a-z]{2})$/;
export const SHORT_SENTENCE_REF_TAG = /^\[:([1-9]\d{0,8})\.([1-9]\d{0,4})([a-z]{2})\]$/;
export const SHORT_SENTENCE_REF_GLOBAL = /\[:([1-9]\d{0,8})\.([1-9]\d{0,4})([a-z]{2})\]/g;
export const CITATION_OR_HANDLE_TAG =
  /\[(?:cite:([a-z0-9]{1,32}|[a-z2-9]{5,6}\.[1-9]\d{0,4})|:([1-9]\d{0,8}\.[1-9]\d{0,4}[a-z]{2}))\]/g;
export const CITATION_OR_HANDLE_EXACT =
  /^\[(?:cite:([a-z0-9]{1,32}|[a-z2-9]{5,6}\.[1-9]\d{0,4})|:([1-9]\d{0,8}\.[1-9]\d{0,4}[a-z]{2}))\]$/;

const LIST_ITEM_WITH_HANDLE =
  /^([a-z2-9]{5,6})\.([1-9]\d{0,4})(?:\s*[-–—]\s*(?:([a-z2-9]{5,6})\.)?([1-9]\d{0,4}))?$/;
const LIST_ITEM_SHORTHAND = /^\.?([1-9]\d{0,4})(?:\s*[-–—]\s*\.?([1-9]\d{0,4}))?$/;
const SHORT_LIST_SHORTHAND = /^\.?([1-9]\d{0,4})([a-z]{2})$/;
const SHORT_HANDLE_LOOKALIKE = /^\d+(?:\.\d*|[a-z]|[-_,;:][1-9]\d*[a-z]{1,3}$)/i;
const SHORT_UNCLOSED_LOOKALIKE = /^\d+\.\d/;
const MAX_RANGE_SPAN = 20;
const MAX_LIST_REFS = 40;
const MAX_SHORT_TAG_LENGTH = 600;
const QUOTE_SEPARATORS = new Set([":", "：", "|", "｜"]);

/** Extracts the inner token from a bracketed `[cite:…]` or `[:P.Sxx]` tag, or returns `raw` trimmed. */
export function extractCitationToken(raw: string): string {
  const trimmed = raw.trim();
  const match = CITATION_OR_HANDLE_EXACT.exec(trimmed);
  return match?.[1] ?? match?.[2] ?? trimmed;
}

/** Extracts every unique inner token from `[cite:…]` and `[:P.Sxx]` tags in `text`. */
export function extractCitationTokens(text: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(CITATION_OR_HANDLE_TAG)) {
    const token = match[1] ?? match[2];
    if (token && !seen.has(token)) {
      seen.add(token);
      tokens.push(token);
    }
  }
  return tokens;
}

/** Parses a single sentence handle in either short (`[:P.Sxx]` / `P.Sxx`) or legacy (`[cite:h.S]` / `h.S`) form. */
export function parseSentenceHandle(input: string): SentenceRef | null {
  const trimmed = input.trim();
  const shortMatch = SHORT_SENTENCE_REF_TAG.exec(trimmed) ?? SHORT_SENTENCE_REF_INNER.exec(trimmed);
  if (shortMatch?.[1] && shortMatch[2] && shortMatch[3]) {
    return {
      handle: shortMatch[1],
      index: Number(shortMatch[2]),
      passageNumber: Number(shortMatch[1]),
      check: shortMatch[3],
    };
  }
  const legacyMatch = SENTENCE_REF_TAG.exec(trimmed) ?? SENTENCE_REF_INNER.exec(trimmed);
  if (legacyMatch?.[1] && legacyMatch[2]) {
    return {
      handle: legacyMatch[1],
      index: Number(legacyMatch[2]),
    };
  }
  return null;
}

/** Formats a parsed `SentenceRef` back to its canonical bracketed handle form. */
export function sentenceRefTag(ref: SentenceRef): string {
  if (ref.passageNumber !== undefined && ref.check !== undefined) {
    return shortSentenceTag(ref.passageNumber, ref.index, ref.check);
  }
  return `[cite:${ref.handle}.${ref.index}]`;
}

/** Collision-free lookup key distinguishing short handles (including check bigram) from legacy ones. */
export function sentenceRefKey(ref: SentenceRef): string {
  if (ref.passageNumber !== undefined && ref.check !== undefined) {
    return `short\u0000${ref.passageNumber}\u0000${ref.index}\u0000${ref.check}`;
  }
  return `legacy\u0000${ref.handle}\u0000${ref.index}`;
}

const looksLikePath = (ref: string) =>
  ref.startsWith("/") || ref.startsWith("~") || WINDOWS_DRIVE.test(ref) || ref.includes("\\");

function findQuoteSeparator(inner: string): number {
  const from = WINDOWS_DRIVE.test(inner) ? 2 : 0;
  for (let i = from; i < inner.length; i++) {
    if (QUOTE_SEPARATORS.has(inner[i] ?? "")) return i;
  }
  return -1;
}

function parseSentenceList(inner: string): SentenceRef[] | null {
  const parts = inner
    .split(/[,，、;；]+/)
    .map((each) => each.trim())
    .filter((each) => each !== "");
  if (parts.length === 0) return null;
  const refs: SentenceRef[] = [];
  let lastHandle: string | null = null;
  for (const part of parts) {
    const full = LIST_ITEM_WITH_HANDLE.exec(part);
    if (full?.[1] && full[2]) {
      const handle = full[1];
      const start = Number(full[2]);
      const endHandle = full[3];
      const end = full[4] ? Number(full[4]) : start;
      if (endHandle && endHandle !== handle) return null;
      if (end < start || end - start + 1 > MAX_RANGE_SPAN) return null;
      for (let index = start; index <= end; index++) {
        refs.push({ handle, index });
        if (refs.length > MAX_LIST_REFS) return null;
      }
      lastHandle = handle;
      continue;
    }
    const short = lastHandle ? LIST_ITEM_SHORTHAND.exec(part) : null;
    if (short?.[1] && lastHandle) {
      const start = Number(short[1]);
      const end = short[2] ? Number(short[2]) : start;
      if (end < start || end - start + 1 > MAX_RANGE_SPAN) return null;
      for (let index = start; index <= end; index++) {
        refs.push({ handle: lastHandle, index });
        if (refs.length > MAX_LIST_REFS) return null;
      }
      continue;
    }
    return null;
  }
  return refs.length > 0 ? refs : null;
}

function endOfFence(source: string, from: number, char: string, length: number): number {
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

function endOfCodeSpan(source: string, from: number, ticks: number): number {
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
 * Parses a `[cite:...` tag starting at `at`. Returns `null` only for valid 8-character minted
 * tokens (`[cite:<token>]`), which `tokensIn` resolves directly. Every other `[cite:...` form —
 * sentence handles, handle lists/ranges, inline quotes, bare handles without `.n`, malformed tags,
 * and unclosed tags — returns a `ParsedInlineTag`.
 */
function matchInlineTag(
  source: string,
  at: number,
  lineUnclosedBrackets: number,
  inTableRow: boolean,
): { tag: ParsedInlineTag; end: number } | null {
  if (!source.startsWith("[cite:", at)) return null;
  const innerStart = at + "[cite:".length;
  let i = innerStart;
  let depth = 0;
  let end = -1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\n") {
      const stop = i > at && source[i - 1] === "\r" ? i - 1 : i;
      return { tag: { kind: "malformed", raw: source.slice(at, stop) }, end: stop };
    }
    if (ch === "[") {
      // A new `[cite:` or short `[:P.Sxx]` before the current tag closes means an unbalanced `[`.
      if (
        !isEscaped(source, i) &&
        (source.startsWith("[cite:", i) ||
          (source.startsWith("[:", i) && SHORT_HANDLE_LOOKALIKE.test(source.slice(i + 2, i + 16))))
      ) {
        const raw = source.slice(at, i).trimEnd();
        return { tag: { kind: "malformed", raw }, end: i };
      }
      if (!isEscaped(source, i)) depth++;
    } else if (ch === "]" && !isEscaped(source, i)) {
      if (depth === 0) {
        end = i + 1;
        break;
      }
      depth--;
    }
    i++;
  }
  if (end === -1) {
    return { tag: { kind: "malformed", raw: source.slice(at) }, end: source.length };
  }

  let inner = source.slice(innerStart, end - 1);
  if (MINTED_TOKEN_INNER.test(inner)) return null;

  // When a quote itself contains an unescaped bare `]` (e.g. `Step 1] open gate.`), extend to an
  // unescaped closing `]` on the same line only if nothing after `end` crosses a sentence break,
  // another `[`, an escaped `\]`, or a table cell boundary, and prose before `[cite:` didn't open `[`.
  const afterClose = source[end];
  const looksCompleteBeforeProse =
    /[.!?。！？]$/.test(inner.trimEnd()) &&
    (afterClose === "." || afterClose === "。" || afterClose === " " || afterClose === "\t");
  if (
    !looksCompleteBeforeProse &&
    lineUnclosedBrackets === 0 &&
    !SENTENCE_REF_INNER.test(inner) &&
    parseSentenceList(inner) === null &&
    findQuoteSeparator(inner) !== -1
  ) {
    let scan = end;
    let lastRight = -1;
    while (scan < source.length) {
      const ch = source[scan];
      if (ch === "\n" || ch === "[" || (inTableRow && ch === "|")) break;
      if (
        (ch === "." || ch === "!" || ch === "?" || ch === "。" || ch === "！" || ch === "？") &&
        (source[scan + 1] === " " || source[scan + 1] === "\t")
      ) {
        break;
      }
      if (ch === "]" && !isEscaped(source, scan)) lastRight = scan;
      scan++;
    }
    if (lastRight !== -1) {
      end = lastRight + 1;
      inner = source.slice(innerStart, end - 1);
    }
  }

  const raw = source.slice(at, end);
  const sentenceMatch = SENTENCE_REF_INNER.exec(inner);
  if (sentenceMatch?.[1] && sentenceMatch[2]) {
    return {
      tag: {
        kind: "sentence",
        handle: sentenceMatch[1],
        index: Number(sentenceMatch[2]),
        raw,
      },
      end,
    };
  }
  const list = parseSentenceList(inner);
  if (list) {
    return { tag: { kind: "sentence-list", refs: list, raw }, end };
  }
  const sep = findQuoteSeparator(inner);
  if (sep !== -1) {
    const ref = inner.slice(0, sep).trim();
    const quote = inner.slice(sep + 1).trim();
    if (ref !== "" && quote !== "") {
      return {
        tag: {
          kind: looksLikePath(ref) ? "file" : "passage",
          ref,
          quote,
          raw,
        },
        end,
      };
    }
  }
  return { tag: { kind: "malformed", raw }, end };
}

function parseShortSentenceList(inner: string): SentenceRef[] | null {
  const parts = inner
    .split(/[,，、;；]+/)
    .map((each) => each.trim())
    .filter((each) => each !== "");
  if (parts.length < 2) return null;
  const refs: SentenceRef[] = [];
  let lastPassage: number | null = null;
  for (const part of parts) {
    const full = SHORT_SENTENCE_REF_INNER.exec(part);
    if (full?.[1] && full[2] && full[3]) {
      const passageNumber = Number(full[1]);
      refs.push({
        handle: full[1],
        index: Number(full[2]),
        passageNumber,
        check: full[3],
      });
      if (refs.length > MAX_LIST_REFS) return null;
      lastPassage = passageNumber;
      continue;
    }
    const short = lastPassage !== null ? SHORT_LIST_SHORTHAND.exec(part) : null;
    if (short?.[1] && short[2] && lastPassage !== null) {
      refs.push({
        handle: String(lastPassage),
        index: Number(short[1]),
        passageNumber: lastPassage,
        check: short[2],
      });
      if (refs.length > MAX_LIST_REFS) return null;
      continue;
    }
    return null;
  }
  return refs.length > 0 ? refs : null;
}

/**
 * Parses a short handle tag (`[:P.Sxx]`, a comma list of them, or a slipped handle attempt)
 * starting at `at`. Leaves non-handle bracketed text such as POSIX classes (`[:alpha:]`),
 * smileys (`[:)]`), or bare numbers (`[:30]`) untouched (#4065).
 */
function matchShortInlineTag(
  source: string,
  at: number,
): { tag: ParsedInlineTag; end: number } | null {
  if (!source.startsWith("[:", at)) return null;
  const innerStart = at + 2;
  const limit = Math.min(source.length, at + MAX_SHORT_TAG_LENGTH);
  let i = innerStart;
  let end = -1;
  while (i < limit) {
    const ch = source[i];
    if (ch === "\n") {
      const stop = i > at && source[i - 1] === "\r" ? i - 1 : i;
      const inner = source.slice(innerStart, stop);
      return SHORT_UNCLOSED_LOOKALIKE.test(inner)
        ? { tag: { kind: "malformed", raw: source.slice(at, stop) }, end: stop }
        : null;
    }
    if (
      ch === "[" &&
      !isEscaped(source, i) &&
      (source.startsWith("[cite:", i) || source.startsWith("[:", i))
    ) {
      const raw = source.slice(at, i).trimEnd();
      const inner = raw.slice(2);
      return SHORT_UNCLOSED_LOOKALIKE.test(inner)
        ? { tag: { kind: "malformed", raw }, end: i }
        : null;
    }
    if (ch === "]" && !isEscaped(source, i)) {
      end = i + 1;
      break;
    }
    i++;
  }
  if (end === -1) {
    const inner = source.slice(innerStart, limit);
    return SHORT_UNCLOSED_LOOKALIKE.test(inner)
      ? { tag: { kind: "malformed", raw: source.slice(at, limit) }, end: limit }
      : null;
  }

  const raw = source.slice(at, end);
  const inner = source.slice(innerStart, end - 1);
  const single = SHORT_SENTENCE_REF_INNER.exec(inner);
  if (single?.[1] && single[2] && single[3]) {
    return {
      tag: {
        kind: "sentence",
        handle: single[1],
        index: Number(single[2]),
        passageNumber: Number(single[1]),
        check: single[3],
        raw,
      },
      end,
    };
  }
  const list = parseShortSentenceList(inner);
  if (list) {
    return { tag: { kind: "sentence-list", refs: list, raw }, end };
  }
  if (SHORT_HANDLE_LOOKALIKE.test(inner.trim())) {
    return { tag: { kind: "malformed", raw }, end };
  }
  return null;
}

function isEscaped(source: string, at: number): boolean {
  let slashes = 0;
  for (let i = at - 1; i >= 0 && source[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

/** Scans `source` outside fenced code blocks and inline code spans, rewriting inline quote tags. */
function scanOne(
  source: string,
  replace: ((tag: ParsedInlineTag) => string | null) | null,
  found: ParsedInlineTag[],
): string {
  let out = "";
  let at = 0;
  let lineStart = true;
  let lineUnclosedBrackets = 0;
  let inTableRow = false;

  const resetLine = () => {
    lineStart = true;
    lineUnclosedBrackets = 0;
    inTableRow = false;
  };

  const stripAt = (after: number): number => {
    const atLineEnd =
      after >= source.length ||
      source[after] === "\n" ||
      (source[after] === "\r" && source[after + 1] === "\n");
    let trimmed = out.length;
    while (trimmed > 0 && (out[trimmed - 1] === " " || out[trimmed - 1] === "\t")) trimmed--;
    const trailing = out.slice(trimmed);
    const keepHardBreak = atLineEnd && /^ {2,}$/.test(trailing);
    const followedByNextTag =
      after < source.length &&
      (source.startsWith("[cite:", after) || source.startsWith("[:", after));
    if (!keepHardBreak) {
      out = out.slice(0, trimmed);
      if (
        followedByNextTag &&
        trailing.length > 0 &&
        out.length > 0 &&
        out[out.length - 1] !== "\n"
      ) {
        out += " ";
      }
    }
    let next = after;
    if (out.length === 0 || out[out.length - 1] === "\n") {
      while (next < source.length && (source[next] === " " || source[next] === "\t")) next++;
      // Prevent stripping a leading tag from turning non-fence text into a Markdown code fence.
      if (FENCE_OPEN.test(source.slice(next))) out += "\\";
    }
    return next;
  };

  while (at < source.length) {
    if (lineStart) {
      const fence = FENCE_OPEN.exec(source.slice(at));
      if (fence?.[1]) {
        const mark = fence[1];
        const info = fence[2] ?? "";
        if (mark[0] !== "`" || !info.includes("`")) {
          const newline = source.indexOf("\n", at);
          const bodyStart = newline === -1 ? source.length : newline + 1;
          const end =
            newline === -1
              ? source.length
              : endOfFence(source, bodyStart, mark[0] ?? "`", mark.length);
          out += source.slice(at, end);
          at = end;
          resetLine();
          continue;
        }
      }
      inTableRow = /^ {0,3}\|/.test(source.slice(at, at + 4));
    }
    const ch = source[at];
    if (ch === "`") {
      let ticks = 0;
      while (at + ticks < source.length && source[at + ticks] === "`") ticks++;
      const close = endOfCodeSpan(source, at + ticks, ticks);
      if (close !== -1) {
        out += source.slice(at, close);
        if (source[close - 1] === "\n") resetLine();
        else lineStart = false;
        at = close;
        continue;
      }
      out += source.slice(at, at + ticks);
      lineStart = false;
      at += ticks;
      continue;
    }
    if (ch === "[" && !isEscaped(source, at)) {
      const matched = source.startsWith("[cite:", at)
        ? matchInlineTag(source, at, lineUnclosedBrackets, inTableRow)
        : source.startsWith("[:", at)
          ? matchShortInlineTag(source, at)
          : null;
      if (matched) {
        if (replace === null) {
          found.push(matched.tag);
          out += source.slice(at, matched.end);
          at = matched.end;
          lineStart = false;
        } else {
          const put = replace(matched.tag);
          if (put !== null) {
            out += put;
            at = matched.end;
            lineStart = false;
          } else {
            at = stripAt(matched.end);
            // Keep lineStart tied to the original source line, not post-strip output spacing.
            lineStart = false;
          }
        }
        continue;
      }
    }
    if (ch === "[" && !isEscaped(source, at)) {
      lineUnclosedBrackets++;
    } else if (ch === "]" && !isEscaped(source, at) && lineUnclosedBrackets > 0) {
      lineUnclosedBrackets--;
    }
    out += ch;
    if (ch === "\n") resetLine();
    else lineStart = false;
    at++;
  }
  return out;
}

export function findInlineQuoteTags(texts: readonly string[]): ParsedInlineTag[] {
  const found: ParsedInlineTag[] = [];
  for (const each of texts) scanOne(each, null, found);
  return found;
}

export function rewriteInlineQuoteTags(
  texts: readonly string[],
  resolve: (tag: ParsedInlineTag) => string | null,
): string[] {
  const dummy: ParsedInlineTag[] = [];
  return texts.map((each) => scanOne(each, resolve, dummy));
}

const STREAMING_SHORT_PREFIX = /^[ \t]*\d[ \t\d.,，、;；:a-zA-Z_-]*$/;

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
 * reply (outside fenced code blocks and inline code spans) so raw handle fragments never appear
 * while tokens arrive. Complete handles and non-citation brackets stay intact; when `landed` is
 * true, a bare literal trailing `[` stays intact too.
 */
export function trimIncompleteCitationTail(source: string, options?: { landed?: boolean }): string {
  if (!source.includes("[")) return source;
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
      // Unclosed inline code span runs to end of string: keep literal.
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

  // Drop a single space/tab immediately before the held-back handle when preceded by non-space on
  // the same line (preserving Markdown two-space hard breaks).
  let cut = openAt;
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
}

/**
 * Splits a Document's text into Passages. Pure: it runs in the processing
 * worker and in tests.
 */
import { graphemeBoundary } from "../../shared/graphemes";
import { CJK, isCjk } from "../../shared/text";
import type { UnitText } from "../../shared/units";

export interface PassageParameters {
  /** The most approximate tokens a Passage holds. */
  maxTokens: number;
  /** The most approximate tokens a Passage shares with the one before it. */
  overlapTokens: number;
  /** How many consecutive Passages a sliding window spans. */
  windowSize: number;
  /** How far the window moves on from one Passage to the next. */
  windowStep: number;
}

/**
 * About 500-token Passages overlapping by 200 tokens, each recording a sliding
 * window of 3 Passages with step 1 (ADR-0009: with the built-in model, hybrid
 * search found 17 of 20 evaluation questions at 500/200 against 15 at the old
 * backend's 400/200). Token counts are approximate; there is no tokenizer
 * dependency. Changing these needs a new `PROCESSING_VERSION`.
 */
export const PASSAGE_PARAMETERS: PassageParameters = {
  maxTokens: 500,
  overlapTokens: 200,
  windowSize: 3,
  windowStep: 1,
};

/**
 * A Document's text, Unit by Unit (pages, slides, sections, blocks of rows
 * or lines; see src/shared/units.ts). `page` is the Unit's number, from 1.
 */
export type PageText = UnitText;

/**
 * Passages don't run from one sheet into the next: a Citation names Units
 * of one sheet. Everything else runs on.
 */
const groupOf = (unit: PageText): string =>
  unit.kind === "rows" ? `sheet:${unit.label?.sheet ?? ""}` : "";

export interface BuiltPassage {
  /** From 0, in reading order. */
  position: number;
  /** The pages the Passage covers; it can cross a page break. Null without pages. */
  pageFrom: number | null;
  pageTo: number | null;
  /** Positions of the first and last Passage in this Passage's sliding window. */
  windowFrom: number;
  windowTo: number;
  text: string;
}

/** A built Passage with the text it adds past what it repeats of the Passage before it (#3989). */
export interface BuiltPassageWithOwn extends BuiltPassage {
  ownText: string;
}

/**
 * Joins pages in the laid-out text, so a page break is a blank line. The
 * Citation check finds where each page starts in a Passage by this
 * (`withPageMarks` in ../answers/citations).
 */
const PAGE_BREAK = "\n\n";

/**
 * The text of the Units (pages, slides, sections, rows, lines) laid out as one
 * text, as Passages are built from it.
 */
export function laidOut(units: readonly PageText[]): string {
  return units
    .map((unit) => unit.text.trim())
    .filter((text) => text !== "")
    .join(PAGE_BREAK);
}

/**
 * A run of non-CJK, non-space characters (a word), or one CJK character, each
 * with its trailing whitespace. Leading whitespace is its own match. Together
 * they cover the text.
 */
const WORD = new RegExp(`\\s+|[${CJK}]\\s*|[^\\s${CJK}]+\\s*`, "gu");

interface Piece {
  start: number;
  end: number;
  tokens: number;
}

/**
 * Roughly how many tokens a language model would count, as the retrieval
 * prototype counted them (ADR-0009): one per CJK character, and one per four
 * other characters, whitespace included.
 */
export function approximateTokens(text: string): number {
  let tokens = 0;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code < 128) {
      tokens += 0.25;
      continue;
    }
    // A character past the first 65,536 is two code units.
    const low = text.charCodeAt(at + 1);
    const pair = code >= 0xd800 && code <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
    const character = pair ? text.slice(at, at + 2) : (text[at] ?? "");
    if (pair) at++;
    tokens += isCjk(character) ? 1 : 0.25;
  }
  return tokens;
}

/**
 * A line's tokens: its CJK characters, plus a quarter of the rest, rounded up.
 * The retrieval prototype counted each line this way, so these are the sizes
 * of the Passages that ADR-0009 measured.
 */
const lineTokens = (line: string) => Math.ceil(approximateTokens(line));

function item<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) throw new RangeError(`No item at index ${index}.`);
  return value;
}

/**
 * Splits [start, end) of `text`, a line too long for a Passage, into words. A
 * word longer than `maxWordTokens` (a URL, a base64 blob) is cut into parts on
 * grapheme cluster boundaries so surrogate pairs, flags, skin-tone modifiers,
 * ZWJ sequences and combining marks stay whole.
 */
function pushWords(
  text: string,
  start: number,
  end: number,
  maxWordTokens: number,
  out: Piece[],
  stepPastLow = false,
) {
  for (const match of text.slice(start, end).matchAll(WORD)) {
    const wordStart = start + match.index;
    const word = match[0];
    const tokens = approximateTokens(word);
    if (tokens <= maxWordTokens) {
      out.push({ start: wordStart, end: wordStart + word.length, tokens });
      continue;
    }
    const size = Math.max(1, Math.floor(maxWordTokens * 4));
    let cut = 0;
    while (cut < word.length) {
      let next = Math.min(word.length, cut + size);
      if (next < word.length) {
        const before = word.charCodeAt(next - 1);
        const after = word.charCodeAt(next);
        if (stepPastLow) {
          if (after >= 0xdc00 && after <= 0xdfff) next++;
        } else if (after >= 0xdc00 && after <= 0xdfff && !(before >= 0xd800 && before <= 0xdbff)) {
          // Lone low surrogate: keep the step past it so Passages stored before this change read back without repeating.
          next++;
        } else if (before >= 128 || after >= 128 || (before === 0x0d && after === 0x0a)) {
          const boundary = cut + graphemeBoundary(word.slice(cut, next + 257), next - cut);
          if (boundary > cut) {
            next = boundary;
          } else if (after >= 0xdc00 && after <= 0xdfff) {
            next++;
          }
        }
      }
      out.push({
        start: wordStart + cut,
        end: wordStart + next,
        tokens: approximateTokens(word.slice(cut, next)),
      });
      cut = next;
    }
  }
}

/**
 * Whether the first or last line of a text is part of a line longer than a Passage, and so is split
 * into words, though the text holds too little of it to show.
 */
interface LinesSplit {
  first: boolean;
  last: boolean;
}

const NONE_SPLIT: LinesSplit = { first: false, last: false };

/**
 * The pieces Passages are made of: the text's lines, each with its line break
 * (pdf.js ends each line of a page with one), leaving out blank lines. A line
 * longer than a Passage is split into words, as LangChain's recursive splitter
 * falls back from lines to words.
 */
function toPieces(
  text: string,
  maxTokens: number,
  split: LinesSplit = NONE_SPLIT,
  stepPastLow = false,
): Piece[] {
  const pieces: Piece[] = [];
  let start = 0;
  while (start < text.length) {
    const lineBreak = text.indexOf("\n", start);
    const end = lineBreak < 0 ? text.length : lineBreak + 1;
    const line = text.slice(start, end);
    if (line.trim()) {
      const tokens = lineTokens(line);
      const words = (split.first && start === 0) || (split.last && lineBreak < 0);
      if (tokens <= maxTokens && !words) pieces.push({ start, end, tokens });
      // A word at most a quarter of a Passage leaves room for the overlap.
      else pushWords(text, start, end, maxTokens / 4, pieces, stepPastLow);
    }
    start = end;
  }
  return pieces;
}

/** Lays the pages out as one text and returns it with a lookup from offset to page. */
function layOut(pages: readonly PageText[]) {
  const starts: { offset: number; page: number | null }[] = [];
  let offset = 0;
  for (const { page, text } of pages) {
    const trimmed = text.trim();
    if (!trimmed) continue;
    if (offset > 0) offset += PAGE_BREAK.length;
    starts.push({ offset, page });
    offset += trimmed.length;
  }
  const text = laidOut(pages);
  const pageAt = (at: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (item(starts, middle).offset <= at) low = middle;
      else high = middle - 1;
    }
    return starts[low];
  };
  return { text, pageAt };
}

/**
 * Builds overlapping Passages of at most `maxTokens`, as the retrieval
 * prototype did (ADR-0009) and the old backend's LangChain splitter before
 * it: whole lines are added to a Passage until the next one would take it
 * over `maxTokens`; the next Passage then starts with the last lines of this
 * one, at most `overlapTokens` of them. Passages run across page breaks,
 * recording the range of pages they cover.
 */
export function buildPassages(
  pages: readonly PageText[],
  parameters: PassageParameters = PASSAGE_PARAMETERS,
): BuiltPassage[] {
  return buildPassagesWithOwn(pages, parameters).map(({ ownText: _own, ...passage }) => passage);
}

/** Like `buildPassages`, also returning each Passage's text past its overlap with the one before (#3989). */
export function buildPassagesWithOwn(
  pages: readonly PageText[],
  parameters: PassageParameters = PASSAGE_PARAMETERS,
): BuiltPassageWithOwn[] {
  const { windowSize, windowStep } = parameters;
  // Runs of Units a Passage may cross: the whole Document, or one sheet.
  const groups: PageText[][] = [];
  for (const page of pages) {
    const current = groups.at(-1);
    if (current && groupOf(current[0] as PageText) === groupOf(page)) current.push(page);
    else groups.push([page]);
  }
  const spans = groups.flatMap((group) => passageSpans(group, parameters));

  // The old backend's sliding window: each Passage joins the window, and once
  // it holds more than `windowSize` Passages the oldest `windowStep` leave.
  const window: number[] = [];
  return spans.map((span, position) => {
    window.push(position);
    if (window.length > windowSize) window.splice(0, windowStep);
    return {
      position,
      ...span,
      windowFrom: item(window, 0),
      windowTo: position,
    };
  });
}

/** The Passages of a run of Units, before they are numbered and windowed. */
function passageSpans(
  pages: readonly PageText[],
  { maxTokens, overlapTokens }: PassageParameters,
): (Pick<BuiltPassage, "pageFrom" | "pageTo" | "text"> & { ownText: string })[] {
  const { text, pageAt } = layOut(pages);
  const ranges = textRanges(text, maxTokens, overlapTokens);
  return ranges.map(({ start, end }, index) => {
    const ownFrom = Math.max(start, ranges[index - 1]?.end ?? 0);
    return {
      pageFrom: pageAt(start)?.page ?? null,
      pageTo: pageAt(end - 1)?.page ?? null,
      text: text.slice(start, end).trim(),
      ownText: text.slice(ownFrom, end).trim(),
    };
  });
}

/** The text a stored Passage adds past what it repeats of the Passage before it (#3989). */
export function ownTextAfter(previous: string | undefined, text: string): string {
  if (previous === undefined) return text;
  return text.slice(repeatedStart(previous, text)).trimStart();
}

function textRanges(text: string, maxTokens: number, overlapTokens: number) {
  const pieces = toPieces(text, maxTokens);
  if (pieces.length === 0) return [];

  // LangChain's _merge_splits: [from, to] of the pieces in each Passage.
  const spans: [number, number][] = [];
  let from = 0;
  let total = 0;
  pieces.forEach((piece, index) => {
    if (total + piece.tokens > maxTokens && index > from) {
      spans.push([from, index - 1]);
      // Keep a tail of at most `overlapTokens` that leaves room for this piece.
      while (from < index && (total > overlapTokens || total + piece.tokens > maxTokens)) {
        total -= item(pieces, from).tokens;
        from++;
      }
    }
    total += piece.tokens;
  });
  spans.push([from, pieces.length - 1]);

  return spans.map(([first, last]) => ({
    start: item(pieces, first).start,
    end: item(pieces, last).end,
  }));
}

/**
 * How many characters at the start of `next` repeat the end of `previous`, the Passage before it
 * in the same text: the tail `textRanges` kept of `previous` to begin `next` with. Each tail that
 * reads the same is pieced with what follows it as `textRanges` pieces text, and taken only when
 * `textRanges` would have ended `previous` there and kept exactly that tail, so a line said twice,
 * or a Passage the same as the one before, is not taken for the overlap (#3970). 0 when none is.
 */
export function repeatedStart(
  previous: string,
  next: string,
  { maxTokens, overlapTokens }: PassageParameters = PASSAGE_PARAMETERS,
): number {
  const lowest = earliestTail(previous, overlapTokens, maxTokens);
  // Lines are pieced on their own, so only those from the last one before the tail's first line
  // are pieced, and the ones before it are counted.
  let from = previous.lastIndexOf("\n", lowest - 1);
  while (from > 0 && !previous.slice(previous.lastIndexOf("\n", from - 1) + 1, from).trim())
    from = previous.lastIndexOf("\n", from - 1);
  from = from > 0 ? previous.lastIndexOf("\n", from - 1) + 1 : 0;
  const kept = (start: number, split: LinesSplit, stepPastLow: boolean) => {
    const text = previous + next.slice(previous.length - start);
    const comingAt = text.slice(previous.length).search(/\S/);
    const comingLine = comingAt < 0 ? -1 : text.indexOf("\n", previous.length + comingAt);
    const to = comingLine < 0 ? text.length : comingLine + 1;
    const pieces = toPieces(
      text.slice(from, to),
      maxTokens,
      {
        first: split.first && from === 0,
        last: split.last && to === text.length,
      },
      stepPastLow,
    ).map((piece) => ({ ...piece, start: piece.start + from, end: piece.end + from }));
    const before = linesTokens(previous.slice(0, from), maxTokens, split.first);
    const after = pieces.findIndex((piece) => piece.start >= previous.length);
    const first = pieces.findIndex((piece) => piece.end > start);
    const tail = pieces[first];
    const last = pieces[after - 1];
    if (after <= 0 || first <= 0 || !tail || !last) return false;
    if (text.slice(tail.start, start).trim() || text.slice(previous.length, last.end).trim())
      return false;
    const sum = (begin: number, end: number) =>
      pieces.slice(begin, end).reduce((total, piece) => total + piece.tokens, 0);
    const coming = pieces[after];
    if (!coming) return false;
    // The trim took the line break after `next`, if it had one, which `textRanges` counted.
    const ending = coming.end === text.length ? `${text.slice(coming.start)}\n` : null;
    const comings = ending
      ? [coming.tokens, coming.tokens + 0.25, lineTokens(ending)]
      : [coming.tokens];
    return comings.some((tokens) => {
      const fits = (begin: number) => {
        const total = sum(begin, after);
        return total <= overlapTokens && total + tokens <= maxTokens;
      };
      // `previous` ended where the next piece didn't fit, and its tail is the most that fits.
      // The trim took any indentation of its first line, which `textRanges` counted.
      const ended = before + sum(0, after) + tokens + maxTokens / 20 > maxTokens;
      return ended && fits(first) && !fits(first - 1);
    });
  };
  const probe = next.slice(0, 16);
  const reads = (start: number) =>
    previous.length - start <= next.length &&
    (previous.length - start < probe.length
      ? next.startsWith(previous.slice(start))
      : previous.startsWith(probe, start) && next.startsWith(previous.slice(start))) &&
    !/\s/.test(previous[start] ?? " ");
  // `previous` may begin inside a split line, and `next` end inside one.
  const splits = [
    NONE_SPLIT,
    { first: true, last: false },
    { first: false, last: true },
    { first: true, last: true },
  ];
  const candidates: number[] = [];
  for (let start = lowest; start < previous.length; start++) {
    if (!reads(start)) continue;
    candidates.push(start);
    const inFirstLine = !previous.slice(0, start).includes("\n");
    for (const split of splits)
      if ((!split.first || inFirstLine) && kept(start, split, false))
        return previous.length - start;
  }
  // Passages stored before grapheme-boundary cuts stepped past a surrogate pair across the cut.
  for (const start of candidates) {
    const inFirstLine = !previous.slice(0, start).includes("\n");
    for (const split of splits)
      if ((!split.first || inFirstLine) && kept(start, split, true)) return previous.length - start;
  }
  return 0;
}

/** What `toPieces` counts for whole lines of text, the first split into words when `firstSplit`. */
function linesTokens(text: string, maxTokens: number, firstSplit: boolean): number {
  let tokens = 0;
  for (let start = 0; start < text.length; ) {
    const lineBreak = text.indexOf("\n", start);
    const end = lineBreak < 0 ? text.length : lineBreak + 1;
    const line = text.slice(start, end);
    if (line.trim()) {
      const whole = lineTokens(line);
      tokens += whole > maxTokens || (firstSplit && start === 0) ? approximateTokens(line) : whole;
    }
    start = end;
  }
  return tokens;
}

/** One Unicode code point ending at `end`, matching `approximateTokens`'s count. */
function previousCodePoint(text: string, end: number): { at: number; tokens: number } {
  const low = text.charCodeAt(end - 1);
  if (low < 128) return { at: end - 1, tokens: 0.25 };
  const high = end >= 2 ? text.charCodeAt(end - 2) : 0;
  const pair = high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
  const at = pair ? end - 2 : end - 1;
  return { at, tokens: isCjk(text.slice(at, end)) ? 1 : 0.25 };
}

/**
 * The earliest a tail of `text` holding at most `overlapTokens` can start: each whole line
 * between two line breaks counts as `textRanges` counts it, a blank one not at all, and any line
 * that can be split into words (first, last, or longer than `maxTokens`) counts by Unicode code
 * point as `approximateTokens` does.
 */
function earliestTail(text: string, overlapTokens: number, maxTokens: number): number {
  let left = overlapTokens;
  let end = text.length;
  for (let last = true; ; last = false) {
    if (end <= 0) return 0;
    const lineBreak = text.lastIndexOf("\n", end - 1);
    if (!last && lineBreak >= 0) {
      const line = text.slice(lineBreak + 1, end + 1);
      const tokens = line.trim() ? lineTokens(line) : 0;
      if (tokens <= maxTokens) {
        if (tokens > left) return end + 1;
        left -= tokens;
        end = lineBreak;
        continue;
      }
    }
    for (let at = end; at > lineBreak + 1; ) {
      const step = previousCodePoint(text, at);
      left -= step.tokens;
      if (left < 0) return at;
      at = step.at;
    }
    if (lineBreak < 0) return 0;
    end = lineBreak;
  }
}

/** Retains repetitions actually spoken, even when two adjacent indexed Passages have identical text. */
export function livePassageText<T extends Pick<BuiltPassage, "position" | "text">>(
  passages: T[],
  units: readonly PageText[],
): (T & { liveCueWindow?: { start: number; end: number } })[] {
  if (passages.length < 2) return passages;
  const { text, pageAt } = layOut(units);
  const ranges = textRanges(text, PASSAGE_PARAMETERS.maxTokens, PASSAGE_PARAMETERS.overlapTokens);
  if (
    ranges.length !== passages.length ||
    !passages.every((passage, index) => {
      const range = ranges[index];
      return (
        range &&
        passage.position === index &&
        text.slice(range.start, range.end).trim() === passage.text
      );
    })
  )
    return passages;

  return passages.flatMap((passage, index) => {
    const range = item(ranges, index);
    const start = Math.max(range.start, ranges[index - 1]?.end ?? 0);
    const raw = text.slice(start, range.end);
    const body = raw.trim();
    const from = start + raw.length - raw.trimStart().length;
    const to = from + body.length;
    const first = pageAt(from);
    if (!body || !first) return [];
    return [
      {
        ...passage,
        text: body,
        pageFrom: first.page,
        pageTo: pageAt(to - 1)?.page ?? null,
        liveCueWindow: { start: from - first.offset, end: to - first.offset },
      },
    ];
  });
}

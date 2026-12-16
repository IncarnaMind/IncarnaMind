/**
 * Source-line splitting and block-marker helpers shared by `markdownToBlocks` and
 * `fencedCodeRanges` (#4392), tracking each line's exact character offsets in the source text.
 */

import { tableStart } from "../../shared/markdownTables";

export interface SourceLine {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** The level the export writes above a list that starts a level deeper, which its indent alone can't say. */
export const START_LEVEL = /^<!-- start-level: ([1-8]) -->$/;
export const FENCE_LINE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
export const MATH_BLOCK = /^ {0,3}(\$\$|\\\[)(.*)$/;
export const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
export const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
export const QUOTE = /^ {0,3}>/;
export const QUOTE_PREFIX = /^ {0,3}> ?/;
/** A row that starts with a pipe: perhaps a table's heading row, once the row under it is written. */
const PIPE_ROW = /^ {0,3}[|｜]/;
/** A delimiter row, or what one looks like while it is still being written. */
const PARTIAL_DELIMITER = /^[ \t|｜:-]*$/;
export const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;

export const isBlank = (line: string) => line.trim() === "";

export function splitSourceLines(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  while (start <= source.length) {
    let i = start;
    while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i++;
    const text = source.slice(start, i);
    if (i >= source.length) {
      lines.push({ text, start, end: source.length });
      break;
    }
    const next = source[i] === "\r" && source[i + 1] === "\n" ? i + 2 : i + 1;
    lines.push({ text, start, end: next });
    start = next;
  }
  return lines;
}

export function indentOf(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === " ") width++;
    else if (char === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

/** Removes up to `width` columns of indentation while preserving exact source offsets. */
export function dedentLine(line: SourceLine, width: number): SourceLine {
  let removed = 0;
  let index = 0;
  while (index < line.text.length && removed < width) {
    const char = line.text[index];
    if (char === " ") removed++;
    else if (char === "\t") removed += 4 - (removed % 4);
    else break;
    index++;
  }
  return { text: line.text.slice(index), start: line.start + index, end: line.end };
}

export function startsBlock(line: string): boolean {
  return (
    FENCE_LINE.test(line) ||
    MATH_BLOCK.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    LIST_ITEM.test(line)
  );
}

/**
 * While the text streams, whether `texts[i]` may be a table's heading row
 * whose delimiter row is still being written (or is written, but its line
 * hasn't ended: a ":" may still align its last column). Shown before then,
 * it would flash as a paragraph of pipes.
 */
export function tablePending(texts: readonly string[], i: number, open: boolean): boolean {
  if (!open) return false;
  const line = texts[i] as string;
  if (i === texts.length - 1) return PIPE_ROW.test(line);
  if (i + 1 !== texts.length - 1) return false;
  return (
    (PIPE_ROW.test(line) && PARTIAL_DELIMITER.test(texts[i + 1] as string)) ||
    tableStart(texts, i) !== null
  );
}

export interface ListMarker {
  indent: number;
  marker: string;
  /** Where the item's content starts, in columns. */
  contentIndent: number;
  first: string;
  firstOffset: number;
}

export function listMarker(line: string): ListMarker | null {
  if (RULE.test(line)) return null;
  const match = LIST_ITEM.exec(line);
  if (!match) return null;
  const [, indent = "", marker = "-", spacing = "", first = ""] = match;
  const gap = spacing.length === 0 || spacing.length > 4 ? 1 : spacing.length;
  return {
    indent: indent.length,
    marker,
    contentIndent: indent.length + marker.length + gap,
    first: spacing.length > 4 ? `${spacing.slice(1)}${first}` : first,
    firstOffset: indent.length + marker.length + (spacing.length === 0 ? 0 : gap),
  };
}

export const isOrdered = (marker: string) => /\d/.test(marker);
/** Items continue a list when they use the same kind of marker: the same bullet, or the same number delimiter. */
export const sameList = (a: string, b: string) =>
  isOrdered(a) ? isOrdered(b) && a.slice(-1) === b.slice(-1) : a === b;

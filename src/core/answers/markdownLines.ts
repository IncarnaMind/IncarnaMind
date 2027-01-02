/**
 * Source-line splitting and block-marker helpers shared by `markdownToBlocks` and
 * `fencedCodeRanges` (#4392), tracking each line's exact character offsets in the source text.
 */

import type { NodeJSON } from "../../shared/blockJson";
import { tableCellRanges, tableStart } from "../../shared/markdownTables";

export interface SourceLine {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export interface WrittenListItemKind {
  readonly listType: "bulletList" | "orderedList" | "taskList";
  readonly checked?: boolean;
}

export interface MarkdownBlockRanges {
  readonly fenced: TextRange[];
  readonly inline: TextRange[];
  readonly listItems?: WrittenListItemKind[];
}

/** The level the export writes above a list that starts a level deeper, which its indent alone can't say. */
export const START_LEVEL = /^<!-- start-level: ([1-8]) -->$/;
// The lookaheads keep a line that isn't a fence from being tried again for each of its characters.
export const FENCE_LINE = /^( {0,3})(`{3,}|~{3,}(?!~))[ \t]*(?![ \t])([^\s`]*)(?:\s[^`]*)?$/;
export const MATH_BLOCK = /^ {0,3}(\$\$|\\\[)(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
export const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
export const QUOTE = /^ {0,3}>/;
export const QUOTE_PREFIX = /^ {0,3}> ?/;
/** A row that starts with a pipe: perhaps a table's heading row, once the row under it is written. */
const PIPE_ROW = /^ {0,3}[|｜]/;
/** A delimiter row, or what one looks like while it is still being written. */
const PARTIAL_DELIMITER = /^[ \t|｜:-]*$/;
export const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;

/** `text` without the spaces and tabs it ends with. */
export function withoutTrailingSpace(text: string): string {
  let end = text.length;
  while (text[end - 1] === " " || text[end - 1] === "\t") end--;
  return text.slice(0, end);
}

/** A heading's level and title, without the "#"s that may close it; null for any other line. */
export function headingOf(line: string): { level: number; title: string } | null {
  const [, hashes, rest = ""] = HEADING.exec(line) ?? [];
  if (hashes === undefined) return null;
  const title = withoutTrailingSpace(rest);
  let end = title.length;
  while (title[end - 1] === "#") end--;
  const closed = end > 0 && end < title.length && /[ \t]/.test(title[end - 1] as string);
  return {
    level: hashes.length,
    title: closed ? withoutTrailingSpace(title.slice(0, end)) : title,
  };
}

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
    headingOf(line) !== null ||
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
  /** The box after a bullet, "[ ]" or "[x]", which makes it a checklist's item: whether it is ticked. */
  ticked?: boolean;
}

const BOX = /^\[([ xX])\](?:[ \t]+|$)/;
/** A last line that is only the start of a marker, its box included, could still become anything. */
export const PARTIAL_MARKER =
  /^[ \t]*(?:[-*+_]{1,2}|\d{1,9}[.)]?|#{1,6}|>|[`~]{1,2}|\$|\\|[-*+][ \t]+\[(?:[ xX]\]?)?)$/;

export function listMarker(line: string): ListMarker | null {
  if (RULE.test(line)) return null;
  const match = LIST_ITEM.exec(line);
  if (!match) return null;
  const [, indent = "", marker = "-", spacing = "", first = ""] = match;
  const gap = spacing.length === 0 || spacing.length > 4 ? 1 : spacing.length;
  const box = spacing.length > 4 || isOrdered(marker) ? null : BOX.exec(first);
  return {
    indent: indent.length,
    marker,
    contentIndent: indent.length + marker.length + gap,
    first: spacing.length > 4 ? `${spacing.slice(1)}${first}` : first.slice(box?.[0].length ?? 0),
    firstOffset:
      indent.length + marker.length + (spacing.length === 0 ? 0 : gap) + (box?.[0].length ?? 0),
    ...(box && { ticked: box[1] !== " " }),
  };
}

export const isOrdered = (marker: string) => /\d/.test(marker);
/** Items continue a list when they use the same kind of marker: the same bullet, or the same number delimiter. */
export const sameList = (a: string, b: string) =>
  isOrdered(a) ? isOrdered(b) && a.slice(-1) === b.slice(-1) : a === b;

/** The list these items make: a checklist when any has a box, where one without is not ticked. */
export function listOfItems(
  items: readonly { marker: ListMarker; content: NodeJSON[] }[],
): NodeJSON {
  const first = items[0]?.marker.marker ?? "-";
  const boxed = items.some(({ marker }) => marker.ticked !== undefined);
  const content = items.map(({ marker, content: held }) =>
    boxed
      ? { type: "taskItem", attrs: { checked: marker.ticked === true }, content: held }
      : { type: "listItem", content: held },
  );
  if (isOrdered(first)) {
    return {
      type: "orderedList",
      attrs: { start: Number.parseInt(first, 10) || 1 },
      content,
    };
  }
  return { type: boxed ? "taskList" : "bulletList", content };
}

export function collectQuotedLines(
  lines: readonly SourceLine[],
  texts: readonly string[],
  start: number,
  open: boolean,
): { quoted: SourceLine[]; next: number } {
  const quoted: SourceLine[] = [];
  let i = start;
  while (i < lines.length) {
    const cur = lines[i] as SourceLine;
    const prefix = QUOTE_PREFIX.exec(cur.text);
    if (prefix) {
      const cut = prefix[0].length;
      quoted.push({ text: cur.text.slice(cut), start: cur.start + cut, end: cur.end });
    } else if (
      !isBlank(cur.text) &&
      !startsBlock(cur.text) &&
      !tableStart(texts, i) &&
      !tablePending(texts, i, open) &&
      quoted.length > 0
    ) {
      quoted.push(cur);
    } else {
      break;
    }
    i++;
  }
  return { quoted, next: i };
}

export function pushMathAfterRange(line: SourceLine, after: string, out: TextRange[]): void {
  if (!after.trim()) return;
  out.push({ start: line.start + (line.text.length - after.length), end: line.end });
}

export function pushTableInlineRanges(
  lines: readonly SourceLine[],
  start: number,
  next: number,
  columns: number,
  out: TextRange[],
): void {
  for (let row = start; row < next; row++) {
    if (row === start + 1) continue;
    const line = lines[row] as SourceLine;
    const cells = tableCellRanges(line.text);
    const keep = Math.min(cells.length, columns);
    for (let col = 0; col < keep; col++) {
      const first = cells[col];
      if (!first) continue;
      const last = col === columns - 1 ? (cells[cells.length - 1] ?? first) : first;
      out.push({ start: line.start + first.start, end: line.start + last.end });
    }
  }
}

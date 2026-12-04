/**
 * What an outside agent's change sends about a table (#3958), read as the table it means: a
 * table sent to the table's name or to one of its cells replaces it there, row by row and cell
 * by cell, and rows sent after it are its rows. Only what differs changes: a cell the agent sent
 * as it read it stays as it is, with its Citations and checks. Rows and columns pair by their
 * words alone; what pairs with nothing is taken out or added, never guessed by its place.
 */
import {
  delimiterRow,
  hasTablePipe,
  looksLikeTable,
  type TableAlign,
  tableCellRanges,
  tableStart,
} from "../../shared/markdownTables";

export interface ReadCell {
  /** Its place among its row's children in the Note. */
  index: number;
  /** As the agent read it, its paragraphs' names and statuses left out. */
  shown: string;
  /** Its paragraphs' places in the reading's `paragraphs`. */
  at: readonly number[];
  /** Its paragraphs' names, as `at` lists them. */
  names: readonly string[];
  /** Each of its paragraphs' words as read, as `at` lists them. */
  parts: readonly string[];
}

export interface ReadRow {
  /** Its place among the table's children in the Note. */
  index: number;
  cells: readonly ReadCell[];
  /**
   * The reading doesn't show it: the run took it out, and its cells' words leave out the figures
   * and Citations it holds (`heldTable` in proposals.ts).
   */
  hidden?: boolean;
  /** Of a row the reading doesn't show: its cells hold figures, Citations or footnotes. */
  holds?: boolean;
}

export interface ReadTable {
  /** Its place in the reading's `paragraphs`: its own name. */
  at: number;
  rows: readonly ReadRow[];
  /** A cell spans more than one row or column: its rows and columns stay as they are. */
  merged: boolean;
  /** The statuses read after a cell's names ("(waiting)", whose words they are). */
  labels: readonly string[];
}

/** What a change's text is, read as a table's rows. */
export type TableText =
  /** A table alone: its heading row, then its rows, each a row's cells' text as sent. */
  | { kind: "table"; rows: string[][]; align: TableAlign[] }
  /** Rows of a table alone, with no heading row under which they make one. */
  | { kind: "rows"; rows: string[][] }
  /** A table, or lines that read as its rows, among other text. */
  | { kind: "mixed"; table: boolean }
  | null;

const PIPE_ROW = /^\s*[|｜].*[|｜]\s*$/;

const cellsOf = (line: string) =>
  tableCellRanges(line).map(({ start, end }) => line.slice(start, end));

/** A change's text as a table alone, rows alone, or a table among other text; null with no table rows. */
export function tableTextOf(text: string): TableText {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  let last = lines.length - 1;
  while (last >= 0 && (lines[last] ?? "").trim() === "") last--;
  if (first < 0) return null;
  const kept = lines.slice(first, last + 1);
  const align = tableStart(kept, 0);
  if (align) {
    const rows = [cellsOf(kept[0] ?? "")];
    for (const line of kept.slice(2)) {
      if (line.trim() === "" || !hasTablePipe(line)) return { kind: "mixed", table: true };
      rows.push(cellsOf(line));
    }
    return { kind: "table", rows, align };
  }
  const piped = kept.filter((line) => PIPE_ROW.test(line));
  // Found before rows are looked for: a table needs no outer pipes (#3958).
  const madeAnywhere = kept.some((_, at) => tableStart(kept, at) !== null);
  if (piped.length === 0 && !madeAnywhere) return null;
  if (piped.length < kept.length || madeAnywhere || kept.some((line) => delimiterRow(line))) {
    return { kind: "mixed", table: madeAnywhere };
  }
  return { kind: "rows", rows: kept.map(cellsOf) };
}

const FENCE = /^\s{0,3}(?:`{3,}|~{3,})/;
const INLINE_CODE = /(`+)[^`]*?\1/g;

/** Where each table in text starts and ends, by line, outside code. */
function tablesIn(lines: readonly string[]): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  let code = false;
  for (let at = 0; at < lines.length; at++) {
    if (FENCE.test(lines[at] ?? "")) code = !code;
    if (code || !tableStart(lines, at)) continue;
    let end = at + 2;
    while (
      end < lines.length &&
      (lines[end] ?? "").trim() !== "" &&
      hasTablePipe(lines[end] ?? "")
    ) {
      end++;
    }
    found.push({ start: at, end });
    at = end - 1;
  }
  return found;
}

/** Whether text holds lines that read as a table's rows outside any table they make, and outside code. */
export function unmadeRows(text: string): boolean {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const inTables = new Set(
    tablesIn(lines).flatMap(({ start, end }) =>
      Array.from({ length: end - start }, (_, at) => start + at),
    ),
  );
  let code = false;
  return lines.some((line, at) => {
    if (FENCE.test(line)) code = !code;
    return !code && !inTables.has(at) && looksLikeTable(line.replace(INLINE_CODE, ""));
  });
}

/** Text holding one table, as the words before it, the table and the words after it; null for any other. */
export function tablePartsOf(
  text: string,
): { before: string; table: string; after: string } | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const [table, second] = tablesIn(lines);
  if (!table || second) return null;
  const before = lines.slice(0, table.start).join("\n");
  const after = lines.slice(table.end).join("\n");
  if (unmadeRows(before) || unmadeRows(after)) return null;
  return { before, table: lines.slice(table.start, table.end).join("\n"), after };
}

/** Whether text holds a line, outside code, that reads as a row of a table `width` cells wide. */
export function rowsOfWidth(text: string, width: number): boolean {
  if (width < 2) return false;
  let code = false;
  return text.split(/\r\n?|\n/).some((line) => {
    if (FENCE.test(line)) code = !code;
    return !code && hasTablePipe(line) && cellsOf(line.replace(INLINE_CODE, "")).length === width;
  });
}

/** A table found in a change's text, with the words sent before and after it. */
export interface SentTable {
  before: string;
  rows: string[][];
  align: TableAlign[];
  after: string;
}

/**
 * The one table a change's text sends, in any shape it may come in: with or without outer pipes,
 * with or without its alignment row, alone or with words before or after it (#3958). Without an
 * alignment row, lines are the table only from a row whose words `isHeading` reads as the
 * table's heading row and at least one line after it as wide, up to the first that isn't. Null
 * when the text holds no table, or more than one, or rows outside it.
 */
export function sentTableOf(
  text: string,
  width: number,
  isHeading: (cells: readonly string[]) => boolean,
): SentTable | null {
  const parts = tablePartsOf(text);
  const inner = parts && tableTextOf(parts.table);
  if (parts && inner?.kind === "table") {
    return { before: parts.before, rows: inner.rows, align: inner.align, after: parts.after };
  }
  if (parts || width < 2) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const asRow = (line: string) => {
    const cells = cellsOf(line);
    return hasTablePipe(line) && cells.length === width ? cells : null;
  };
  let code = false;
  const found: { start: number; end: number }[] = [];
  for (let at = 0; at < lines.length; at++) {
    if (FENCE.test(lines[at] ?? "")) code = !code;
    const heading = code ? null : asRow(lines[at] ?? "");
    if (!heading || !isHeading(heading)) continue;
    let end = at + 1;
    while (end < lines.length && asRow(lines[end] ?? "")) end++;
    if (end - at > 1) found.push({ start: at, end });
    at = end - 1;
  }
  const [table, second] = found;
  if (!table || second) return null;
  const before = lines.slice(0, table.start).join("\n");
  const after = lines.slice(table.end).join("\n");
  if (unmadeRows(before) || unmadeRows(after)) return null;
  const rows = lines.slice(table.start, table.end).map((line) => asRow(line) ?? []);
  return { before, rows, align: rows[0]?.map(() => null) ?? [], after };
}

// A name the agent copied with a cell's words ("¶5 1,150"): the User's own ¶ reads as "\¶".
const NAME_IN_CELL = /(^|[^\\])(¶\d{1,5})[✓✗]?(?=\s|$)/g;

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

const HELD = /(?<!\\)\[(?:note|kept|figure):\d{1,4}(?: [^\]\n]{0,60})?\]/g;

/** A cell's words without the handles of the footnotes, Citations and figures it holds. */
const bare = (words: string) => squash(words.replace(HELD, " "));

/**
 * A sent cell's words split at the paragraph names the agent copied with them, each piece's
 * statuses (`ReadTable.labels`) left out: the first piece has no name when words come before one.
 */
export function cellPieces(
  cell: string,
  labels: readonly string[],
): { name: string | null; text: string }[] {
  const pieces: { name: string | null; text: string }[] = [];
  let name: string | null = null;
  let from = 0;
  const unlabelled = (text: string) => {
    let rest = text.trim();
    for (let found = true; found; ) {
      found = false;
      for (const label of labels) {
        if (label === "" || !rest.startsWith(label)) continue;
        rest = rest.slice(label.length).trim();
        found = true;
      }
    }
    return rest;
  };
  for (const match of cell.matchAll(NAME_IN_CELL)) {
    const at = match.index + (match[1]?.length ?? 0);
    pieces.push({ name, text: unlabelled(cell.slice(from, at)) });
    name = match[2] ?? null;
    from = match.index + match[0].length;
  }
  pieces.push({ name, text: unlabelled(cell.slice(from)) });
  return pieces.filter((piece, at) => at > 0 || piece.name !== null || piece.text !== "");
}

/** A cell's words as the agent sent them, any names and statuses it copied with them left out. */
export const cellText = (cell: string, labels: readonly string[]): string =>
  cellPieces(cell, labels)
    .map((piece) => piece.text)
    .filter((text) => text !== "")
    .join(" ");

/** A sent cell's words as they compare with a cell's as read (`ReadCell.shown`). */
export const cellWords = (cell: string, labels: readonly string[]): string =>
  squash(cellText(cell, labels));

/** A cell's paragraphs' words as read, as they compare with what is sent. */
export const readWords = (parts: readonly string[]): string => squash(parts.join(" "));

/** One of two sequences' items paired with the other's: in both, only the old one's, or only the new one's. */
export type Pair =
  | { old: number; next: number }
  | { old: number; next: null }
  | { old: null; next: number };

/** Why a table's changes can't be written as sent, for the words that say what to send. */
export class TableRefused extends Error {
  constructor(
    readonly reason: "twice" | "merged" | "width" | "large" | "heading",
    readonly paragraph: string,
    readonly values: Readonly<Record<string, number>> = {},
  ) {
    super(`${paragraph}: ${reason}`);
    this.name = "TableRefused";
  }
}

// What one pairing may compare, rows by rows: a table sent whole with thousands of rows moved
// around would take minutes and more memory than the app has.
const MOST_COMPARED = 1_000_000;

/** A key no other item's equals: what stands for an empty one, which pairs with nothing. */
export const alone = (side: "old" | "next", item: number) => `\u0001${side}${item}`;

/**
 * The items of two sequences paired, in order: those with equal keys first, as their longest
 * common run, then each stretch between them by the next key. What no key pairs is only the old
 * one's or only the new one's, the old ones before the new ones in each stretch. Throws
 * `TableRefused` "large" when a stretch is too long to compare.
 */
export function pairUp(
  old: readonly number[],
  next: readonly number[],
  keys: readonly ((side: "old" | "next", item: number) => string)[],
): Pair[] {
  const [key, ...rest] = keys;
  if (!key) {
    return [
      ...old.map((item): Pair => ({ old: item, next: null })),
      ...next.map((item): Pair => ({ old: null, next: item })),
    ];
  }
  const a = old.map((item) => key("old", item));
  const b = next.map((item) => key("next", item));
  const pairs: Pair[] = [];
  const both = (i: number, j: number) => {
    const was = old[i];
    const is = next[j];
    if (was !== undefined && is !== undefined) pairs.push({ old: was, next: is });
  };
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) {
    both(head, head);
    head++;
  }
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const lengthA = a.length - head - tail;
  const lengthB = b.length - head - tail;
  if ((lengthA + 1) * (lengthB + 1) > MOST_COMPARED) throw new TableRefused("large", "");
  const width = lengthB + 1;
  // runs[i * width + j]: the longest common run of the middles of a from i and b from j.
  const runs = new Int32Array((lengthA + 1) * width);
  const run = (i: number, j: number) => runs[i * width + j] ?? 0;
  for (let i = lengthA - 1; i >= 0; i--) {
    for (let j = lengthB - 1; j >= 0; j--) {
      runs[i * width + j] =
        a[head + i] === b[head + j]
          ? run(i + 1, j + 1) + 1
          : Math.max(run(i + 1, j), run(i, j + 1));
    }
  }
  let i = 0;
  let j = 0;
  let fromI = 0;
  let fromJ = 0;
  const stretch = (toI: number, toJ: number) => {
    pairs.push(
      ...pairUp(old.slice(head + fromI, head + toI), next.slice(head + fromJ, head + toJ), rest),
    );
  };
  while (i < lengthA && j < lengthB) {
    if (a[head + i] === b[head + j]) {
      stretch(i, j);
      both(head + i, head + j);
      i++;
      j++;
      fromI = i;
      fromJ = j;
    } else if (run(i + 1, j) >= run(i, j + 1)) i++;
    else j++;
  }
  stretch(lengthA, lengthB);
  for (let at = tail; at > 0; at--) both(a.length - at, b.length - at);
  return pairs;
}

/** The rows and columns a table's changes keep as they were read: each sent one's place there, or null. */
export interface KeptParts {
  rows: readonly (number | null)[];
  columns: readonly (number | null)[];
}

/**
 * Pairs `old` with `next` as `pairUp` does, except each of `next` whose place `from` gives pairs
 * with that one, in order, and only the rest between two of them pair by `keys`.
 */
function anchored(
  old: readonly number[],
  next: readonly number[],
  from: readonly (number | null)[] | undefined,
  keys: readonly ((side: "old" | "next", item: number) => string)[],
): Pair[] {
  const anchors = from
    ? next.flatMap((item) => {
        const was = from[item];
        return was === null || was === undefined || !old.includes(was)
          ? []
          : [{ old: was, next: item }];
      })
    : [];
  const inOrder = anchors.every((each, at) => at === 0 || each.old > (anchors[at - 1]?.old ?? -1));
  if (anchors.length === 0 || !inOrder) return pairUp(old, next, keys);
  const pairs: Pair[] = [];
  let fromOld = 0;
  let fromNext = 0;
  for (const anchor of [...anchors, null]) {
    const toOld = anchor ? old.indexOf(anchor.old) : old.length;
    const toNext = anchor ? next.indexOf(anchor.next) : next.length;
    pairs.push(...pairUp(old.slice(fromOld, toOld), next.slice(fromNext, toNext), keys));
    if (!anchor) break;
    pairs.push(anchor);
    fromOld = toOld + 1;
    fromNext = toNext + 1;
  }
  return pairs;
}

/** How a table's rows and columns go from what the agent read to what it sent. */
export interface TablePlan {
  /** Its columns, by their place in the row: kept, taken out or added. */
  columns: Pair[];
  /** Its rows, the heading row first: kept, taken out or added. */
  rows: Pair[];
}

/**
 * How `read` becomes `rows`, the heading row first. Columns pair by all their words, then by
 * their body's, then by their heading's, then by their cells in the rows that pair; rows by the
 * words of the columns kept, then by those words without the handles of what the cells hold, which
 * can move from one of a row's cells to another, then by one of those columns' words at a time.
 * The heading row is always the heading row. Words that pair with none are a row or column taken
 * out and one added. `asRead`: the rows and columns `rows` keeps as they were read, by their place
 * there, which pair with those alone, so of two with the same words the one kept is the one asked
 * for. A row the reading doesn't show (`ReadRow.hidden`) pairs only by all its words, with one no
 * shown row pairs with, and with none when its cells hold what its words leave out
 * (`ReadRow.holds`): no row sent can say what becomes of that.
 */
export function planTable(
  read: ReadTable,
  rows: readonly (readonly string[])[],
  asRead?: KeptParts,
): TablePlan {
  const words = {
    old: read.rows.map((row) => row.cells.map((cell) => cell.shown)),
    next: rows.map((row) => row.map((cell) => cellWords(cell, read.labels))),
  };
  const keyOf = (value: string, side: "old" | "next", item: number) =>
    value.replaceAll("\u0000", "") === "" ? alone(side, item) : value;
  const column = (side: "old" | "next", at: number, from: number) =>
    keyOf(
      words[side]
        .slice(from)
        .map((row) => row[at] ?? "")
        .join("\u0000"),
      side,
      at,
    );
  const widthOf = (side: "old" | "next") => Math.max(0, ...words[side].map((row) => row.length));
  const columnKeys: ((side: "old" | "next", at: number) => string)[] = [
    (side, at) => column(side, at, 0),
    (side, at) => column(side, at, 1),
    (side, at) => keyOf(words[side][0]?.[at] ?? "", side, at),
  ];
  const columnsBy = (keys: typeof columnKeys) =>
    anchored(
      Array.from({ length: widthOf("old") }, (_, at) => at),
      Array.from({ length: widthOf("next") }, (_, at) => at),
      asRead?.columns,
      keys,
    );
  const cellKey = (side: "old" | "next", row: number, at: number) => words[side][row]?.[at] ?? "";
  const rowsBy = (columns: readonly Pair[]) => {
    const kept = columns.flatMap((pair) =>
      pair.old !== null && pair.next !== null ? [{ old: pair.old, next: pair.next }] : [],
    );
    const all = (side: "old" | "next", row: number) =>
      keyOf(kept.map((pair) => cellKey(side, row, pair[side])).join("\u0000"), side, row);
    const wordsOnly = (side: "old" | "next", row: number) =>
      keyOf(kept.map((pair) => bare(cellKey(side, row, pair[side]))).join("\u0000"), side, row);
    const hidden = (side: "old" | "next", row: number) =>
      side === "old" && read.rows[row]?.hidden === true;
    const shown =
      (key: (side: "old" | "next", row: number) => string) => (side: "old" | "next", row: number) =>
        hidden(side, row) ? alone(side, row) : key(side, row);
    return anchored(
      read.rows.slice(1).map((_, at) => at + 1),
      rows.slice(1).map((_, at) => at + 1),
      asRead?.rows,
      [
        shown(all),
        (side, row) =>
          side === "old" && read.rows[row]?.holds === true ? alone(side, row) : all(side, row),
        shown(wordsOnly),
        ...kept.map((pair) =>
          shown((side, row) => keyOf(cellKey(side, row, pair[side]), side, row)),
        ),
      ],
    );
  };
  let columns = columnsBy(columnKeys);
  let body = rowsBy(columns);
  // A column whose heading changes in the call that adds or takes out a row pairs by its cells in
  // the rows that pair, so the heading is a cell changed, not the column taken out (#3958).
  const pairedRows = body.flatMap((pair) =>
    pair.old !== null && pair.next !== null ? [{ old: pair.old, next: pair.next }] : [],
  );
  const unpaired = (side: "old" | "next") => columns.some((pair) => pair[side] === null);
  if (unpaired("old") && unpaired("next") && pairedRows.length > 0) {
    columns = columnsBy([
      ...columnKeys,
      (side, at) =>
        keyOf(pairedRows.map((pair) => cellKey(side, pair[side], at)).join("\u0000"), side, at),
    ]);
    body = rowsBy(columns);
  }
  return { columns, rows: [{ old: 0, next: 0 }, ...body] };
}

/** One change to a table among an agent's changes, by the name it was sent to. */
export type TableAsk =
  | { kind: "table"; name: string; rows: string[][]; align: TableAlign[] }
  | { kind: "whole"; name: string; text: string }
  | { kind: "remove-table"; name: string }
  | { kind: "rows"; name: string; row: number; replace: boolean; rows: string[][] }
  | { kind: "remove"; name: string; paragraph: number }
  /** A change of one cell's own words, in the row at `row`. */
  | { kind: "cell"; name: string; row: number };

/** What a table's changes come to: taken out, replaced by other Blocks, or as a table's rows. */
export type TableOutcome =
  | { kind: "remove-table"; name: string }
  | { kind: "whole"; name: string; text: string }
  | {
      kind: "rows";
      name: string;
      rows: string[][];
      align: TableAlign[] | null;
      /** The rows and columns kept as read, for a table changed by its cells' names. */
      kept?: KeptParts;
    }
  /** Only its cells' own changes: each change goes as it would to any paragraph. */
  | { kind: "cells" };

/**
 * What one table's changes in a call come to (#3958). A table sent replaces it, and any of its
 * cells' removals go with it. Otherwise each row whose every named cell is removed is taken out,
 * and so is each column, or the table when every cell is; rows sent go in after their cell's row
 * or in its place, and a cell removed alone is emptied. Every row sent has as many cells as the
 * table it makes or joins has columns, and a table with merged cells changes only cell by cell.
 */
export function tableOutcome(read: ReadTable, asks: readonly TableAsk[]): TableOutcome {
  const whole = asks.filter(
    (ask) => ask.kind === "table" || ask.kind === "whole" || ask.kind === "remove-table",
  );
  const parts = asks.filter((ask) => ask.kind === "rows" || ask.kind === "cell");
  const [first, second] = whole;
  if (second) throw new TableRefused("twice", second.name);
  const sized = (name: string, rows: readonly (readonly string[])[], columns: number) => {
    const wrong = rows.find((row) => row.length !== columns);
    if (wrong) throw new TableRefused("width", name, { expected: columns, sent: wrong.length });
  };
  if (first) {
    const [other] = parts;
    if (other) throw new TableRefused("twice", other.name);
    if (first.kind !== "table") return first;
    if (read.merged) throw new TableRefused("merged", first.name);
    sized(first.name, first.rows, first.rows[0]?.length ?? 0);
    return { kind: "rows", name: first.name, rows: first.rows, align: first.align };
  }
  const removed = new Set(asks.flatMap((ask) => (ask.kind === "remove" ? [ask.paragraph] : [])));
  const gone = (cell: ReadCell) => cell.at.length > 0 && cell.at.every((at) => removed.has(at));
  const named = (cell: ReadCell) => cell.at.length > 0;
  const rowsSent = asks.filter(
    (ask): ask is Extract<TableAsk, { kind: "rows" }> => ask.kind === "rows",
  );
  const cells = read.rows.flatMap((row) => row.cells);
  if (rowsSent.length === 0 && cells.some(named) && cells.filter(named).every(gone)) {
    const [ask] = asks;
    return { kind: "remove-table", name: ask?.name ?? "" };
  }
  const rowGone = read.rows.map(
    (row) => row.cells.some(named) && row.cells.filter(named).every(gone),
  );
  // The heading row stays a table's first: taken out, the first row left would be written over
  // it, its own cells lost with what they held (#3958).
  if (rowGone[0]) {
    const heading = asks.find(
      (ask) =>
        ask.kind === "remove" &&
        read.rows[0]?.cells.some((cell) => cell.at.includes(ask.paragraph)),
    );
    throw new TableRefused("heading", heading?.name ?? "");
  }
  const width = Math.max(0, ...read.rows.map((row) => row.cells.length));
  const columnGone = Array.from({ length: width }, (_, column) => {
    if (read.merged) return false;
    const inColumn = read.rows.flatMap((row) => row.cells.slice(column, column + 1));
    return inColumn.some(named) && inColumn.filter(named).every(gone);
  });
  const reshaping = asks.find(
    (ask) =>
      ask.kind === "rows" ||
      (ask.kind === "remove" &&
        read.rows.some(
          (row, at) => rowGone[at] && row.cells.some((cell) => cell.at.includes(ask.paragraph)),
        )),
  );
  if (read.merged && reshaping) throw new TableRefused("merged", reshaping.name);
  if (!reshaping && !columnGone.includes(true)) return { kind: "cells" };
  const columns = columnGone.filter((each) => !each).length;
  const replaced = new Map<number, string[][]>();
  const after = new Map<number, string[][]>();
  for (const ask of rowsSent) {
    sized(ask.name, ask.rows, columns);
    if (ask.replace) {
      if (replaced.has(ask.row) || rowGone[ask.row]) throw new TableRefused("twice", ask.name);
      replaced.set(ask.row, ask.rows);
    } else after.set(ask.row, [...(after.get(ask.row) ?? []), ...ask.rows]);
  }
  const inReplaced = asks.find((ask) => ask.kind === "cell" && replaced.has(ask.row));
  if (inReplaced) throw new TableRefused("twice", inReplaced.name);
  // A cell kept with some of its paragraphs taken out is sent with its names, those left empty.
  const kept = (cell: ReadCell) => {
    if (gone(cell)) return "";
    if (!cell.at.some((at) => removed.has(at))) return cell.shown;
    return cell.names
      .map((name, at) =>
        removed.has(cell.at[at] ?? -1) ? name : `${name} ${cell.parts[at] ?? ""}`,
      )
      .join(" ");
  };
  const rows: string[][] = [];
  const keptRows: (number | null)[] = [];
  read.rows.forEach((row, at) => {
    const sent = replaced.get(at);
    const later = after.get(at) ?? [];
    if (sent) {
      rows.push(...sent);
      keptRows.push(...sent.map(() => null));
    } else if (!rowGone[at]) {
      rows.push(row.cells.flatMap((cell, column) => (columnGone[column] ? [] : [kept(cell)])));
      keptRows.push(at);
    }
    rows.push(...later);
    keptRows.push(...later.map(() => null));
  });
  const keptColumns = columnGone.flatMap((each, column) => (each ? [] : [column]));
  const [ask] = rowsSent.length > 0 ? rowsSent : asks;
  return {
    kind: "rows",
    name: ask?.name ?? "",
    rows,
    align: null,
    kept: { rows: keptRows, columns: keptColumns },
  };
}

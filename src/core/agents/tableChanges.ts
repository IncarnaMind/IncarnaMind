/**
 * What an outside agent's change sends about a table (#3958), read as the table it means: a
 * table sent to the table's name or to one of its cells replaces it there, row by row and cell
 * by cell, and rows sent after it are its rows. Only what differs changes: a cell the agent sent
 * as it read it stays as it is, with its Citations and checks.
 */
import {
  delimiterRow,
  looksLikeTable,
  rowCells,
  type TableAlign,
  tableCellRanges,
  tableStart,
} from "../../shared/markdownTables";

export interface ReadCell {
  /** Its place among its row's children in the Note. */
  index: number;
  /** As the agent read it, its paragraphs' names left out (`cellWords`). */
  shown: string;
  /** Its paragraphs' places in the reading's `paragraphs`. */
  at: readonly number[];
}

export interface ReadRow {
  /** Its place among the table's children in the Note. */
  index: number;
  cells: readonly ReadCell[];
}

export interface ReadTable {
  /** Its place in the reading's `paragraphs`: its own name. */
  at: number;
  rows: readonly ReadRow[];
  /** A cell spans more than one row or column: its rows and columns stay as they are. */
  merged: boolean;
}

/** What a change's text is, read as a table's rows. */
export type TableText =
  /** A table alone: its heading row, then its rows, each a row's cells' text. */
  | { kind: "table"; rows: string[][]; align: TableAlign[] }
  /** Rows of a table alone, with no heading row under which they make one. */
  | { kind: "rows"; rows: string[][] }
  /** A table, or lines that read as its rows, among other text. */
  | { kind: "mixed"; table: boolean }
  | null;

const PIPE_ROW = /^\s*\|.*\|\s*$/;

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
    const rows = [rowCells(kept[0] ?? "", align.length).cells];
    for (const line of kept.slice(2)) {
      if (line.trim() === "" || !line.includes("|")) return { kind: "mixed", table: true };
      rows.push(rowCells(line, align.length).cells);
    }
    return { kind: "table", rows, align };
  }
  const piped = kept.filter((line) => PIPE_ROW.test(line));
  if (piped.length === 0) return null;
  const madeAnywhere = kept.some((_, at) => tableStart(kept, at) !== null);
  if (piped.length < kept.length || madeAnywhere || kept.some((line) => delimiterRow(line))) {
    return { kind: "mixed", table: madeAnywhere };
  }
  return {
    kind: "rows",
    rows: kept.map((line) => tableCellRanges(line).map(({ start, end }) => line.slice(start, end))),
  };
}

const FENCE = /^\s{0,3}(?:`{3,}|~{3,})/;

/** Whether text holds lines that read as a table's rows outside any table they make, and outside code. */
export function unmadeRows(text: string): boolean {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let code = false;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    if (FENCE.test(line)) code = !code;
    if (code) continue;
    if (tableStart(lines, at)) {
      at += 2;
      while (at < lines.length && (lines[at] ?? "").trim() !== "" && lines[at]?.includes("|")) at++;
      at--;
      continue;
    }
    if (looksLikeTable(line)) return true;
  }
  return false;
}

// A name the agent copied with a cell's words ("¶5 1,150"): the User's own ¶ reads as "\¶".
const NAME_IN_CELL = /(^|[^\\])¶\d{1,5}[✓✗]?(?=\s|$)/g;

/** A cell's words as two readings of it compare: names left out, spaces as one. */
export const cellWords = (cell: string): string =>
  cell.replace(NAME_IN_CELL, "$1").replace(/\s+/g, " ").trim();

/** One of two sequences' items paired with the other's: in both, only the old one's, or only the new one's. */
export type Pair =
  | { old: number; next: number }
  | { old: number; next: null }
  | { old: null; next: number };

/**
 * The items of two sequences paired, in order: those with equal keys first, as their longest
 * common run, then each stretch between them by the next key, and what is left by place, the old
 * ones before the new ones in each stretch.
 */
export function pairUp(
  old: readonly number[],
  next: readonly number[],
  keys: readonly ((side: "old" | "next", item: number) => string)[],
): Pair[] {
  const [key, ...rest] = keys;
  if (!key) {
    const paired: Pair[] = old.map((item, at) => {
      const other = next[at];
      return other === undefined ? { old: item, next: null } : { old: item, next: other };
    });
    return [...paired, ...next.slice(old.length).map((item) => ({ old: null, next: item }))];
  }
  const a = old.map((item) => key("old", item));
  const b = next.map((item) => key("next", item));
  const width = b.length + 1;
  // runs[i * width + j]: the longest common run of a from i and b from j.
  const runs = new Array<number>((a.length + 1) * width).fill(0);
  const run = (i: number, j: number) => runs[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      runs[i * width + j] =
        a[i] === b[j] ? run(i + 1, j + 1) + 1 : Math.max(run(i + 1, j), run(i, j + 1));
    }
  }
  const pairs: Pair[] = [];
  let i = 0;
  let j = 0;
  let fromI = 0;
  let fromJ = 0;
  const stretch = (toI: number, toJ: number) => {
    pairs.push(...pairUp(old.slice(fromI, toI), next.slice(fromJ, toJ), rest));
  };
  while (i < a.length && j < b.length) {
    const was = old[i];
    const is = next[j];
    if (a[i] === b[j] && was !== undefined && is !== undefined) {
      stretch(i, j);
      pairs.push({ old: was, next: is });
      i++;
      j++;
      fromI = i;
      fromJ = j;
    } else if (run(i + 1, j) >= run(i, j + 1)) i++;
    else j++;
  }
  stretch(a.length, b.length);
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
 * How `read` becomes `rows`, the heading row first: columns paired by their heading, rows by all
 * their words, then by their first kept column's, then by place. The heading row is always the
 * heading row.
 */
export function planTable(read: ReadTable, rows: readonly (readonly string[])[]): TablePlan {
  const oldHeads = read.rows[0]?.cells.map((cell) => cell.shown) ?? [];
  const newHeads = (rows[0] ?? []).map(cellWords);
  const columns = pairUp(
    oldHeads.map((_, at) => at),
    newHeads.map((_, at) => at),
    [(side, at) => (side === "old" ? (oldHeads[at] ?? "") : (newHeads[at] ?? ""))],
  );
  const firstKept = columns.find(
    (pair): pair is { old: number; next: number } => pair.old !== null && pair.next !== null,
  );
  const oldWords = (row: number) => read.rows[row]?.cells.map((cell) => cell.shown) ?? [];
  const newWords = (row: number) => (rows[row] ?? []).map(cellWords);
  const body = pairUp(
    read.rows.slice(1).map((_, at) => at + 1),
    rows.slice(1).map((_, at) => at + 1),
    [
      (side, row) => (side === "old" ? oldWords(row) : newWords(row)).join("\u0000"),
      (side, row) =>
        firstKept
          ? ((side === "old" ? oldWords(row)[firstKept.old] : newWords(row)[firstKept.next]) ?? "")
          : "",
    ],
  );
  return { columns, rows: [{ old: 0, next: 0 }, ...body] };
}

/**
 * Whether the plan's rows and columns can each be decided in place, as the editor draws a change:
 * a row added takes no column out, and a row taken out has no column added to it.
 */
export function inPlace(plan: TablePlan): boolean {
  const columnsAdded = plan.columns.some((pair) => pair.old === null);
  const columnsRemoved = plan.columns.some((pair) => pair.next === null);
  const rowsAdded = plan.rows.some((pair) => pair.old === null);
  const rowsRemoved = plan.rows.some((pair) => pair.next === null);
  return !(rowsAdded && columnsRemoved) && !(rowsRemoved && columnsAdded);
}

/** A cell's words as the agent sent them, any names it copied with them left out. */
export const cellText = (cell: string): string => cell.replace(NAME_IN_CELL, "$1").trim();

/** A row of `columns` cells: a missing one empty, the text of extra ones kept in the last (`rowCells`). */
export function widthOf(cells: readonly string[], columns: number): string[] {
  const extras = cells.slice(columns).filter((cell) => cell.trim() !== "");
  const row = Array.from({ length: columns }, (_, at) => cells[at] ?? "");
  if (extras.length > 0 && columns > 0)
    row[columns - 1] = [row[columns - 1], ...extras].join(" | ");
  return row;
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
  | { kind: "rows"; name: string; rows: string[][]; align: TableAlign[] | null }
  /** Only its cells' own changes: each change goes as it would to any paragraph. */
  | { kind: "cells" };

/** Two of a call's changes change the same table as a whole, or as a whole and in its cells. */
export class TableTwice extends Error {
  constructor(readonly paragraph: string) {
    super(`${paragraph} changes a table another change changes too.`);
    this.name = "TableTwice";
  }
}

/**
 * What one table's changes in a call come to (#3958). A table sent replaces it, and any of its
 * cells' removals go with it. Otherwise each row whose every named cell is removed is taken out,
 * and so is each column, or the table when every cell is; rows sent go in after their cell's row
 * or in its place, and a cell removed alone is emptied.
 */
export function tableOutcome(read: ReadTable, asks: readonly TableAsk[]): TableOutcome {
  const whole = asks.filter(
    (ask) => ask.kind === "table" || ask.kind === "whole" || ask.kind === "remove-table",
  );
  const parts = asks.filter((ask) => ask.kind === "rows" || ask.kind === "cell");
  const [first, second] = whole;
  if (second) throw new TableTwice(second.name);
  if (first) {
    const [other] = parts;
    if (other) throw new TableTwice(other.name);
    if (first.kind === "table") {
      const columns = first.rows[0]?.length ?? 0;
      return {
        kind: "rows",
        name: first.name,
        rows: first.rows.map((row) => widthOf(row, columns)),
        align: first.align,
      };
    }
    return first;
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
  const width = Math.max(0, ...read.rows.map((row) => row.cells.length));
  const columnGone = Array.from({ length: width }, (_, column) => {
    if (read.merged) return false;
    const inColumn = read.rows.flatMap((row) => row.cells.slice(column, column + 1));
    return inColumn.some(named) && inColumn.filter(named).every(gone);
  });
  if (rowsSent.length === 0 && !rowGone.includes(true) && !columnGone.includes(true)) {
    return { kind: "cells" };
  }
  const columns = columnGone.filter((each) => !each).length;
  const replaced = new Map<number, string[][]>();
  const after = new Map<number, string[][]>();
  for (const ask of rowsSent) {
    const rows = ask.rows.map((row) => widthOf(row, columns));
    if (ask.replace) {
      if (replaced.has(ask.row) || rowGone[ask.row]) throw new TableTwice(ask.name);
      replaced.set(ask.row, rows);
    } else after.set(ask.row, [...(after.get(ask.row) ?? []), ...rows]);
  }
  const inReplaced = asks.find((ask) => ask.kind === "cell" && replaced.has(ask.row));
  if (inReplaced) throw new TableTwice(inReplaced.name);
  const rows: string[][] = [];
  read.rows.forEach((row, at) => {
    const sent = replaced.get(at);
    if (sent) rows.push(...sent);
    else if (!rowGone[at]) {
      rows.push(
        row.cells.flatMap((cell, column) =>
          columnGone[column] ? [] : [gone(cell) ? "" : cell.shown],
        ),
      );
    }
    rows.push(...(after.get(at) ?? []));
  });
  const [ask] = rowsSent.length > 0 ? rowsSent : asks;
  return { kind: "rows", name: ask?.name ?? "", rows, align: null };
}

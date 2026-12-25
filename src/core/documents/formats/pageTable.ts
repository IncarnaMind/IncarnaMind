/** A web page's table as its columns stand: a cell over several rows or columns fills them. */
import { headingRowsOf, isFigure } from "../tableCells";

export interface PageCell {
  text: string;
  colspan: number;
  rowspan: number;
}

export interface PageRow {
  /** Each column's text: a merged row's words in every row it covers, "" right of a wide cell. */
  cells: string[];
  /** The columns a cell on their left spans. */
  covered: boolean[];
}

/** The most columns a cell spans, as a browser shows it: a damaged page's count doesn't fill a row. */
const MAX_COLSPAN = 1000;
const MAX_ROWSPAN = 65_534;
/** The most cells a table's spans add; past it the rest are read as spanning nothing. */
const MAX_ADDED = 200_000;

export const spanned = (value: string | undefined | null, most: "columns" | "rows"): number => {
  const span = Number.parseInt(value ?? "", 10);
  if (most === "rows" && span === 0) return MAX_ROWSPAN;
  return Number.isInteger(span)
    ? Math.min(Math.max(span, 1), most === "rows" ? MAX_ROWSPAN : MAX_COLSPAN)
    : 1;
};

/**
 * One row for each given; one with no cell of its own shows nothing and is empty. `groups`: the
 * rows a head, a body or a foot starts at, past which no cell spans.
 */
export function pageRows(
  rows: readonly (readonly PageCell[])[],
  groups: ReadonlySet<number>,
): PageRow[] {
  const read: (PageRow & { continued: boolean[] })[] = [];
  let over: { left: number; covered: boolean }[] = [];
  let added = 0;
  for (const [index, row] of rows.entries()) {
    if (groups.has(index)) over = [];
    const cells: string[] = [];
    const covered: boolean[] = [];
    const continued: boolean[] = [];
    const next: typeof over = [];
    const put = (text: string, wide: boolean, goesOn: boolean) => {
      cells.push(text);
      covered.push(wide);
      continued.push(goesOn);
    };
    const carry = () => {
      for (let above = over[cells.length]; above; above = over[cells.length]) {
        if (above.left > 1 && added <= MAX_ADDED)
          next[cells.length] = { ...above, left: above.left - 1 };
        added++;
        put("", above.covered, true);
      }
    };
    for (const { text, colspan, rowspan } of row) {
      carry();
      const wide = added + colspan > MAX_ADDED ? 1 : colspan;
      const tall = added > MAX_ADDED ? 1 : rowspan;
      for (let at = 0; at < wide; at++) {
        if (tall > 1) next[cells.length] = { left: tall - 1, covered: at > 0 };
        put(at === 0 ? text : "", at > 0, false);
      }
      added += wide - 1;
    }
    carry();
    while (cells.length < over.length) {
      added++;
      put("", false, false);
      carry();
    }
    read.push(
      row.length > 0 ? { cells, covered, continued } : { cells: [], covered: [], continued: [] },
    );
    over = next;
  }
  const headings = headingRowsOf(
    read.map((row) => row.cells),
    { covered: read.map((row) => row.covered) },
  );
  const starts: { text: string; row: number }[] = [];
  for (const [index, { cells, continued }] of read.entries())
    for (const [column, goesOn] of continued.entries()) {
      const start = starts[column];
      if (!goesOn) starts[column] = { text: cells[column] ?? "", row: index };
      // As in a Word file: words, down the body's rows; a figure would count twice.
      else if (start && start.row >= headings && !isFigure(start.text)) cells[column] = start.text;
    }
  return read.map(({ cells, covered }) => ({ cells, covered }));
}

/** A row's cells up to the last that isn't only part of a wide one. */
export const shownCells = ({ cells, covered }: PageRow): string[] =>
  cells.slice(0, covered.lastIndexOf(false) + 1);

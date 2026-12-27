/**
 * Sheets of cells, from an Excel workbook or a CSV file, and the Units they
 * are stored in: each sheet in blocks of rows (ADR-0011).
 *
 * A block's text has one line per row, listing the row's cells from the
 * sheet's first column to its last, blank cells included, separated by tabs,
 * so the cells read in order and a cell's place in the text gives its
 * reference. A block holds up to
 * `BLOCK_ROWS` rows and about `BLOCK_CHARACTERS` characters (about 400
 * tokens), whichever comes first, so a Passage of about 500 tokens takes in
 * a block or two. Every later block of a table starts with the table's heading
 * rows again, and with the merged cells that name its first row, so each
 * Passage knows its columns and rows (#5198). Pure.
 */
import {
  columnName,
  parseCellRef,
  type TextUnit,
  type UnitLabel,
  type WorkbookFacts,
} from "../../../shared/units";
import { withoutFootnoteMark } from "../tableCells";
import { type SheetNames, sheetNames } from "./sheetHeadings";
import type { SheetLayout, WorkbookLayout } from "./sheetLayout";
import type { SheetExtra } from "./xlsxSheetExtras";

/** The most rows a block holds. */
export const BLOCK_ROWS = 100;
/** About how many characters of rows a block holds: about 400 tokens. */
export const BLOCK_CHARACTERS = 1600;
/** The most words, in characters, a block repeats beyond the row that names its columns. */
const REPEATED_CHARACTERS = BLOCK_CHARACTERS / 2;
/**
 * The most rows one pass reads from a Document, over all its sheets: the rest
 * are left out. Hidden sheets are read in a pass of their own, so a workbook
 * read with them can read up to twice this (#740).
 */
export const MAX_ROWS = 20_000;
/** The most cells one pass reads from a Document. */
export const MAX_CELLS = 500_000;

export interface Cell {
  /** From 1. */
  row: number;
  /** From 0. */
  column: number;
  /** As shown: formatted as the file's number format says. */
  value: string;
  /** A number (or date), shown right-aligned. */
  numeric: boolean;
  /**
   * The cell's number as the file stores it, when its shown text isn't that
   * number written plainly ("4.2%" for 0.04213). Not for dates, which stay
   * ISO text.
   */
  raw?: number;
}

export interface Sheet {
  name: string;
  /** Hidden or very hidden in the workbook, read because the User asked (#2338). */
  hidden?: true;
  cells: Cell[];
  /** Merged ranges, e.g. "A1:F1". */
  merges: string[];
  /** The last row and column used: 1-based and 0-based. */
  rowCount: number;
  columnCount: number;
  /** Column widths in CSS pixels, where the file sets them, by column from 0. */
  columnWidths: number[];
  /** How the sheet looks, when the sheet preview asked for it (./sheetLayout). */
  layout?: SheetLayout;
  /** A workbook's formulas by cell, without "=" (#2347); see `UnitLabel.formulas`. */
  formulas?: Map<string, string>;
  /** Values its cells saved that their shown text doesn't give, by cell (#2347); see `UnitLabel.saved`. */
  saved?: Map<string, number | string | boolean>;
  /** The number formats of its formulas' cells that saved no result (#3412); see `UnitLabel.formats`. */
  formats?: Map<string, string>;
  /** Rows the file sets aside, as `UnitLabel.struckRows` and `hiddenRows` (#1979). */
  struckRows?: Set<number>;
  hiddenRows?: Set<number>;
  /** Current rows out of view, as `UnitLabel.filteredRows` and `collapsedRows` (#3963). */
  filteredRows?: Set<number>;
  collapsedRows?: Set<number>;
}

export interface Workbook {
  sheets: Sheet[];
  /** Rows were left out because the file is over `MAX_ROWS` rows or `MAX_CELLS` cells. */
  truncated: boolean;
  /** Hidden and very hidden sheets left out, by name, in the file's order (#740). */
  hiddenSheets: string[];
  /** Sheets with rows left out at the reading limit: the first row not read, from 1 (#740). */
  rowsCut: { sheet: string; from: number }[];
  /** Sheets after the limit was reached, from which nothing was read (#740). */
  sheetsNotRead: string[];
  /** Sheets whose part is missing or broken: the rows before the damage are read (#3963). */
  damagedSheets?: string[];
  /** Chart-only sheets from which no text could be taken. */
  chartSheetsNotRead?: string[];
  /** Formula cells saved with no result that couldn't be worked out. */
  notWorkedFormulas?: number;
  /** Per-sheet cell notes, text boxes, and chartsheet text read in the same pass. */
  extras?: SheetExtra[];
  /** The workbook's styles, when the sheet preview asked for them. */
  layout?: WorkbookLayout;
  /** What its formulas need beyond its cells (#2347). */
  facts?: WorkbookFacts;
  /** Relationships parts that couldn't be read; the rest was read without what they name. */
  unreadable: string[];
  /** Its shared strings were cut short: a sheet is read up to a cell whose words were lost (#3963). */
  stringsCut?: true;
}

/** A figure's text: digits, with the separators, currency and percent a sheet shows. */
const NUMERIC = /^[-+(]?[£$€¥]?\d[\d,.]*(?: \d{3})*%?\)?$/;

/** Whether a cell's text is a figure, such as "4.2%" or "1 234 567", rather than words. */
export function looksLikeFigure(value: string): boolean {
  return NUMERIC.test(withoutFootnoteMark(value).text);
}

/**
 * A title cell's amount: a number with a thousands separator, a currency, or a
 * percent, wherever it sits in the cell. A bare year or a small count ("2026")
 * is a label, so it can still name a table (#2373).
 */
const AMOUNT_IN_TEXT = /[£$€¥]\s*\d|(?<![\d.,])\d{1,3}(?:[ ,]\d{3})+(?!\d)|\d+\s*%/;

/** A decimal, or five digits or more: a figure only when its cell has no words. */
const BARE_NUMBER = /\d+\.\d+|\d{5,}/;
const LETTER_IN_TEXT = /\p{L}/u;

/**
 * Whether a title cell holds a figure, which stops it naming a table (#2373).
 * A number beside words is part of a label instead: a date-like decimal
 * ("2026.10 门店销售") or an ID ("Section 12345") still names the table (#2658).
 */
export function holdsFigure(text: string): boolean {
  return AMOUNT_IN_TEXT.test(text) || (!LETTER_IN_TEXT.test(text) && BARE_NUMBER.test(text));
}

/**
 * The most columns a row is padded out to. A sheet that uses more keeps each
 * line to its own cells: a single cell far to the right would otherwise make
 * every line as wide as the sheet.
 */
const MAX_PADDED_COLUMNS = 1000;

/** A row's line: its cells from `firstColumn` to the sheet's last, tab-separated, blank cells empty. */
function rowLine(cells: readonly Cell[], firstColumn: number, width: number): string {
  const values: string[] = [];
  for (const cell of cells)
    values[cell.column - firstColumn] = cell.value.replace(/[\t\n\r]+/g, " ");
  return Array.from(
    { length: Math.max(width, values.length) },
    (_, index) => values[index] ?? "",
  ).join("\t");
}

interface RepeatedLine {
  row: number;
  line: string;
}

/**
 * What a block that starts at row `first` repeats of the rows above it: its table's heading rows,
 * and the merged cells that name the row, each on the line of the row it stands in.
 */
function repeatedAbove(
  names: SheetNames,
  headings: readonly number[],
  first: number,
  lineOf: (cells: readonly Cell[]) => string,
): RepeatedLine[] {
  let room = REPEATED_CHARACTERS;
  const fits = ({ line }: RepeatedLine) => {
    room -= line.replace(/\t/g, "").length;
    return room >= 0;
  };
  const above = headings
    .filter((row) => row < first)
    .map((row) => ({ row, line: lineOf(names.headingCells.get(row) ?? []) }));
  const columns = above.slice(-1);
  columns.forEach(fits);
  const groups = above.slice(0, -1).filter(fits);

  const byRow = new Map<number, Cell[]>();
  for (const { top, bottom, cell } of names.rowLabels) {
    if (top < first && bottom >= first) byRow.set(top, [...(byRow.get(top) ?? []), cell]);
  }
  const labels = [...byRow]
    .sort(([a], [b]) => a - b)
    .map(([row, cells]) => ({ row, line: lineOf(cells) }))
    .filter(fits);
  return [...groups, ...columns, ...labels];
}

/**
 * Puts a sheet's formulas, saved values (#2347) and formats (#3412) in the labels of the Units
 * that hold their rows; a cell whose row has nothing to show goes in the
 * nearest Unit above it, or the sheet's first.
 */
function placeCellFacts(
  sheet: Sheet,
  labels: readonly { rows: number[]; label: UnitLabel }[],
): void {
  if (labels.length === 0) return;
  const byRow = new Map<number, UnitLabel>();
  for (const { rows, label } of labels) for (const row of rows) byRow.set(row, label);
  const labelOf = (ref: string): UnitLabel | undefined => {
    const row = parseCellRef(ref)?.row ?? 0;
    const own = byRow.get(row);
    if (own) return own;
    return (labels.findLast((each) => (each.rows[0] ?? 0) <= row) ?? labels[0])?.label;
  };
  for (const [ref, formula] of sheet.formulas ?? []) {
    const label = labelOf(ref);
    if (label) label.formulas = { ...label.formulas, [ref]: formula };
  }
  for (const [ref, value] of sheet.saved ?? []) {
    const label = labelOf(ref);
    if (label) label.saved = { ...label.saved, [ref]: value };
  }
  for (const [ref, format] of sheet.formats ?? []) {
    const label = labelOf(ref);
    if (label) label.formats = { ...label.formats, [ref]: format };
  }
}

/**
 * Units for sheets: blocks of rows, numbered on from `firstUnit`. `named`:
 * the sheets have names to show (a workbook's), unlike a CSV's one sheet.
 * A workbook's `facts` go in its first Unit's label.
 */
export function gridUnits(
  sheets: readonly Sheet[],
  named: boolean,
  firstUnit = 1,
  facts?: WorkbookFacts,
): TextUnit[] {
  const units: TextUnit[] = [];
  for (const sheet of sheets) {
    const labels: { rows: number[]; label: UnitLabel }[] = [];
    const rows = new Map<number, Cell[]>();
    let firstColumn = Number.POSITIVE_INFINITY;
    for (const cell of sheet.cells) {
      const list = rows.get(cell.row) ?? [];
      list.push(cell);
      rows.set(cell.row, list);
      firstColumn = Math.min(firstColumn, cell.column);
    }
    if (rows.size === 0) continue;
    for (const list of rows.values()) list.sort((a, b) => a.column - b.column);
    const numbers = [...rows.keys()].sort((a, b) => a - b);
    const width = Math.min(sheet.columnCount - firstColumn, MAX_PADDED_COLUMNS);
    const lineOf = (cells: readonly Cell[]) => rowLine(cells, firstColumn, width);
    const names = sheetNames(rows, sheet.merges, !named);
    const starts = new Set(names.tables.map((table) => table.from));

    let at = 0;
    while (at < numbers.length) {
      const block: number[] = [];
      const lines: string[] = [];
      let characters = 0;
      while (at < numbers.length && block.length < BLOCK_ROWS) {
        const number = numbers[at] as number;
        const line = lineOf(rows.get(number) ?? []);
        if (block.length > 0 && (starts.has(number) || characters + line.length > BLOCK_CHARACTERS))
          break;
        block.push(number);
        lines.push(line);
        characters += line.length + 1;
        at++;
      }
      const first = block[0] as number;
      // Sparse: only cells whose shown text isn't their number, by reference ("C12").
      const values: Record<string, number> = {};
      for (const number of block) {
        for (const cell of rows.get(number) ?? []) {
          if (cell.raw !== undefined) values[`${columnName(cell.column)}${number}`] = cell.raw;
        }
      }
      const headings = names.tables.findLast((table) => table.from <= first)?.headings ?? [];
      const repeated = repeatedAbove(names, headings, first, lineOf);
      const struckRows = block.filter((row) => sheet.struckRows?.has(row));
      const hiddenRows = block.filter((row) => sheet.hiddenRows?.has(row));
      const filteredRows = block.filter((row) => sheet.filteredRows?.has(row));
      const collapsedRows = block.filter((row) => sheet.collapsedRows?.has(row));
      const label: UnitLabel = {
        ...(named ? { sheet: sheet.name } : {}),
        from: first,
        to: block.at(-1) as number,
        rows: [...repeated.map((each) => each.row), ...block],
        column: firstColumn,
        ...(headings.length > 0 ? { headings } : {}),
        ...(repeated.some((each) => headings.includes(each.row)) ? { header: true } : {}),
        ...(Object.keys(values).length > 0 ? { values } : {}),
        ...(struckRows.length > 0 ? { struckRows } : {}),
        ...(hiddenRows.length > 0 ? { hiddenRows } : {}),
        ...(filteredRows.length > 0 ? { filteredRows } : {}),
        ...(collapsedRows.length > 0 ? { collapsedRows } : {}),
      };
      labels.push({ rows: block, label });
      units.push({
        page: firstUnit + units.length,
        kind: "rows",
        label,
        text: [...repeated.map((each) => each.line), ...lines].join("\n"),
        anchors: null,
      });
    }
    placeCellFacts(sheet, labels);
  }
  const head = units[0];
  if (facts && head?.label) head.label.workbook = facts;
  return units;
}

/**
 * A verified PDF's tables in its Mind (#1368), from its text layer and its scanned pages alike
 * (../../documents/tables): each a table of cells as the author laid it out, a table that goes on
 * over the page carrying its headings on, and each row one claim, said with its columns' headings.
 */
import * as Y from "yjs";
import { isLabelAlone } from "../../../shared/rowResults";
import type { Verification } from "../../../shared/verification";
import {
  formatWorkbookColumnHeading,
  isOnlyWorkedOutRow,
  isWorkbookClaimCell,
  isWorkbookSectionRow,
  type WorkbookRowCell,
  workbookCellClaim,
  workbookRowLabel,
} from "../../../shared/workbookTable";
import type { TableGrid } from "../../documents/tables";
import { isLeftOut } from "../../leftOut";
import type { NodeJSON } from "../blocks";
import { rowCellsOf, type SelectedSentence, wordsOf, workbookCellsOfCheck } from "./sentences";
import { inTextBox } from "./textBox";
import { firstCellText, MAY_HEAD_ATTRIBUTE, mayHead, tableGridHeadings } from "./verifyTableGrid";
import { cellAround, cellBlockIdOf, givenCellsOf } from "./workbookCellTree";

const cell = (type: string, text: string, right: boolean | undefined): NodeJSON => ({
  type,
  attrs: { colspan: 1, rowspan: 1, ...(right && { align: "right" }) },
  content: [{ type: "paragraph", ...(text !== "" && { content: [{ type: "text", text }] }) }],
});

/**
 * A table of cells as the Mind keeps it, its figures to the right. Its headings are a row of header
 * cells, never asked about, only where they leave the first cell blank or are `carried` from the page
 * before: any other may be a row that says something, as "Client | Fernway Ltd" over "Fee | £4,000"
 * is (#3318).
 */
export function tableNode({ headings, rows, numeric }: TableGrid, carried = false): NodeJSON {
  const headed = headings.some((heading) => heading !== "");
  const maybe = headings[0] !== "";
  const type = maybe && !carried ? "tableCell" : "tableHeader";
  return {
    type: "table",
    content: [
      ...(headed
        ? [
            {
              type: "tableRow",
              ...(maybe && { attrs: { [MAY_HEAD_ATTRIBUTE]: true } }),
              content: headings.map((text, column) => cell(type, text, numeric[column])),
            },
          ]
        : []),
      ...rows.map((row) => ({
        type: "tableRow",
        content: row.cells.map((text, column) => cell("tableCell", text, numeric[column])),
      })),
    ],
  };
}

/** A workbook's cells in its Note's table, by their paragraphs' ids (#3278). */
export interface WorkbookCells {
  /** The cells whose numbers are the workbook's own working. */
  formulas: ReadonlySet<string>;
  /**
   * The cells holding a typed-in number (#3412). Null in a Note checked before, whose rows were
   * judged on their words with their formulas' results left out.
   */
  typed: ReadonlySet<string> | null;
  /** Each imported table cell's workbook address (`"Actual!B2"`), by paragraph Block id (#3920). */
  cells?: Readonly<Record<string, string>>;
}

/** A row's cells as its claim reads them: each as the Note shows it, but in a Note checked before #3412, a formula's result left out. */
const cellsOf = (row: Y.XmlElement, workbook?: WorkbookCells, read = rowCellsOf) =>
  read(row, workbook).map((each) => each.text);

interface CachedRow {
  cells: unknown[];
  rowCells: readonly WorkbookRowCell[];
  fullRow: string;
}

interface CachedTable {
  rows: Y.XmlElement[];
  headings: string[];
  cellColumns: Map<Y.XmlElement, readonly number[]>;
  overHeadings: ReadonlySet<Y.XmlElement>;
  caption: string;
  sections: Map<Y.XmlElement, string | undefined>;
  rowData: Map<Y.XmlElement, CachedRow>;
}

/**
 * Pass-scoped cache for table structure and row readings so multi-cell passes stay O(N) instead
 * of re-scanning every table and row above per cell (#3920). Never reuse across a change other
 * than a check's marks, which no table reading reads (#3948).
 */
export interface TableCache {
  tables: Map<Y.XmlElement, CachedTable>;
  /** Read as a model is given them, with nothing the User left out (ADR-0022). */
  readonly isGiven: boolean;
}

export function createTableCache(isGiven = false): TableCache {
  return { tables: new Map(), isGiven };
}

const readerOf = ({ isGiven }: TableCache) => (isGiven ? givenCellsOf : rowCellsOf);

interface FoundTable {
  cell: Y.XmlElement;
  row: Y.XmlElement;
  table: Y.XmlElement;
  cells: unknown[];
  column: number;
  cellColumns: readonly number[];
  rows: Y.XmlElement[];
  headings: string[];
  cached?: CachedTable;
}

function cachedTableOf(
  table: Y.XmlElement,
  workbook: WorkbookCells | undefined,
  cache: TableCache,
): CachedTable {
  const existing = cache.tables.get(table);
  if (existing) return existing;
  const rows = table.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
  const read = readerOf(cache);
  const { headings, cellColumns, overHeadings } = tableGridHeadings(rows, workbook, read);
  const caption = captionOf(table, cache.isGiven);
  const sections = new Map<Y.XmlElement, string | undefined>();
  let currentSection: string | undefined;
  for (const each of rows) {
    sections.set(each, currentSection);
    if (/[:：]$/.test(firstCellText(each))) {
      if (isWorkbookSectionRow(cellsOf(each, workbook)))
        currentSection = cellsOf(each, workbook, read)[0];
    }
  }
  const built: CachedTable = {
    rows,
    headings,
    cellColumns,
    overHeadings,
    caption,
    sections,
    rowData: new Map(),
  };
  cache.tables.set(table, built);
  return built;
}

function cachedRowOf(
  table: CachedTable,
  row: Y.XmlElement,
  workbook?: WorkbookCells,
  read = rowCellsOf,
): CachedRow {
  const existing = table.rowData.get(row);
  if (existing) return existing;
  const cells = row.toArray();
  const rowCells = read(row, workbook);
  const cols = table.cellColumns.get(row) ?? [];
  const headings = table.overHeadings.has(row) ? [] : table.headings;
  const fullLabel = rowCells[0]?.text ?? "";
  const fullValues = rowCells.flatMap((each, col) => {
    if (each.text === "" || (fullLabel && col === 0)) return [];
    const heading = headings[cols[col] ?? col] ?? "";
    return [heading ? `${heading}: ${each.text}` : each.text];
  });
  const fullRow =
    fullValues.length > 0
      ? `${fullLabel ? `${fullLabel} — ` : ""}${fullValues.join("; ")}`
      : headings[cols[0] ?? 0]
        ? `${headings[cols[0] ?? 0]}: ${fullLabel}`
        : fullLabel;
  const built: CachedRow = { cells, rowCells, fullRow };
  table.rowData.set(row, built);
  return built;
}

function tableOf(
  element: Y.XmlElement,
  workbook?: WorkbookCells,
  cache?: TableCache,
): FoundTable | null {
  const cell = workbook?.cells ? cellAround(element) : element.parent;
  const row = cell instanceof Y.XmlElement ? cell.parent : null;
  const table = row instanceof Y.XmlElement ? row.parent : null;
  if (!(cell instanceof Y.XmlElement && row instanceof Y.XmlElement)) return null;
  if (!(table instanceof Y.XmlElement && table.nodeName === "table")) return null;
  if (cache) {
    const cached = cachedTableOf(table, workbook, cache);
    const rowData = cachedRowOf(cached, row, workbook, readerOf(cache));
    const column = rowData.cells.indexOf(cell);
    if (column < 0) return null;
    return {
      cell,
      row,
      table,
      cells: rowData.cells,
      column,
      cellColumns: cached.cellColumns.get(row) ?? [],
      rows: cached.rows,
      headings: cached.overHeadings.has(row) ? [] : cached.headings,
      cached,
    };
  }
  const cells = row.toArray();
  const column = cells.indexOf(cell);
  if (column < 0) return null;
  const rows = table.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
  const { headings, cellColumns, overHeadings } = tableGridHeadings(rows, workbook);
  return {
    cell,
    row,
    table,
    cells,
    column,
    cellColumns: cellColumns.get(row) ?? [],
    rows,
    headings: overHeadings.has(row) ? [] : headings,
  };
}

function sectionAbove(
  rows: readonly Y.XmlElement[],
  row: Y.XmlElement,
  workbook?: WorkbookCells,
): string | undefined {
  for (let i = rows.indexOf(row) - 1; i >= 0; i--) {
    const each = rows[i];
    if (!each || !/[:：]$/.test(firstCellText(each))) continue;
    const texts = cellsOf(each, workbook);
    if (isWorkbookSectionRow(texts)) return texts[0];
  }
  return undefined;
}

const captionOf = (table: Y.XmlElement, isGiven = false): string => {
  const before = table.prevSibling;
  if (!(before instanceof Y.XmlElement) || before.nodeName === "table") return "";
  return isGiven && isLeftOut(before) ? "" : wordsOf(before).trim();
};

/** The table a file's row is in, and what of its place the row's result stands on (`rowClaim`). */
export function tableRowFrame(element: Y.XmlElement, tableCache?: TableCache) {
  const found = tableOf(element, undefined, tableCache);
  if (!found || found.cell.nodeName === "tableHeader" || inTextBox(element)) return null;
  const { cached, rows, row, table } = found;
  const before = table.prevSibling;
  return {
    table,
    rowIndex: rows.indexOf(row),
    captionBlock: before instanceof Y.XmlElement ? before : null,
    caption: cached ? cached.caption : captionOf(table),
    section: (cached ? cached.sections.get(row) : sectionAbove(rows, row)) ?? "",
  };
}

type TableSentence = Pick<SelectedSentence, "element" | "text">;

/** A table row judged whole: its cells' words, and those of any such cells as its claim says them. */
export interface JudgedRow {
  cells: string[];
  said(cells: readonly string[]): string;
}

function rowRead(
  sentence: TableSentence,
  workbook?: WorkbookCells,
  tableCache?: TableCache,
): (JudgedRow & { found: FoundTable; asked: string }) | "not-a-claim" | null {
  const found = tableOf(sentence.element, workbook, tableCache);
  if (!found || inTextBox(sentence.element)) return null;
  const { cell, row, column, cellColumns, rows, headings, cached } = found;
  const rowCells = cached ? cachedRowOf(cached, row, workbook).rowCells : rowCellsOf(row, workbook);
  if (workbook?.typed && isOnlyWorkedOutRow(rowCells)) return "not-a-claim";
  const cells = rowCells.map((each) => each.text);
  const written = tableCache?.isGiven ? cellsOf(row, workbook) : cells;
  const anchor = written.findIndex((text) => text !== "");
  if (cell.nodeName === "tableHeader" || column !== anchor) {
    return "not-a-claim";
  }
  if (isWorkbookSectionRow(written) || isLabelAlone(written)) return "not-a-claim";
  const saidUnder = (under: readonly string[]) => (texts: readonly string[]) => {
    const label = anchor === 0 ? (texts[0] ?? "") : "";
    const values = texts.flatMap((text, col) => {
      if (text === "" || (label && col === 0)) return [];
      const heading = under[cellColumns[col] ?? col] ?? "";
      return [heading ? `${heading}: ${text}` : text];
    });
    return values.length > 0 ? `${label ? `${label} — ` : ""}${values.join("; ")}` : label;
  };
  const said = saidUnder(headings);
  return { cells, said, found, asked: (mayHead(rows) ? saidUnder([]) : said)(cells) };
}

function rowClaim(
  sentence: TableSentence,
  workbook?: WorkbookCells,
  tableCache?: TableCache,
): TableClaim | "not-a-claim" | null {
  const read = rowRead(sentence, workbook, tableCache);
  if (read === null || read === "not-a-claim") return read;
  const { cached, rows, row, table } = read.found;
  const section = cached ? cached.sections.get(row) : sectionAbove(rows, row, workbook);
  const caption = cached ? cached.caption : captionOf(table);
  const claim = read.said(read.cells);
  const context = [caption, section].filter((each) => each).join("\n");
  return {
    claim,
    context: context || claim,
    ...(read.asked !== claim && { asked: read.asked }),
  };
}

/**
 * The workbook cell address, row label (first non-empty text cell to the left) and column heading
 * of a workbook table cell, read directly from its table regardless of whether the cell holds a
 * numeric figure (#3920).
 */
export function workbookCellHeadings(
  element: Y.XmlElement,
  workbook?: WorkbookCells,
  tableCache?: TableCache,
): { cell?: string; row?: string; column?: string } {
  const found = tableOf(element, workbook, tableCache);
  if (!found || found.cell.nodeName === "tableHeader") return {};
  const rowCells = found.cached
    ? cachedRowOf(found.cached, found.row, workbook).rowCells
    : rowCellsOf(found.row, workbook);
  const row = workbookRowLabel(rowCells, found.column);
  const column = formatWorkbookColumnHeading(found.headings[found.column] ?? "");
  const cell = workbook?.cells?.[cellBlockIdOf(element, workbook.cells)];
  return { ...(cell && { cell }), ...(row && { row }), ...(column && { column }) };
}

/** A table cell or row's claim, its prompt context, and optional per-cell standing frame and address. */
export interface TableClaim {
  claim: string;
  /**
   * The row's own cells, as the User's AI is asked about a row under one that may not name the
   * columns (#3318); its result is still known by the `claim`.
   */
  asked?: string | undefined;
  context: string;
  /** Table framing without sibling cell values (`[caption, section]`), for per-cell standing (#3920). */
  frame?: string;
  /** Workbook cell address (`"Actual!B2"`), when recorded in `WorkbookCheck.cells` (#3920). */
  cell?: string;
}

/** The row a line of a file stands for, judged whole; null for any other line, and a workbook's cell. */
export function judgedRow(
  sentence: TableSentence,
  workbook?: WorkbookCells,
  tableCache?: TableCache,
): JudgedRow | null {
  if (workbook?.cells !== undefined && workbook.typed !== null) return null;
  const read = rowRead(sentence, workbook, tableCache);
  return read === "not-a-claim" ? null : read;
}

/**
 * A table's claim and context: for PDFs, decks and pre-#3920 workbooks (`cells === undefined`),
 * one row-anchored claim on the row's first non-empty cell; for per-cell workbooks (#3920),
 * one claim per eligible cell (excluding headers, section rows and formula cells on formula-only
 * rows) with the whole row in its context. "not-a-claim" for ineligible cells; null outside a table
 * and in a box (`inTextBox`).
 */
export function tableClaim(
  sentence: TableSentence,
  workbook?: WorkbookCells,
  tableCache?: TableCache,
): TableClaim | "not-a-claim" | null {
  if (!workbook || workbook.typed === null || workbook.cells === undefined) {
    return rowClaim(sentence, workbook, tableCache);
  }
  const found = tableOf(sentence.element, workbook, tableCache);
  if (!found) return null;
  const { cell, row, table, column, rows, headings, cached } = found;
  if (cell.nodeName === "tableHeader") return "not-a-claim";
  const cachedRow = cached ? cachedRowOf(cached, row, workbook) : null;
  const rowCells = cachedRow ? cachedRow.rowCells : rowCellsOf(row, workbook);
  const text = sentence.text.trim();
  const colHeading = headings[column] ?? "";
  if (!isWorkbookClaimCell(rowCells, column, text, colHeading)) return "not-a-claim";
  const rowLabel = workbookRowLabel(rowCells, column);
  const claim = workbookCellClaim(text, rowLabel, colHeading);
  const cellRef = workbook.cells[cellBlockIdOf(sentence.element, workbook.cells)];
  let fullRow: string;
  if (cachedRow) {
    fullRow = cachedRow.fullRow;
  } else {
    const texts = rowCells.map((each) => each.text);
    const fullLabel = texts[0] ?? "";
    const fullValues = texts.flatMap((each, col) => {
      if (each === "" || (fullLabel && col === 0)) return [];
      const heading = headings[col] ?? "";
      return [heading ? `${heading}: ${each}` : each];
    });
    fullRow =
      fullValues.length > 0
        ? `${fullLabel ? `${fullLabel} — ` : ""}${fullValues.join("; ")}`
        : headings[0]
          ? `${headings[0]}: ${fullLabel}`
          : fullLabel;
  }
  const section = cached ? cached.sections.get(row) : sectionAbove(rows, row);
  const caption = cached ? cached.caption : captionOf(table);
  const frame = [caption, section].filter((each) => each).join("\n");
  const context = [cellRef, frame, fullRow].filter((each) => each).join("\n");
  return { claim, context: context || claim, frame, ...(cellRef && { cell: cellRef }) };
}

/** The claim of the table row a line stands for, checked whole with its result on one cell; null for any other line. */
export function wholeRowOf(
  sentence: TableSentence,
  verification: Verification | null,
  tableCache: TableCache,
): string | null {
  const workbook = verification?.workbook && workbookCellsOfCheck(verification.workbook);
  const row = tableClaim(sentence, workbook, tableCache);
  return row === null || row === "not-a-claim" ? null : row.claim;
}

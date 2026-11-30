/**
 * A workbook someone else built, as a Note to check (#3278): one sheet, or a range of it, laid out
 * as a table the way a PDF's table is (./verifyTables), each row with a typed-in number a claim to
 * trace to the User's Documents, each formula worked out again by the workbook engine. Which cell
 * holds a typed-in number and which a formula is read from the file's structure here, never from a
 * word; what a number means is the checking model's reading, row by row.
 */
import * as Y from "yjs";
import { columnName, parseCellRef, type UnitText } from "../../../shared/units";
import {
  isOnlyWorkedOutRow,
  isWorkbookClaimCell,
  isWorkbookFramingRow,
  isWorkbookSectionRow,
  isWorkbookTextFigure,
  WORKBOOK_FRAMING_HEADING,
  WORKBOOK_WORDS,
  type WorkbookRowCell,
  workbookCellSpans,
} from "../../../shared/workbookTable";
import { BLOCK_ID_ATTRIBUTE, type WorkbookSheetChoice } from "../../api";
import { formatNumber } from "../../documents/formats/numbers";
import {
  cellIndex,
  type WorkbookCell,
  type WorkbookModel,
  type WorkbookSheet,
  workbookModel,
} from "../../workbooks/model";
import type { CellRange } from "../../workbooks/parse";
import { cellsIn, placeKey, recalculate, WorkbookEngine } from "../../workbooks/recalculate";
import { type Scalar, toText } from "../../workbooks/values";
import type { NodeJSON } from "../blocks";

/** The most typed-in numbers (plus text rows) one workbook check takes: a bigger range is chosen smaller. */
export const MOST_TYPED_NUMBERS = 1_000;

/** The most checkable cell items one workbook check takes across all chosen sheets (#3920). */
export const MOST_WORKBOOK_ITEMS = 4_000;

const NUMBER_SHOWN = /^[\s(-]*[£$€¥]?\s*-?[\d,]*\.?\d+\s*[%)]?\s*[kKmMbB]?$/;

/** A cell holding a number someone typed, not one a formula worked out. */
export const isTyped = (cell: WorkbookCell): boolean =>
  cell.formula === null && typeof cell.saved === "number" && NUMBER_SHOWN.test(cell.shown);

const isHeaderRow = (cells: readonly WorkbookCell[]): boolean =>
  cells.length > 0 &&
  cells.every(
    (cell) => cell.formula === null && !isTyped(cell) && !isWorkbookTextFigure(cell.shown),
  );

const MAX_PREAMBLE_ROWS = 10;

const PREAMBLE_MULTIPLIER =
  /(?:×|x\s*1[,0]+|\b(?:unit|units|scale|round|rounded|figures|amounts|basis|currency)\b|单位|币种|金额)/iu;

function isPreambleRow(cells: readonly WorkbookCell[]): boolean {
  if (cells.length <= 1) return true;
  const hasNumeric = cells.some(
    (cell) => cell.formula !== null || isTyped(cell) || isWorkbookTextFigure(cell.shown),
  );
  if (!hasNumeric) return true;
  const firstText = cells[0]?.shown.trim() ?? "";
  return PREAMBLE_MULTIPLIER.test(firstText);
}

function findHeaderRowIndex(
  rowNumbers: readonly number[],
  cellsOfRow: (row: number) => Iterable<WorkbookCell> | undefined,
): number {
  const first = rowNumbers[0];
  if (first === undefined) return -1;
  const firstCells = [...(cellsOfRow(first) ?? [])];
  if (isHeaderRow(firstCells)) return 0;
  const limit = Math.min(rowNumbers.length - 1, MAX_PREAMBLE_ROWS);
  for (let idx = 1; idx < limit; idx++) {
    const prevRow = rowNumbers[idx - 1];
    if (prevRow === undefined || !isPreambleRow([...(cellsOfRow(prevRow) ?? [])])) return -1;
    const rowNum = rowNumbers[idx];
    if (rowNum === undefined) continue;
    const cells = [...(cellsOfRow(rowNum) ?? [])];
    if (cells.length < 2 || !isHeaderRow(cells)) continue;
    const headerCols = new Set(cells.map((cell) => cell.column));
    const hasDataBelow = rowNumbers.slice(idx + 1).some((below) => {
      const belowCells = cellsOfRow(below);
      if (!belowCells) return false;
      for (const cell of belowCells) {
        if (
          headerCols.has(cell.column) &&
          (cell.formula !== null || isTyped(cell) || isWorkbookTextFigure(cell.shown))
        ) {
          return true;
        }
      }
      return false;
    });
    if (hasDataBelow) return idx;
  }
  return -1;
}

/** What a sheet or range holds, counted from occupied cells alone without building table nodes. */
export interface SheetCounts {
  typed: number;
  formulas: number;
  textRows: number;
  /** Exact count of per-cell items `tableClaim` will emit on this sheet or range (#3920). */
  items: number;
}

/** Counts a sheet's (or range's) checkable content in linear time over occupied cells (#3575). */
export function sheetCounts(sheet: WorkbookSheet, range: CellRange | null): SheetCounts {
  const within = checkedRange(sheet, range);
  let firstRow = Number.POSITIVE_INFINITY;
  let firstColumn = Number.POSITIVE_INFINITY;
  const rows = new Map<number, WorkbookCell[]>();
  for (const cell of cellsIn(sheet, within)) {
    if (cell.row < firstRow) firstRow = cell.row;
    if (cell.column < firstColumn) firstColumn = cell.column;
    const list = rows.get(cell.row);
    if (list) list.push(cell);
    else rows.set(cell.row, [cell]);
  }
  const rowNumbers = [...rows.keys()].sort((a, b) => a - b);
  const headerIdx = findHeaderRowIndex(rowNumbers, (r) => rows.get(r));
  const headed = headerIdx >= 0;
  const headerRow = headed ? rowNumbers[headerIdx] : undefined;
  const headerByCol = new Map<number, string>();
  if (headerRow !== undefined) {
    for (const cell of rows.get(headerRow) ?? []) headerByCol.set(cell.column, cell.shown.trim());
  }
  let typed = 0;
  let formulas = 0;
  let textRows = 0;
  let items = 0;
  for (const [row, unsorted] of rows) {
    if (headerRow !== undefined && row === headerRow) continue;
    const cells = [...unsorted].sort((a, b) => a.column - b.column);
    let rowTyped = 0;
    let rowFormulas = 0;
    let valueWords = false;
    const hasLeadingEmpty = (cells[0]?.column ?? firstColumn) > firstColumn;
    const rowCells: WorkbookRowCell[] = hasLeadingEmpty
      ? [{ text: "", isFormula: false, isTyped: false }]
      : [];
    const offset = hasLeadingEmpty ? 1 : 0;
    for (const cell of cells) {
      const trimmed = cell.shown.trim();
      const cellFormula = cell.formula !== null;
      const cellTyped = isTyped(cell);
      if (cellFormula) rowFormulas++;
      else if (cellTyped) rowTyped++;
      else if (cell.column > firstColumn && WORKBOOK_WORDS.test(cell.shown)) valueWords = true;
      rowCells.push({ text: trimmed, isFormula: cellFormula, isTyped: cellTyped });
    }
    typed += rowTyped;
    formulas += rowFormulas;
    if (rowTyped === 0 && rowFormulas === 0 && valueWords) textRows++;
    if (isWorkbookSectionRow(rowCells.map((each) => each.text))) continue;
    const formulaOnly = isOnlyWorkedOutRow(rowCells);
    cells.forEach((cell, idx) => {
      const colIdx = idx + offset;
      const colHeading = headerByCol.get(cell.column) ?? "";
      if (cell.formula !== null && cell.unsaved) {
        if (!formulaOnly) items++;
        return;
      }
      for (const span of workbookCellSpans(cell.shown)) {
        const sentence = cell.shown.slice(span.from, span.to);
        if (isWorkbookClaimCell(rowCells, colIdx, sentence, colHeading)) items++;
      }
    });
  }
  return { typed, formulas, textRows, items };
}

/** The workbook of a Document's Units, or null when they aren't a workbook's (or hold no sheet). */
export function workbookOf(
  documentId: string,
  contentHash: string,
  units: readonly UnitText[],
): WorkbookModel | null {
  const model = workbookModel(documentId, contentHash, units);
  return model && model.sheets.length > 0 ? model : null;
}

export function sheetChoices(model: WorkbookModel): WorkbookSheetChoice[] {
  return model.sheets.map((sheet) => {
    const counts = sheetCounts(sheet, null);
    return {
      name: sheet.name,
      rows: sheet.rows.length,
      typed: counts.typed,
      formulas: counts.formulas,
      ...(counts.textRows > 0 && { textRows: counts.textRows }),
    };
  });
}

/** "B2:M40" as a range, or null when it isn't one. */
export function parseRange(text: string): CellRange | null {
  const [from, to, ...more] = text.trim().split(":");
  if (more.length > 0) return null;
  const first = parseCellRef(from ?? "");
  const last = parseCellRef(to ?? from ?? "");
  if (!first || !last) return null;
  return {
    top: Math.min(first.row, last.row),
    bottom: Math.max(first.row, last.row),
    left: Math.min(first.column, last.column),
    right: Math.max(first.column, last.column),
  };
}

/** A range as people write it, "B2:M40". */
export const rangeName = (range: CellRange): string =>
  `${columnName(range.left)}${range.top}:${columnName(range.right)}${range.bottom}`;

/** A row of the table: the sheet's row it is, and the places of its formula and typed-in cells. */
export interface TableRow {
  row: number;
  /** Their places in the table: the index into `SheetTable.columns`. */
  formulas: number[];
  typed: number[];
}

export interface SheetTable {
  node: NodeJSON;
  /** The sheet's columns the table has, in order. */
  columns: number[];
  /** The sheet's header row number, when `headed` is true. */
  headerRow?: number;
  /** Zero-based row index of the header row inside `node.content`, when `headed` is true. */
  headerRowIndex?: number;
  /** The rows after the header, in order: row `i` of the table node is `rows[i]` (past a header row). */
  rows: TableRow[];
  headed: boolean;
  typed: number;
  formulas: number;
  /** Data rows with no formulas or typed-in numbers that `tableClaim` reads as claims (#3575). */
  textRows: number;
}

/** The range a check covers: the one given, else every cell the sheet holds. */
export const checkedRange = (sheet: WorkbookSheet, range: CellRange | null): CellRange =>
  range ?? {
    top: sheet.rows[0] ?? 1,
    bottom: sheet.lastRow,
    left: sheet.columns[0] ?? 0,
    right: sheet.lastColumn,
  };

const cellNode = (type: string, text: string, right: boolean): NodeJSON => ({
  type,
  attrs: { colspan: 1, rowspan: 1, ...(right && { align: "right" }) },
  content: [{ type: "paragraph", ...(text !== "" && { content: [{ type: "text", text }] }) }],
});

/** What a formula the file saved no result for works out to, and how its cell shows that. */
export interface WorkedCell {
  value: Scalar;
  shown: string;
}

/** A worked value as its cell's number format shows it, or as Excel's General does without one (#3412). */
function workedText(value: Scalar, format: string | undefined, date1904: boolean): string {
  if (typeof value === "number") return formatNumber(value, format, date1904);
  const text = toText(value);
  return typeof text === "string" ? text : text.code;
}

/** A cell's text in the Note: as the file shows it, or, for a formula it saved no result for, what that works out to. */
function cellText(cell: WorkbookCell | undefined, worked: ReadonlyMap<number, WorkedCell>): string {
  if (!cell) return "";
  const value = cell.unsaved ? worked.get(cellIndex(cell.row, cell.column)) : undefined;
  return value === undefined ? cell.shown : value.shown;
}

const NOTHING_WORKED: ReadonlyMap<number, WorkedCell> = new Map();

const MAX_SHEET_TEXT_CHARS = 8_000;

/**
 * A workbook's sheet as the file holds it (#3506), for the models that read its rows: its name
 * and every non-empty row in order with its row number and cells (showing worked values for
 * unsaved formulas), so a row's section heading, notes, units or Sources heading are read with it.
 * Large sheets are capped so a check's context stays bounded.
 */
export function sheetText(
  sheet: WorkbookSheet,
  range: CellRange | null,
  worked: ReadonlyMap<number, WorkedCell> = NOTHING_WORKED,
  includeOmittedFramingRows = false,
): string {
  const within = checkedRange(sheet, range);
  const byRow = new Map<number, Map<number, WorkbookCell>>();
  for (const cell of cellsIn(sheet, within)) {
    const row = byRow.get(cell.row) ?? new Map<number, WorkbookCell>();
    row.set(cell.column, cell);
    byRow.set(cell.row, row);
  }
  const rowNumbers = [...byRow.keys()].sort((a, b) => a - b);
  const columns = [...new Set([...byRow.values()].flatMap((row) => [...row.keys()]))].sort(
    (a, b) => a - b,
  );
  const headerIdx = findHeaderRowIndex(rowNumbers, (r) => byRow.get(r)?.values());
  const headed = headerIdx >= 0;
  const headerRow = headed ? rowNumbers[headerIdx] : undefined;
  const headings =
    headed && headerRow !== undefined
      ? columns.map((column) => cellText(byRow.get(headerRow)?.get(column), worked).trim())
      : [];
  const header = range ? `Sheet "${sheet.name}" (${rangeName(range)}):` : `Sheet "${sheet.name}":`;
  const lines = [header];
  let size = header.length;
  let cutAt = -1;
  for (let index = 0; index < rowNumbers.length; index++) {
    const row = rowNumbers[index];
    if (row === undefined) continue;
    const cells = columns.map((column) => cellText(byRow.get(row)?.get(column), worked).trim());
    while (cells.length > 0 && cells.at(-1) === "") cells.pop();
    if (cells.length === 0) continue;
    const line = `Row ${row}: ${cells.join(" | ")}`;
    if (size + line.length + 1 > MAX_SHEET_TEXT_CHARS) {
      lines.push(`… (${rowNumbers.length - (lines.length - 1)} more rows omitted)`);
      cutAt = index;
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  if (includeOmittedFramingRows && cutAt >= 0) {
    const extraFraming: string[] = [];
    for (let index = cutAt; index < rowNumbers.length; index++) {
      const row = rowNumbers[index];
      if (row === undefined) continue;
      const rowMap = byRow.get(row);
      const rowCells: WorkbookRowCell[] = columns.map((column) => {
        const cell = rowMap?.get(column);
        return {
          text: cellText(cell, worked).trim(),
          isFormula: cell?.formula !== null && cell !== undefined,
          isTyped: cell !== undefined && isTyped(cell),
        };
      });
      const texts = rowCells.map((cell) => cell.text);
      while (texts.length > 0 && texts.at(-1) === "") texts.pop();
      if (texts.length === 0) continue;
      if (
        isWorkbookFramingRow(
          { isHeader: headed && row === headerRow, cells: rowCells },
          headings,
          headerIdx > 0 && index < headerIdx,
        )
      ) {
        extraFraming.push(`Row ${row}: ${texts.join(" | ")}`);
      }
    }
    if (extraFraming.length > 0) {
      lines.push(WORKBOOK_FRAMING_HEADING, ...extraFraming);
    }
  }
  return lines.join("\n");
}

/**
 * The sheet, or the range of it, as a table, and what it holds: a header row when its first row
 * has only words. A formula the file saved no result for shows what `worked` says it works out to.
 */
export function sheetTable(
  sheet: WorkbookSheet,
  range: CellRange | null,
  worked: ReadonlyMap<number, WorkedCell> = NOTHING_WORKED,
): SheetTable {
  const within = checkedRange(sheet, range);
  const byRow = new Map<number, Map<number, WorkbookCell>>();
  for (const cell of cellsIn(sheet, within)) {
    const row = byRow.get(cell.row) ?? new Map<number, WorkbookCell>();
    row.set(cell.column, cell);
    byRow.set(cell.row, row);
  }
  const rowNumbers = [...byRow.keys()].sort((a, b) => a - b);
  const columns = [...new Set([...byRow.values()].flatMap((row) => [...row.keys()]))].sort(
    (a, b) => a - b,
  );
  const numeric = columns.map((column) =>
    rowNumbers.some((row) => {
      const cell = byRow.get(row)?.get(column);
      return (
        cell !== undefined &&
        (typeof cell.saved === "number" ||
          typeof worked.get(cellIndex(cell.row, cell.column))?.value === "number")
      );
    }),
  );
  const headerIdx = findHeaderRowIndex(rowNumbers, (r) => byRow.get(r)?.values());
  const headed = headerIdx >= 0;
  const headerRow = headed ? rowNumbers[headerIdx] : undefined;
  const preambleRows = headed && headerIdx > 0 ? rowNumbers.slice(0, headerIdx) : [];
  const bodyRows = headed ? rowNumbers.slice(headerIdx + 1) : rowNumbers;
  const dataRows = headed ? [...preambleRows, ...bodyRows] : rowNumbers;
  const textOf = (row: number, column: number) => cellText(byRow.get(row)?.get(column), worked);
  let typed = 0;
  let formulas = 0;
  let textRows = 0;
  const rows: TableRow[] = dataRows.map((row) => {
    const cells = byRow.get(row) ?? new Map<number, WorkbookCell>();
    const formulaColumns: number[] = [];
    const typedColumns: number[] = [];
    columns.forEach((column, index) => {
      const cell = cells.get(column);
      if (!cell) return;
      if (cell.formula !== null) {
        formulas++;
        formulaColumns.push(index);
      } else if (isTyped(cell)) {
        typed++;
        typedColumns.push(index);
      }
    });
    if (
      formulaColumns.length === 0 &&
      typedColumns.length === 0 &&
      columns.slice(1).some((column) => WORKBOOK_WORDS.test(textOf(row, column)))
    ) {
      textRows++;
    }
    return { row, formulas: formulaColumns, typed: typedColumns };
  });
  return {
    headed,
    ...(headed && headerRow !== undefined && { headerRow, headerRowIndex: headerIdx }),
    typed,
    formulas,
    textRows,
    rows,
    columns,
    node: {
      type: "table",
      content: [
        ...preambleRows.map((row) => ({
          type: "tableRow",
          content: columns.map((column, index) =>
            cellNode("tableCell", textOf(row, column), numeric[index] === true),
          ),
        })),
        ...(headed && headerRow !== undefined
          ? [
              {
                type: "tableRow",
                content: columns.map((column, index) =>
                  cellNode("tableHeader", textOf(headerRow, column), numeric[index] === true),
                ),
              },
            ]
          : []),
        ...bodyRows.map((row) => ({
          type: "tableRow",
          content: columns.map((column, index) =>
            cellNode("tableCell", textOf(row, column), numeric[index] === true),
          ),
        })),
      ],
    },
  };
}

/** A formula whose saved result is not what the workbook's own cells work out to, by its place. */
export interface FormulaDifferenceAt {
  row: number;
  column: number;
  saved: string;
  worked: string;
}

/** What working the formulas of a sheet or range out again came to. */
export interface FormulaCheck {
  /** Formula cells worked out again and compared with the result the file saved. */
  checked: number;
  /** Formula cells worked out here whose result the file didn't save: nothing to compare (#3412). */
  unsaved: number;
  /** Formula cells the engine can't work out (a function it doesn't read, another workbook): left unchecked. */
  unchecked: number;
  differs: FormulaDifferenceAt[];
  /** What each formula whose result the file didn't save works out to, by `cellIndex`. */
  worked: ReadonlyMap<number, WorkedCell>;
}

const shownValue = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && "code" in value) return String((value as { code: string }).code);
  return String(value);
};

/**
 * Works the sheet's formulas out again, and finds those whose saved result differs. A cell after
 * one that differs is worked from the value worked out, so it is compared on its own formula.
 */
export async function checkFormulas(
  model: WorkbookModel,
  sheet: WorkbookSheet,
  range: CellRange | null,
  signal?: AbortSignal,
): Promise<FormulaCheck> {
  const cells = cellsIn(sheet, checkedRange(sheet, range)).filter((cell) => cell.formula !== null);
  const worked = new Map<number, WorkedCell>();
  if (cells.length === 0) return { checked: 0, unsaved: 0, unchecked: 0, differs: [], worked };
  const keys = cells.map((cell) => placeKey(sheet, cell.row, cell.column));
  const run = await recalculate(new WorkbookEngine(model), keys, {
    fromWorked: true,
    ...(signal && { signal }),
  });
  const differs: FormulaDifferenceAt[] = [];
  let unchecked = 0;
  let checked = 0;
  for (const cell of cells) {
    const result = run.results.get(placeKey(sheet, cell.row, cell.column));
    if (!result) {
      unchecked++;
      continue;
    }
    if (result.problem?.kind === "differs") {
      checked++;
      differs.push({
        row: cell.row,
        column: cell.column,
        saved: shownValue(result.problem.saved),
        worked: shownValue(result.problem.worked),
      });
    } else if (result.problem === null) checked++;
    else if (result.problem.kind === "no-saved-value" && result.worked !== undefined)
      worked.set(cellIndex(cell.row, cell.column), {
        value: result.worked,
        shown: workedText(result.worked, cell.format, model.date1904),
      });
    else unchecked++;
  }
  return { checked, unsaved: worked.size, unchecked, differs, worked };
}

const paragraphIdOf = (cell: unknown): string | null => {
  const paragraph = cell instanceof Y.XmlElement ? cell.toArray()[0] : null;
  const id = paragraph instanceof Y.XmlElement ? paragraph.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
  return typeof id === "string" ? id : null;
};

/** The paragraph of a cell of the table as made into Blocks: `row` and `column` count from the table's data rows and columns. */
export function cellBlockId(
  element: Y.XmlElement,
  table: SheetTable,
  row: number,
  column: number,
): string | null {
  const headerIdx = table.headed ? (table.headerRowIndex ?? 0) : -1;
  const nodeRow = headerIdx >= 0 && row >= headerIdx ? row + 1 : row;
  const at = element.toArray()[nodeRow];
  return at instanceof Y.XmlElement ? paragraphIdOf(at.toArray()[column]) : null;
}

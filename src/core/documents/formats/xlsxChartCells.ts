/**
 * Cell indexing and single-answer classification for Excel workbook charts (#2079):
 * number, text, blank, #N/A, or unknown (unsaved formula not worked out, or row past the limit).
 * Pure.
 */
import { parseCellRef, type TextUnit } from "../../../shared/units";
import { cellName } from "../../workbooks/parse";
import type { Cell, Sheet, Workbook } from "./grid";
import { isDateFormat, isoDateToSerial } from "./numbers";
import { cellIndex } from "./sheetLayout";
import { formatCodeAt, type ParsedArea } from "./xlsxChartRef";

export interface WorkedSheetCells {
  readonly cells: ReadonlyMap<number, string>;
  readonly numbers?: ReadonlyMap<number, number>;
  readonly notWorked?: ReadonlySet<number>;
}

export type WorkedCellMap = ReadonlyMap<string, WorkedSheetCells>;

/** Prebuilt per-workbook cell lookup shared across all charts and worked-value refreshes (#2079). */
export interface WorkbookCellIndex {
  readonly sheetMap: ReadonlyMap<string, Sheet>;
  readonly cellMaps: ReadonlyMap<Sheet, ReadonlyMap<number, Cell>>;
  readonly cutFrom: ReadonlyMap<Sheet, number>;
}

export type CellOutcome =
  | { kind: "number"; value: number }
  | { kind: "text"; value: string }
  | { kind: "blank" }
  | { kind: "na" }
  | { kind: "unknown"; reason: "not-worked" | "past-limit" };

/** Builds a `WorkedCellMap` from extracted workbook Units (`label.worked`, `workedNumbers`, `notWorked`). */
export function workedCellMapFromUnits(units: readonly Pick<TextUnit, "label">[]): WorkedCellMap {
  const bySheet = new Map<
    string,
    { cells: Map<number, string>; numbers: Map<number, number>; notWorked: Set<number> }
  >();
  const ensure = (sheet: string) => {
    let entry = bySheet.get(sheet);
    if (!entry) {
      entry = { cells: new Map(), numbers: new Map(), notWorked: new Set() };
      bySheet.set(sheet, entry);
    }
    return entry;
  };
  for (const { label } of units) {
    if (!label?.worked && !label?.workedNumbers && !label?.notWorked) continue;
    const entry = ensure(label.sheet ?? "");
    for (const [ref, text] of Object.entries(label.worked ?? {})) {
      const at = parseCellRef(ref);
      if (at) entry.cells.set(cellIndex(at.row, at.column), text);
    }
    for (const [ref, num] of Object.entries(label.workedNumbers ?? {})) {
      const at = parseCellRef(ref);
      if (at) entry.numbers.set(cellIndex(at.row, at.column), num);
    }
    for (const ref of label.notWorked ?? []) {
      const at = parseCellRef(ref);
      if (at) entry.notWorked.add(cellIndex(at.row, at.column));
    }
  }
  return bySheet;
}

/** Indexes every sheet's cells once per workbook so sheets with many charts don't re-scan cells. */
export function createWorkbookCellIndex(workbook: Workbook): WorkbookCellIndex {
  const sheetMap = new Map<string, Sheet>();
  const cellMaps = new Map<Sheet, Map<number, Cell>>();
  const cutFrom = new Map<Sheet, number>();
  for (const sheet of workbook.sheets) {
    sheetMap.set(sheet.name.toLowerCase(), sheet);
    const map = new Map<number, Cell>();
    for (const cell of sheet.cells) map.set(cellIndex(cell.row, cell.column), cell);
    cellMaps.set(sheet, map);
  }
  const setCut = (name: string, from: number) => {
    const sheet = sheetMap.get(name.toLowerCase());
    if (!sheet) return;
    const prev = cutFrom.get(sheet);
    cutFrom.set(sheet, prev === undefined ? from : Math.min(prev, from));
  };
  for (const entry of workbook.facts?.cut ?? workbook.rowsCut) setCut(entry.sheet, entry.from);
  for (const name of workbook.sheetsNotRead) setCut(name, 1);
  return { sheetMap, cellMaps, cutFrom };
}

/** Counts visible rows and columns in `area` without iterating all cells (O(hidden) for huge ranges). */
export function visibleRowColCounts(
  sheet: Sheet,
  area: ParsedArea,
  plotVisOnly: boolean,
): { rows: number; cols: number } {
  const totalRows = area.bottom - area.top + 1;
  const totalCols = area.right - area.left + 1;
  if (!plotVisOnly) return { rows: totalRows, cols: totalCols };
  const hiddenRows = new Set<number>();
  for (const r of sheet.hiddenRows ?? []) if (r >= area.top && r <= area.bottom) hiddenRows.add(r);
  for (const r of sheet.filteredRows ?? [])
    if (r >= area.top && r <= area.bottom) hiddenRows.add(r);
  for (const [r, layout] of sheet.layout?.rows ?? []) {
    if (layout.hidden && r >= area.top && r <= area.bottom) hiddenRows.add(r);
  }
  let hiddenCols = 0;
  for (const [c, layout] of sheet.layout?.columns ?? []) {
    if (layout.hidden && c >= area.left && c <= area.right) hiddenCols++;
  }
  return {
    rows: Math.max(0, totalRows - hiddenRows.size),
    cols: Math.max(0, totalCols - hiddenCols),
  };
}

/** Classifies one workbook cell for chart plotting: number, text, blank, #N/A, or unknown. */
export function classifyWorkbookCell(
  workbook: Workbook,
  index: WorkbookCellIndex,
  worked: WorkedCellMap | null | undefined,
  date1904: boolean,
  sheet: Sheet,
  row: number,
  col: number,
): CellOutcome {
  const cut = index.cutFrom.get(sheet);
  if (cut !== undefined && row >= cut) return { kind: "unknown", reason: "past-limit" };
  const at = cellIndex(row, col);
  const ref = cellName(row, col);
  const cell = index.cellMaps.get(sheet)?.get(at);
  const saved = sheet.saved?.get(ref);
  if (cell) {
    if (cell.raw !== undefined) return { kind: "number", value: cell.raw };
    if (typeof saved === "number") return { kind: "number", value: saved };
    if (typeof saved === "string") {
      return /^#N\/A$/i.test(saved.trim()) ? { kind: "na" } : { kind: "text", value: saved };
    }
    if (cell.numeric) {
      const parsed = Number(cell.value);
      if (Number.isFinite(parsed)) return { kind: "number", value: parsed };
      const serial = isoDateToSerial(cell.value, date1904);
      if (serial !== null) return { kind: "number", value: serial };
    }
    if (/^#N\/A$/i.test(cell.value.trim())) return { kind: "na" };
    return { kind: "text", value: cell.value };
  }
  if (typeof saved === "number") return { kind: "number", value: saved };
  if (typeof saved === "string") {
    return /^#N\/A$/i.test(saved.trim()) ? { kind: "na" } : { kind: "text", value: saved };
  }
  const workedSheet = worked?.get(sheet.name);
  if (workedSheet?.notWorked?.has(at)) return { kind: "unknown", reason: "not-worked" };
  const workedNumber = workedSheet?.numbers?.get(at);
  if (workedNumber !== undefined) return { kind: "number", value: workedNumber };
  const workedText = workedSheet?.cells.get(at);
  if (workedText !== undefined) {
    const trimmed = workedText.trim();
    if (/^#N\/A$/i.test(trimmed)) return { kind: "na" };
    const cellFormat = formatCodeAt(sheet, workbook, row, col);
    if (cellFormat && isDateFormat(cellFormat)) {
      const serial = isoDateToSerial(trimmed, date1904);
      if (serial !== null) return { kind: "number", value: serial };
    }
    return { kind: "text", value: workedText };
  }
  const unsavedFormula =
    sheet.layout?.noValue.has(at) === true ||
    (sheet.formulas?.has(ref) === true && saved === undefined);
  if (unsavedFormula) return { kind: "unknown", reason: "not-worked" };
  return { kind: "blank" };
}

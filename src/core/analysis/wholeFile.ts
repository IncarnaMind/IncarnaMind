/**
 * Whole-file table reading for `run_analysis` (#3962): structured-clone-safe sheets returned by
 * the Document-processing worker thread and held in a bounded cache keyed by Document version, so
 * large workbooks and CSVs past the index's 20,000-row limit are read off the main thread without
 * blocking the window.
 */
import type { AnalysisCell } from "../../shared/analysis";
import { columnName } from "../../shared/units";
import type { Cell, Sheet, Workbook } from "../documents/formats/grid";
import type { Limits } from "../documents/formats/xlsx";

/** Whole-file table limits: matches `run_code`'s `TABLE_LIMITS` (ten times the index's cap). */
export const WHOLE_TABLE_LIMITS: Limits = { rows: 200_000, cells: 2_000_000 };

/** Files larger than this aren't read whole into memory here (matches `run_code`'s cap). */
export const WHOLE_TABLE_FILE_BYTES = 100 * 1024 * 1024;

/** One sheet (or a CSV's single unnamed sheet) as the worker hands it to `run_analysis`. */
export interface WholeTableSheet {
  /** Sheet name for a workbook, or null for a CSV. */
  name: string | null;
  /** Row numbers in ascending order, paired 1-to-1 with `rows`. */
  rowNumbers: number[];
  /** Cell values per row, from column A (index 0). */
  rows: AnalysisCell[][];
  /** Row numbers struck through in the file. */
  struckRows: number[];
  /** Row numbers hidden in the file (not by a collapsed group or filter). */
  hiddenRows: number[];
  /** True when this sheet hit `WHOLE_TABLE_LIMITS` before its end. */
  cut: boolean;
  /** Tab-joined display text of the first row, for a Citation quote on unindexed sheets. */
  headerQuote: string;
}

/** A workbook or CSV parsed whole on a worker thread. */
export interface WholeTableFile {
  /** Readable sheets in file order (CSV: one entry with `name: null`). */
  sheets: WholeTableSheet[];
  /** Hidden and very hidden sheet names not read (empty when `readHiddenSheets` was on). */
  hiddenSheets: string[];
  /** Visible sheets that started after `WHOLE_TABLE_LIMITS` was reached. */
  sheetsNotRead: string[];
  /** Rows cut at `WHOLE_TABLE_LIMITS`, by sheet name (empty string for CSV). */
  rowsCut: { sheet: string; from: number }[];
  /** Sheets whose part is missing or broken in the file (#3963). */
  damagedSheets?: string[];
  /** True when any rows or sheets were left out at `WHOLE_TABLE_LIMITS`. */
  truncated: boolean;
  /** Approximate cell count for bounded cache eviction. */
  cellCount: number;
}

export type WholeTableRead =
  | { ok: true; file: WholeTableFile }
  | {
      ok: false;
      reason: "missing" | "changed" | "too-large" | "unreadable";
      message: string;
    };

const PLAIN_NUMBER = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

function cellValue(cell: Cell, sheet: Sheet, named: boolean): AnalysisCell {
  if (cell.raw !== undefined) return cell.raw;
  if (cell.value === "") return null;
  if (named) {
    const ref = `${columnName(cell.column)}${cell.row}`;
    if (typeof sheet.saved?.get(ref) !== "string" && PLAIN_NUMBER.test(cell.value)) {
      return Number(cell.value);
    }
  }
  return cell.value;
}

/** Converts a parsed `Workbook` (xlsx or csv) into a structured-clone-safe `WholeTableFile`. */
export function workbookToWholeTable(workbook: Workbook, named: boolean): WholeTableFile {
  const cutSheets = new Set(workbook.rowsCut.map((each) => each.sheet));
  const sheetsNotRead = [...workbook.sheetsNotRead];
  const rowsCut = workbook.rowsCut.map((each) => ({ ...each }));
  let truncated = workbook.truncated;
  const sheets: WholeTableSheet[] = [];
  let cellCount = 0;

  for (const sheet of workbook.sheets) {
    if (named && sheetsNotRead.includes(sheet.name)) continue;
    const byRow = new Map<number, Cell[]>();
    for (const cell of sheet.cells) {
      const list = byRow.get(cell.row);
      if (list) list.push(cell);
      else byRow.set(cell.row, [cell]);
    }
    const rowNumbers = [...byRow.keys()].sort((a, b) => a - b);
    if (named && rowNumbers.length > 0 && cellCount >= WHOLE_TABLE_LIMITS.cells) {
      sheetsNotRead.push(sheet.name);
      truncated = true;
      continue;
    }
    const keptRowNumbers: number[] = [];
    const rows: AnalysisCell[][] = [];
    let headerQuote = "";
    let expandedCut = false;
    for (const [index, rowNum] of rowNumbers.entries()) {
      const cells = byRow.get(rowNum) ?? [];
      cells.sort((a, b) => a.column - b.column);
      const lastCol = cells.at(-1)?.column ?? -1;
      const width = lastCol + 1;
      // Guard against sparse wide sheets (e.g. a single value in column XFD) exhausting memory before cache admission.
      if (width > 0 && cellCount + width > WHOLE_TABLE_LIMITS.cells) {
        expandedCut = true;
        truncated = true;
        const cutKey = named ? sheet.name : "";
        if (!rowsCut.some((each) => each.sheet === cutKey)) {
          rowsCut.push({ sheet: cutKey, from: rowNum });
        }
        break;
      }
      const values = new Array<AnalysisCell>(width).fill(null);
      for (const cell of cells) {
        values[cell.column] = cellValue(cell, sheet, named);
      }
      if (index === 0) {
        const display = new Array<string>(width).fill("");
        for (const cell of cells) display[cell.column] = cell.value;
        headerQuote = display.join("\t");
      }
      keptRowNumbers.push(rowNum);
      rows.push(values);
      cellCount += width;
    }
    sheets.push({
      name: named ? sheet.name : null,
      rowNumbers: keptRowNumbers,
      rows,
      struckRows: [...(sheet.struckRows ?? [])],
      hiddenRows: [...(sheet.hiddenRows ?? [])],
      cut: expandedCut || (named ? cutSheets.has(sheet.name) : truncated),
      headerQuote,
    });
  }

  return {
    sheets,
    hiddenSheets: [...workbook.hiddenSheets],
    sheetsNotRead,
    rowsCut,
    ...((workbook.damagedSheets?.length ?? 0) > 0 && {
      damagedSheets: [...(workbook.damagedSheets ?? [])],
    }),
    truncated,
    cellCount,
  };
}

/** Converts a `WholeTableSheet` into the row map `readRange` expects. */
export function wholeSheetRows(sheet: WholeTableSheet): Map<number, AnalysisCell[]> {
  const rows = new Map<number, AnalysisCell[]>();
  for (let i = 0; i < sheet.rowNumbers.length; i++) {
    const number = sheet.rowNumbers[i];
    const values = sheet.rows[i];
    if (number !== undefined && values !== undefined) rows.set(number, values);
  }
  return rows;
}

const MAX_CACHED_FILES = 4;
const MAX_CACHED_CELLS = 2_500_000;

export interface WholeTableCache {
  get(key: string): WholeTableFile | undefined;
  set(key: string, documentId: string, file: WholeTableFile): void;
  /** Runs `load` once for concurrent callers requesting the same `key`, caching successful reads. */
  load(
    key: string,
    documentId: string,
    load: () => Promise<WholeTableRead>,
  ): Promise<WholeTableRead>;
  /** Drops cached entries for `documentId` when that Document changes or is deleted. */
  drop(documentId: string): void;
  clear(): void;
}

/** Bounded LRU cache with in-flight deduplication for whole-file table reads. */
export function createWholeTableCache(): WholeTableCache {
  const entries = new Map<string, { documentId: string; file: WholeTableFile }>();
  const inflight = new Map<string, { documentId: string; promise: Promise<WholeTableRead> }>();
  let totalCells = 0;

  const removeKey = (key: string) => {
    const existing = entries.get(key);
    if (!existing) return;
    entries.delete(key);
    totalCells -= existing.file.cellCount;
  };

  const evict = () => {
    while (entries.size > MAX_CACHED_FILES || (totalCells > MAX_CACHED_CELLS && entries.size > 1)) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      removeKey(oldest);
    }
  };

  const get = (key: string): WholeTableFile | undefined => {
    const found = entries.get(key);
    if (!found) return undefined;
    entries.delete(key);
    entries.set(key, found);
    return found.file;
  };

  const set = (key: string, documentId: string, file: WholeTableFile): void => {
    removeKey(key);
    if (file.cellCount > MAX_CACHED_CELLS) return;
    entries.set(key, { documentId, file });
    totalCells += file.cellCount;
    evict();
  };

  return {
    get,
    set,
    async load(key, documentId, run) {
      const cached = get(key);
      if (cached) return { ok: true, file: cached };
      const pending = inflight.get(key);
      if (pending) return pending.promise;
      const entry = {
        documentId,
        promise: run().then((result) => {
          if (inflight.get(key) === entry) {
            inflight.delete(key);
            if (result.ok) set(key, documentId, result.file);
          }
          return result;
        }),
      };
      inflight.set(key, entry);
      return entry.promise;
    },
    drop(documentId) {
      for (const [key, entry] of entries) {
        if (entry.documentId === documentId) removeKey(key);
      }
      for (const [key, pending] of inflight) {
        if (pending.documentId === documentId) inflight.delete(key);
      }
    },
    clear() {
      entries.clear();
      inflight.clear();
      totalCells = 0;
    },
  };
}

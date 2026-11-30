/**
 * Shared structural rules and unified standing/skip basis for verified workbook tables (#3920):
 * section rows, formula-only rows, row-label lookup, cell eligibility, claim formatting, period/
 * scale qualifier detection, per-cell skip keys, and file-alone sheet framing.
 * Pure logic on plain table inputs with no Node or Electron imports so core and renderer cannot drift.
 */
import { targetHash } from "./proposals";
import { INLINE_NODE, type SentenceSpan, sentenceSpans } from "./sentences";

/** A letter or digit: a formatted claim with none states nothing to check. */
export const WORKBOOK_WORDS = /[\p{L}\p{N}]/u;

const FOUR_DIGIT_YEAR = /^(?:19|20)\d{2}$/;
const SCALE = "(?:[kKmMbB]|thousand|million|billion|trillion|[万亿])";
const NUMBER_TEXT = new RegExp(
  `^[\\s(-]*[£$€¥]?\\s*-?[\\d,]*\\.?\\d+\\s*[%)]?(?:\\s*${SCALE})?$`,
  "i",
);
const CURRENCY_TEXT = new RegExp(
  `^(?:(?:GBP|USD|EUR|JPY|CNY|RMB|CHF|CAD|AUD|HKD|SGD|INR|NZD|SEK|NOK|DKK|KRW|TWD)\\s*-?[\\d,]+(?:\\.\\d+)?(?:\\s*${SCALE})?|-?[\\d,]+(?:\\.\\d+)?(?:\\s*${SCALE})?\\s*(?:GBP|USD|EUR|JPY|CNY|RMB|CHF|CAD|AUD|HKD|SGD|INR|NZD|SEK|NOK|DKK|KRW|TWD))$`,
  "i",
);
const QUANTITY_TEXT =
  /^-?[\d,]+(?:\.\d+)?\s*(?:days?|weeks?|months?|years?|hours?|minutes?|bps|tonnes?|tons?|kg|km|miles?|shares?|units?)$/i;

const DATE_OR_PERIOD =
  /^(?:\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|(?:19|20)\d{2}\s*[-/]?\s*(?:Q[1-4]|H[12])|(?:Q[1-4]|H[12])\s*[-/]?\s*(?:19|20)?\d{2}|FY\s*(?:19|20)?\d{2}|(?:19|20)\d{2}年(?:\d{1,2}月)?)$/i;

const NUMBERED_PERIOD_HEADING = /\b(?:year|yr|fy|quarter|qtr|month|mo|period)\s*\d+\b/i;

const QUALIFIER_COLUMN_HEADING =
  /\b(?:year|yr|period|quarter|month|date|scale|multiplier|currency|ccy|basis|status|factor)\b|(?:年度|年份|期间|季度|月份|日期|币种|货币|状态|口径|系数|倍数)/iu;

/**
 * English and Chinese unit, scale, currency or basis label on a row's leftmost non-empty cell
 * (standalone label or colon-prefixed single cell like `Units: £ thousands` or `单位：万元`) (#3920).
 */
export const WORKBOOK_UNIT_LABEL =
  /^(?:(?:(?:reporting\s+|monetary\s+)?(?:units?|currency|ccy|scale(?:\s+factor)?|denomination|multiplier|factor|basis)|(?:金额|货币|计数)?单位|币种|货币|量纲|口径)(?:\s*[:：]|$)|(?:denominated\s+in|(?:all\s+)?(?:amounts?|figures?)\s+in)(?:\s|[:：]|$))/iu;

/**
 * Standalone currency or scale symbol/code cell (`£k`, `£m`, `£bn`, `¥k`, `¥m`, `$k`, `$m`, `$bn`,
 * `€k`, `€m`, `%`, `bps`, `千元`, `万元`, `亿元`, `GBP`, `USD`, `EUR`, `CNY`, `RMB`), optionally
 * parenthesised (#3920).
 */
export const WORKBOOK_UNIT_SYMBOL =
  /^[(\s（]*(?:[£$€¥](?:k|m|bn|b)?|%|bps|千元|万元|亿元|GBP|USD|EUR|CNY|RMB)[)\s）]*$/i;

const ROW_LINE = /^Row (\d+): /;
const OMITTED_ROWS_FOOTER = /^… \(\d+ more rows omitted\)$/;
const CELL_SKIP_KEY = /^cell:(.+):(\d+):([0-9a-z]{1,11})$/;

/** A text cell that clearly states a figure ("GBP 500,000", "USD 1 million", "14 days"), never a bare year heading. */
export function isWorkbookTextFigure(shown: string): boolean {
  const trimmed = shown.trim();
  if (trimmed === "" || FOUR_DIGIT_YEAR.test(trimmed)) return false;
  return NUMBER_TEXT.test(trimmed) || CURRENCY_TEXT.test(trimmed) || QUANTITY_TEXT.test(trimmed);
}

/**
 * Whether a workbook cell holds a year, date, period, or scale/qualifier value (by its content or
 * its column heading): editing one invalidates sibling figure verdicts in the same row (#3920).
 * Numbered projection headings ("Year 1", "Quarter 1", "Month 1", "Period 1") are independent value
 * columns, never row qualifiers.
 */
export function isWorkbookPeriodOrScaleCell(shown: string, colHeading = ""): boolean {
  const trimmed = shown.trim();
  if (trimmed === "") return false;
  if (FOUR_DIGIT_YEAR.test(trimmed) || DATE_OR_PERIOD.test(trimmed)) return true;
  const heading = colHeading.trim();
  if (heading === "" || NUMBERED_PERIOD_HEADING.test(heading)) return false;
  return QUALIFIER_COLUMN_HEADING.test(heading);
}

/**
 * Sentences of a per-cell workbook cell: normal `sentenceSpans` when the cell holds letters or
 * digits, falling back to the single trimmed non-empty span for symbol cells (`✓`, `✗`, `—`, `×`).
 */
export function workbookCellSpans(text: string): SentenceSpan[] {
  const spans = sentenceSpans(text);
  if (spans.length > 0) return spans;
  let from = 0;
  let to = text.length;
  while (from < to && (text[from] === INLINE_NODE || /\s/u.test(text[from] ?? ""))) from++;
  while (to > from && (text[to - 1] === INLINE_NODE || /\s/u.test(text[to - 1] ?? ""))) to--;
  return from < to ? [{ from, to }] : [];
}

/** One cell of a workbook table row as shared rules read it. */
export interface WorkbookRowCell {
  text: string;
  isFormula: boolean;
  isTyped: boolean;
}

/** A single-label section heading row inside a workbook table ("Operating expenses:"). */
export const isWorkbookSectionRow = (texts: readonly string[]): boolean =>
  /[:：]$/.test(texts[0] ?? "") && texts.slice(1).every((text) => text === "");

/**
 * A workbook row whose numbers are all formulas' results (at least one formula, zero typed-in
 * numbers): the formulas are worked out again by the engine rather than sent to a Document check (#3412).
 */
export const isOnlyWorkedOutRow = (cells: readonly WorkbookRowCell[]): boolean =>
  cells.some((cell) => cell.isFormula) && !cells.some((cell) => cell.isTyped);

/**
 * Whether cell `column` of `cells` is an eligible per-cell workbook item (#3920):
 * - Section rows emit no items.
 * - Formula-only rows (`isOnlyWorkedOutRow`) skip only their formula cells, keeping non-formula
 *   text cells (e.g. "Approved by the board").
 * - Mixed rows emit every non-empty cell including formulas.
 * - `WORKBOOK_WORDS` is tested on the formatted claim so symbol cells (`✓`, `✗`, `—`, `×`) with a
 *   row label or column heading are emitted.
 */
export const isWorkbookClaimCell = (
  cells: readonly WorkbookRowCell[],
  column: number,
  text?: string,
  colHeading = "",
): boolean => {
  if (column < 0 || column >= cells.length) return false;
  if (isWorkbookSectionRow(cells.map((cell) => cell.text))) return false;
  const self = cells[column];
  if (!self) return false;
  if (isOnlyWorkedOutRow(cells) && self.isFormula) return false;
  const shown = (text ?? self.text).trim();
  if (shown === "") return false;
  const claim = workbookCellClaim(shown, workbookRowLabel(cells, column), colHeading);
  return WORKBOOK_WORDS.test(claim);
};

/**
 * A workbook cell's row label: the first non-empty text cell (neither typed-in number nor formula)
 * to the left of `column` (`0 <= j < column`), or "" when none sits to its left (#3920).
 */
export function workbookRowLabel(cells: readonly WorkbookRowCell[], column: number): string {
  for (let j = 0; j < column; j++) {
    const cell = cells[j];
    if (cell && cell.text !== "" && !cell.isTyped && !cell.isFormula) return cell.text;
  }
  return "";
}

/** Formats a column heading with any line breaks collapsed into " · ". */
export const formatWorkbookColumnHeading = (heading: string): string =>
  heading
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" · ");

/** Formats one workbook cell's claim with its row label and column heading when present. */
export function workbookCellClaim(text: string, rowLabel: string, colHeading: string): string {
  const value = colHeading ? `${colHeading}: ${text}` : text;
  return rowLabel ? `${rowLabel} — ${value}` : value;
}

/**
 * Stable identifier for one sentence item in a workbook cell (`blockId` + per-text `occurrence` + `text`),
 * matching `SelectedSentence` so distinct sentences in the same cell never collide (#3920).
 */
export const workbookItemKey = (blockId: string, occurrence: number, text: string): string =>
  `${blockId}\u0000${occurrence}\u0000${text}`;

/**
 * Skip key for a per-cell workbook item judged `nothing to check`: keyed by paragraph Block id,
 * positional sentence index within that cell (`0, 1, 2, ...`), and the item's `basisHash` so
 * editing its row label, unit, header or framing withdraws the skip immediately (#3920).
 */
export const workbookSkipKey = (
  blockId: string,
  sentenceIndex: number,
  basisHash: string,
): string => `cell:${blockId}:${sentenceIndex}:${basisHash}`;

/** Parses a per-cell skip key created by `workbookSkipKey`; null for any other skip entry. */
export function parseWorkbookSkipKey(
  entry: string,
): { blockId: string; sentenceIndex: number; basisHash: string } | null {
  const match = CELL_SKIP_KEY.exec(entry);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { blockId: match[1], sentenceIndex: Number(match[2]), basisHash: match[3] };
}

/** Parses the Excel row number from a `WorkbookCheck.cells` entry like `"Actual!B2"`. */
export function workbookCellRowNumber(cellRef: string): number | null {
  const match = /![A-Z]+(\d+)$/i.exec(cellRef);
  if (!match?.[1]) return null;
  const row = Number(match[1]);
  return Number.isInteger(row) && row >= 1 ? row : null;
}

/** Basis hash for a per-cell workbook item (`targetHash`, 53-bit cyrb53 in base 36): identical in core and renderer. */
export const workbookFingerprint = (claim: string, context: string): string =>
  targetHash(`${claim}\n\n${context}`);

export interface WorkbookSentenceInput {
  blockId: string;
  occurrence: number;
  text: string;
}

export interface WorkbookCellInput extends WorkbookRowCell {
  blockId: string;
  cellRef?: string;
  sentences: readonly WorkbookSentenceInput[];
}

export interface WorkbookRowInput {
  excelRow: number | null;
  sheetPage: number | null;
  isHeader: boolean;
  cells: readonly WorkbookCellInput[];
}

export interface WorkbookTableInput {
  caption: string;
  headings: readonly string[];
  rows: readonly WorkbookRowInput[];
}

export interface WorkbookItemBasis {
  blockId: string;
  /** Per-text occurrence within the cell (matches `SelectedSentence.occurrence`). */
  occurrence: number;
  /** Positional sentence index within the cell (`0, 1, 2, ...`, used in `skipKey` and `carryChecks`). */
  sentenceIndex: number;
  cellRef?: string;
  claim: string;
  context: string;
  basisHash: string;
  skipped: boolean;
  skipKey: string;
}

export interface ResolvedWorkbookBasis {
  /** Basis for every eligible per-cell workbook sentence, keyed by `workbookItemKey(blockId, occurrence, text)`. */
  items: ReadonlyMap<string, WorkbookItemBasis>;
  /** Item keys (`workbookItemKey`) whose skips stand under the file-alone single-pass resolver. */
  activeSkippedItems: ReadonlySet<string>;
  /** Exact `workbookSkipKey(...)` strings valid under the file-alone single-pass resolver. */
  validSkipKeys: ReadonlySet<string>;
  /** Whether the sentence is skipped under the resolved file-alone basis. */
  isSkipped(blockId: string, occurrence: number, text: string): boolean;
}

const isNumericCell = (cell: WorkbookRowCell): boolean =>
  cell.isTyped || cell.isFormula || isWorkbookTextFigure(cell.text);

const leftmostTextOf = (row: Pick<WorkbookRowInput, "cells">): string => {
  for (const cell of row.cells) {
    if (cell.text !== "") return cell.text;
  }
  return "";
};

const hasNonQualifierFigureInValueCol = (
  row: Pick<WorkbookRowInput, "cells">,
  headings: readonly string[],
): boolean =>
  row.cells.some(
    (cell, col) =>
      col > 0 &&
      isNumericCell(cell) &&
      !isWorkbookPeriodOrScaleCell(cell.text, headings[col] ?? ""),
  );

/**
 * Whether a workbook row states units, currency, scale or reporting basis (#3920):
 * - Leftmost non-empty cell matches `WORKBOOK_UNIT_LABEL` (EN/ZH label or `单位：万元` form), OR
 * - Any cell holds a standalone `WORKBOOK_UNIT_SYMBOL` (`£k`, `¥m`, `%`, `万元`, `GBP`, …) on a
 *   non-header row (or figureless sheet's row) with no non-qualifier figure in `col > 0` or `<= 2`
 *   non-empty cells. Inline unit columns on 3+ cell numeric data rows (e.g. `Operating profit | 45 | 48 | £k`)
 *   are NOT sheet-wide unit-labelled rows.
 */
export function isWorkbookUnitLabelledRow(
  row: Pick<WorkbookRowInput, "cells" | "isHeader">,
  headings: readonly string[] = [],
  tableHasDataFigures = true,
): boolean {
  const leftmost = leftmostTextOf(row);
  if (leftmost !== "" && WORKBOOK_UNIT_LABEL.test(leftmost)) return true;
  if (row.isHeader && tableHasDataFigures) return false;
  const nonEmpty = row.cells.filter((cell) => cell.text !== "").length;
  if (nonEmpty === 0) return false;
  if (!hasNonQualifierFigureInValueCol(row, headings) || nonEmpty <= 2) {
    return row.cells.some((cell) => cell.text !== "" && WORKBOOK_UNIT_SYMBOL.test(cell.text));
  }
  return false;
}

function rowLiveLine(row: WorkbookRowInput): string | null {
  const texts = row.cells.map((cell) => cell.text);
  while (texts.length > 0 && texts.at(-1) === "") texts.pop();
  if (texts.length === 0) return null;
  return row.excelRow !== null ? `Row ${row.excelRow}: ${texts.join(" | ")}` : texts.join(" | ");
}

interface IndexedItem {
  key: string;
  cellIndexKey: string;
  sentenceIndex: number;
  tableIndex: number;
  rowIndex: number;
  column: number;
  sentence: WorkbookSentenceInput;
  cell: WorkbookCellInput;
  row: WorkbookRowInput;
  table: WorkbookTableInput;
  frame: string;
  rowLabel: string;
  colHeading: string;
}

interface IndexedRow {
  row: WorkbookRowInput;
  tableIndex: number;
  rowIndex: number;
  /** Frames every other row on its own sheet, above or below (#3920). */
  isOwnSheetFraming: boolean;
  /** Frames every row on every other sheet (#3920). */
  isCrossSheetFraming: boolean;
  liveLine: string | null;
  items: IndexedItem[];
}

interface IndexedTable {
  tableIndex: number;
  table: WorkbookTableInput;
  sheetPage: number | null;
  hasDataFigures: boolean;
  rows: IndexedRow[];
  byExcelRow: Map<number, IndexedRow>;
  /** Cross-sheet framing lines from this table alone (unit-labelled rows, or `<= 2` cell rows on a figureless sheet). */
  crossSheetFramingText: string;
}

interface PreparedWorkbook {
  tables: IndexedTable[];
  storedSheets: Readonly<Record<string, string>> | undefined;
  rowsByPage: Map<string, Map<number, IndexedRow>>;
  unimportedCoverParts: { sortKey: number; text: string }[];
}

function buildCrossSheetFramingText(
  table: WorkbookTableInput,
  sheetPage: number | null,
  tableRows: readonly IndexedRow[],
  byExcelRow: ReadonlyMap<number, IndexedRow>,
  storedSheets: Readonly<Record<string, string>> | undefined,
): string {
  const hasCross = tableRows.some((row) => row.isCrossSheetFraming && row.liveLine !== null);
  if (!hasCross) return "";
  const pageKey = sheetPage !== null ? String(sheetPage) : null;
  const stored = pageKey !== null ? storedSheets?.[pageKey] : undefined;
  if (stored !== undefined) {
    const lines: string[] = [];
    const seenExcelRows = new Set<number>();
    let skipContinuation = false;
    for (const line of stored.split("\n")) {
      const match = ROW_LINE.exec(line);
      if (match?.[1]) {
        const rowNum = Number(match[1]);
        const tracked = byExcelRow.get(rowNum);
        if (tracked) {
          seenExcelRows.add(rowNum);
          if (tracked.isCrossSheetFraming && tracked.liveLine !== null) {
            lines.push(tracked.liveLine);
          }
        }
        skipContinuation = true;
      } else if (skipContinuation) {
        if (OMITTED_ROWS_FOOTER.test(line) || line.startsWith('Sheet "')) {
          skipContinuation = false;
          lines.push(line);
        }
      } else {
        lines.push(line);
      }
    }
    for (const tracked of tableRows) {
      if (
        tracked.isCrossSheetFraming &&
        (tracked.row.excelRow === null || !seenExcelRows.has(tracked.row.excelRow)) &&
        tracked.liveLine !== null
      ) {
        lines.push(tracked.liveLine);
      }
    }
    return lines.join("\n");
  }
  const body = tableRows.flatMap((each) =>
    each.isCrossSheetFraming && each.liveLine !== null ? [each.liveLine] : [],
  );
  return [table.caption, ...body].filter(Boolean).join("\n");
}

function prepareWorkbook(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
): PreparedWorkbook {
  const indexedTables: IndexedTable[] = [];
  const rowsByPage = new Map<string, Map<number, IndexedRow>>();
  const tablePages = new Set<string>();

  tables.forEach((table, tableIndex) => {
    let currentSection: string | undefined;
    let sheetPage: number | null = null;
    let hasDataFigures = false;
    for (const row of table.rows) {
      if (sheetPage === null && row.sheetPage !== null) sheetPage = row.sheetPage;
      if (!row.isHeader && hasNonQualifierFigureInValueCol(row, table.headings)) {
        hasDataFigures = true;
      }
    }
    const tableRows: IndexedRow[] = [];
    const byExcelRow = new Map<number, IndexedRow>();

    table.rows.forEach((row, rowIndex) => {
      const section = currentSection;
      const texts = row.cells.map((cell) => cell.text);
      if (isWorkbookSectionRow(texts)) currentSection = texts[0];
      const frame = [table.caption, section].filter(Boolean).join("\n");
      const nonEmpty = texts.filter((each) => each !== "").length;
      const hasTyped = row.cells.some((cell) => cell.isTyped);
      const hasFormula = row.cells.some((cell) => cell.isFormula);
      const rowHasDataFigure =
        !row.isHeader && hasNonQualifierFigureInValueCol(row, table.headings);
      const isUnitLabelled = isWorkbookUnitLabelledRow(row, table.headings, hasDataFigures);
      const isCrossSheetFraming =
        isUnitLabelled || (!hasDataFigures && nonEmpty > 0 && nonEmpty <= 2);
      const isOwnSheetFraming =
        row.isHeader ||
        isWorkbookSectionRow(texts) ||
        (row.cells.length > 1 && nonEmpty === 1 && !hasTyped && !hasFormula) ||
        isCrossSheetFraming ||
        (hasDataFigures && nonEmpty > 0 && !rowHasDataFigure);

      const rowItems: IndexedItem[] = [];

      if (!row.isHeader) {
        row.cells.forEach((cell, column) => {
          const colHeading = table.headings[column] ?? "";
          const rowLabel = workbookRowLabel(row.cells, column);
          cell.sentences.forEach((sentence, sentenceIndex) => {
            if (!isWorkbookClaimCell(row.cells, column, sentence.text, colHeading)) return;
            const key = workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text);
            const cellIndexKey = `${sentence.blockId}\u0000${sentenceIndex}`;
            rowItems.push({
              key,
              cellIndexKey,
              sentenceIndex,
              tableIndex,
              rowIndex,
              column,
              sentence,
              cell,
              row,
              table,
              frame,
              rowLabel,
              colHeading,
            });
          });
        });
      }

      const indexedRow: IndexedRow = {
        row,
        tableIndex,
        rowIndex,
        isOwnSheetFraming,
        isCrossSheetFraming,
        liveLine: rowLiveLine(row),
        items: rowItems,
      };
      tableRows.push(indexedRow);

      if (row.excelRow !== null) byExcelRow.set(row.excelRow, indexedRow);
      if (row.sheetPage !== null) {
        const pageKey = String(row.sheetPage);
        tablePages.add(pageKey);
        if (row.excelRow !== null) {
          let byRow = rowsByPage.get(pageKey);
          if (!byRow) {
            byRow = new Map();
            rowsByPage.set(pageKey, byRow);
          }
          byRow.set(row.excelRow, indexedRow);
        }
      }
    });

    const crossSheetFramingText = buildCrossSheetFramingText(
      table,
      sheetPage,
      tableRows,
      byExcelRow,
      storedSheets,
    );
    indexedTables.push({
      tableIndex,
      table,
      sheetPage,
      hasDataFigures,
      rows: tableRows,
      byExcelRow,
      crossSheetFramingText,
    });
  });

  const unimportedCoverParts = storedSheets
    ? Object.entries(storedSheets)
        .filter(([page]) => !tablePages.has(page))
        .map(([page, text]) => ({ sortKey: Number(page), text }))
        .sort((a, b) => a.sortKey - b.sortKey)
    : [];

  return {
    tables: indexedTables,
    storedSheets,
    rowsByPage,
    unimportedCoverParts,
  };
}

function coverTextForTable(prepared: PreparedWorkbook, target: IndexedTable): string {
  const parts: { sortKey: number; text: string }[] = [...prepared.unimportedCoverParts];
  for (const other of prepared.tables) {
    if (other.tableIndex === target.tableIndex) continue;
    if (target.sheetPage !== null && other.sheetPage === target.sheetPage) continue;
    if (other.crossSheetFramingText !== "") {
      parts.push({
        sortKey: other.sheetPage ?? 10_000 + other.tableIndex,
        text: other.crossSheetFramingText,
      });
    }
  }
  parts.sort((a, b) => a.sortKey - b.sortKey);
  return parts.map((each) => each.text).join("\n\n");
}

function buildRowFraming(
  prepared: PreparedWorkbook,
  tableInfo: IndexedTable,
  excludedRow: IndexedRow | null,
  coverText: string,
): string {
  const includeRow = (tracked: IndexedRow): boolean =>
    tracked !== excludedRow && tracked.isOwnSheetFraming;

  const sheetPage = excludedRow?.row.sheetPage ?? tableInfo.sheetPage;
  const pageKey = sheetPage !== null ? String(sheetPage) : null;
  const stored = pageKey !== null ? prepared.storedSheets?.[pageKey] : undefined;
  const byRow = pageKey !== null ? prepared.rowsByPage.get(pageKey) : undefined;

  if (stored !== undefined) {
    const lines: string[] = [];
    const seenRows = new Set<IndexedRow>();
    let skipContinuation = false;
    for (const line of stored.split("\n")) {
      const match = ROW_LINE.exec(line);
      if (match?.[1]) {
        const rowNum = Number(match[1]);
        const tracked = byRow?.get(rowNum);
        if (tracked) {
          seenRows.add(tracked);
          if (includeRow(tracked) && tracked.liveLine !== null) lines.push(tracked.liveLine);
        }
        skipContinuation = true;
      } else if (skipContinuation) {
        if (OMITTED_ROWS_FOOTER.test(line) || line.startsWith('Sheet "')) {
          skipContinuation = false;
          lines.push(line);
        }
      } else {
        lines.push(line);
      }
    }
    for (const tracked of tableInfo.rows) {
      if (!seenRows.has(tracked) && includeRow(tracked) && tracked.liveLine !== null) {
        lines.push(tracked.liveLine);
      }
    }
    return [lines.join("\n"), coverText].filter(Boolean).join("\n\n");
  }

  const liveLines = tableInfo.rows.flatMap((tracked) =>
    includeRow(tracked) && tracked.liveLine !== null ? [tracked.liveLine] : [],
  );
  return [liveLines.join("\n"), coverText].filter(Boolean).join("\n\n");
}

function rowNeighboursFor(item: IndexedItem): string {
  const selfNumeric = isNumericCell(item.cell);
  const headerless = item.table.headings.every((heading) => heading.trim() === "");
  const parts: string[] = [];
  item.row.cells.forEach((each, col) => {
    if (col === item.column || each.text === "") return;
    const heading = item.table.headings[col] ?? "";
    if (!headerless && selfNumeric && isNumericCell(each) && col !== 0) {
      if (!isWorkbookPeriodOrScaleCell(each.text, heading)) return;
    }
    parts.push(`${col}:${heading}=${each.text}`);
  });
  return parts.join(" | ");
}

function computeItemBasis(
  item: IndexedItem,
  framing: string,
): { claim: string; context: string; basisHash: string } {
  const trimmedSentence = item.sentence.text.trim();
  const baseClaim = workbookCellClaim(trimmedSentence, item.rowLabel, item.colHeading);
  const claim = item.cell.cellRef ? `${item.cell.cellRef}: ${baseClaim}` : baseClaim;
  const fullCellText = item.cell.text;
  const cellLine = fullCellText !== trimmedSentence ? `Cell: ${fullCellText}` : "";
  const occLine = item.sentenceIndex > 0 ? `#${item.sentenceIndex}` : "";
  const neighbours = rowNeighboursFor(item);
  const context = [cellLine, occLine, item.frame, neighbours, framing].filter(Boolean).join("\n\n");
  return { claim, context, basisHash: workbookFingerprint(claim, context) };
}

type SkipMatcher = (item: IndexedItem, basisHash: string) => boolean;

/**
 * File-alone single-pass basis resolution (#3920): framing is decided purely from the live
 * tables and rows (never from earlier verdicts or skips), so every item's `basisHash` is a pure
 * function of the workbook's live state.
 */
function resolveFileAlone(
  prepared: PreparedWorkbook,
  isSkippedMatch: SkipMatcher,
): ResolvedWorkbookBasis {
  const items = new Map<string, WorkbookItemBasis>();
  const activeSkippedItems = new Set<string>();
  const validSkipKeys = new Set<string>();

  for (const tableInfo of prepared.tables) {
    const coverText = coverTextForTable(prepared, tableInfo);
    const sharedDataFraming = buildRowFraming(prepared, tableInfo, null, coverText);

    for (const indexedRow of tableInfo.rows) {
      if (indexedRow.items.length === 0) continue;
      const framing = indexedRow.isOwnSheetFraming
        ? buildRowFraming(prepared, tableInfo, indexedRow, coverText)
        : sharedDataFraming;

      for (const item of indexedRow.items) {
        const { claim, context, basisHash } = computeItemBasis(item, framing);
        const skipped = isSkippedMatch(item, basisHash);
        const skipKey = workbookSkipKey(item.sentence.blockId, item.sentenceIndex, basisHash);
        if (skipped) {
          activeSkippedItems.add(item.key);
          validSkipKeys.add(skipKey);
        }
        items.set(item.key, {
          blockId: item.sentence.blockId,
          occurrence: item.sentence.occurrence,
          sentenceIndex: item.sentenceIndex,
          ...(item.cell.cellRef && { cellRef: item.cell.cellRef }),
          claim,
          context,
          basisHash,
          skipped,
          skipKey,
        });
      }
    }
  }

  return {
    items,
    activeSkippedItems,
    validSkipKeys,
    isSkipped: (blockId, occurrence, text) =>
      activeSkippedItems.has(workbookItemKey(blockId, occurrence, text)),
  };
}

/**
 * Evaluates every eligible per-cell workbook item's exact basis given a known set of skipped item
 * keys (`workbookItemKey(blockId, occurrence, text)`). Used during `judgedOutside.land()` and
 * `verifyClaims` to compute exact basis hashes and skip keys for a known skip set.
 */
export function resolveWorkbookBasisWithActiveSkips(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  activeSkippedItems: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  return resolveFileAlone(prepareWorkbook(tables, storedSheets), (item) =>
    activeSkippedItems.has(item.key),
  );
}

/**
 * Resolves every eligible per-cell workbook item's standing basis and active skips in a single
 * file-alone pass (#3920): a skip entry stands iff its stored `basisHash` matches the item's live
 * basis under its row neighbours and file-alone sheet framing.
 */
export function resolveWorkbookBasis(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  skipped: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  const hashesByIndexKey = new Map<string, Set<string>>();
  for (const entry of skipped) {
    const parsed = parseWorkbookSkipKey(entry);
    if (!parsed) continue;
    const indexKey = `${parsed.blockId}\u0000${parsed.sentenceIndex}`;
    let set = hashesByIndexKey.get(indexKey);
    if (!set) {
      set = new Set();
      hashesByIndexKey.set(indexKey, set);
    }
    set.add(parsed.basisHash);
  }
  return resolveFileAlone(
    prepareWorkbook(tables, storedSheets),
    (item, basisHash) => hashesByIndexKey.get(item.cellIndexKey)?.has(basisHash) === true,
  );
}

/**
 * Resolves carried per-cell skips and standing bases for a new version of a workbook (`carryChecks`),
 * matching by `(cellRef, sentenceIndex)` and exact `basisHash` so unchanged framing carries and
 * any changed unit row or Cover/Notes sheet invalidates dependent rows.
 */
export function resolveWorkbookBasisForCarry(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  fromSkippedByCell: ReadonlyMap<string, ReadonlySet<string>>,
): ResolvedWorkbookBasis {
  return resolveFileAlone(prepareWorkbook(tables, storedSheets), (item, basisHash) => {
    if (!item.cell.cellRef) return false;
    const cellKey = `${item.cell.cellRef}\u0000${item.sentenceIndex}`;
    return fromSkippedByCell.get(cellKey)?.has(basisHash) === true;
  });
}

/**
 * Compact hash of a `WorkbookTableInput[]` snapshot so identical hand-out table snapshots can be
 * shared across outside-AI check tasks without duplicating per-task copies (#3920).
 */
export function hashWorkbookTables(tables: readonly WorkbookTableInput[]): string {
  let totalRows = 0;
  let totalCells = 0;
  const tableHashes: string[] = [];
  for (const table of tables) {
    totalRows += table.rows.length;
    const rowHashes: string[] = [];
    for (const row of table.rows) {
      totalCells += row.cells.length;
      const cellParts: string[] = [];
      for (const cell of row.cells) {
        const sentenceParts = cell.sentences
          .map((s) => `${s.blockId}\u0003${s.occurrence}\u0003${s.text}`)
          .join("\u0002");
        cellParts.push(
          `${cell.blockId}\u0004${cell.text}\u0004${cell.isFormula ? 1 : 0}${cell.isTyped ? 1 : 0}\u0004${cell.cellRef ?? ""}\u0004${sentenceParts}`,
        );
      }
      rowHashes.push(
        targetHash(
          `${row.excelRow ?? ""}\u0005${row.sheetPage ?? ""}\u0005${row.isHeader ? 1 : 0}\u0005${cellParts.join("\u0001")}`,
        ),
      );
    }
    tableHashes.push(
      targetHash(
        `${table.caption}\u0006${table.headings.join("\u0005")}\u0006${rowHashes.join("\u0001")}`,
      ),
    );
  }
  return `${tables.length}:${totalRows}:${totalCells}:${targetHash(tableHashes.join("\u0001"))}`;
}

/**
 * Whether any row strictly above a reported workbook item on the same sheet carries NO claim mark
 * in `blocks` (`markedBlockIds`) and changed its live text (or rows were inserted/deleted above)
 * since handout (`handoutTables`) (#3920, PR #3954 concurrent-task guard). Marked data rows above
 * a reported item (e.g. an accepted contradicted figure) do not trigger a spurious refusal.
 */
export function unmarkedRowAboveChanged(
  handoutTables: readonly WorkbookTableInput[],
  liveTables: readonly WorkbookTableInput[],
  reportedItemKeys: readonly string[],
  markedBlockIds: ReadonlySet<string>,
): boolean {
  if (reportedItemKeys.length === 0) return false;
  const reportedSet = new Set(reportedItemKeys);
  const maxRowIndexOf = (tables: readonly WorkbookTableInput[]) => {
    const maxByTable = new Map<number, number>();
    tables.forEach((table, tableIndex) => {
      table.rows.forEach((row, rowIndex) => {
        if (row.isHeader) return;
        for (const cell of row.cells) {
          for (const sentence of cell.sentences) {
            if (
              reportedSet.has(workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text))
            ) {
              const prev = maxByTable.get(tableIndex);
              if (prev === undefined || rowIndex > prev) maxByTable.set(tableIndex, rowIndex);
            }
          }
        }
      });
    });
    return maxByTable;
  };
  const liveMaxByTable = maxRowIndexOf(liveTables);
  const handoutMaxByTable = maxRowIndexOf(handoutTables);

  for (const [tableIndex, maxIdx] of liveMaxByTable) {
    const hTable = handoutTables[tableIndex];
    const lTable = liveTables[tableIndex];
    if (!hTable || !lTable) return true;
    if (handoutMaxByTable.get(tableIndex) !== maxIdx) return true;
    for (let r = 0; r < maxIdx; r++) {
      const hRow = hTable.rows[r];
      const lRow = lTable.rows[r];
      if (!hRow || !lRow) return true;
      const marked = lRow.cells.some(
        (cell) => cell.blockId !== "" && markedBlockIds.has(cell.blockId),
      );
      if (!marked && (rowLiveLine(lRow) ?? "") !== (rowLiveLine(hRow) ?? "")) return true;
    }
  }
  return false;
}

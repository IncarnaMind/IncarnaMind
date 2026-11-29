/**
 * Shared structural rules and unified standing/skip basis for verified workbook tables (#3920):
 * section rows, formula-only rows, row-label lookup, cell eligibility, claim formatting, period/
 * scale qualifier detection, per-cell skip keys, and strictly acyclic top-down sheet framing.
 * Pure, with no Yjs, ProseMirror, Node or Electron imports so core and renderer cannot drift.
 */
import { INLINE_NODE, type SentenceSpan, sentenceSpans } from "./sentences";
import { sha256Base64Url } from "./sha256";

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
  /\b(?:year|yr|period|quarter|month|date|scale|units?|multiplier|currency|ccy|basis|status|factor)\b|(?:年度|年份|期间|季度|月份|日期|单位|币种|货币|状态|口径|系数|倍数)/iu;

/** Whole-cell framing row label naming units, currency, scale or reporting basis (even beside a typed number like `Scale | 1000`). */
const UNIT_FRAMING_LABEL =
  /^(?:units?|currency|ccy|scale|multiplier|basis|denomination|denominated(?:\s+in)?|reporting\s+(?:currency|units?)|amounts?\s+in|figures?\s+in|单位|币种|货币|货币单位|金额单位|量纲|口径|计数单位)(?:\s*[:：])?$/iu;

const ROW_LINE = /^Row (\d+): /;
const OMITTED_ROWS_FOOTER = /^… \(\d+ more rows omitted\)$/;
const CELL_SKIP_KEY = /^cell:(.+):(\d+):([A-Za-z0-9_-]{22})$/;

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
 * positional sentence index within that cell (`0, 1, 2, ...`), and the item's exact 22-char
 * `basisHash` so editing its row label, unit, header or framing withdraws the skip immediately (#3920).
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

/** Bit-identical to Node `createHash("sha256").update(`${claim}\n\n${context}`).digest("base64url").slice(0, 22)`. */
export const workbookFingerprint = (claim: string, context: string): string =>
  sha256Base64Url(`${claim}\n\n${context}`, 22);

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
  /** Item keys (`workbookItemKey`) whose skips stand in the top-down DAG. */
  activeSkippedItems: ReadonlySet<string>;
  /** Exact `workbookSkipKey(...)` strings valid in the top-down DAG. */
  validSkipKeys: ReadonlySet<string>;
  /** Whether the sentence is skipped in the resolved DAG. */
  isSkipped(blockId: string, occurrence: number, text: string): boolean;
  /** Whether the sentence was excluded from `verification.claims` by in-app claim sorting (`findClaims`). */
  isExcluded(blockId: string, occurrence: number, text: string): boolean;
}

const isNumericCell = (cell: WorkbookRowCell): boolean =>
  cell.isTyped || cell.isFormula || isWorkbookTextFigure(cell.text);

const leftmostTextOf = (row: WorkbookRowInput): string => {
  for (const cell of row.cells) {
    if (cell.text !== "") return cell.text;
  }
  return "";
};

const rowOrderKey = (row: WorkbookRowInput, rowIndex: number): number => row.excelRow ?? rowIndex;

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
  orderKey: number;
  isBaseFraming: boolean;
  /**
   * Non-base framing row that applies strictly top-down (`other.orderKey < r.orderKey`) even when
   * its cells are marked `supported` rather than skipped (#530): a text-only row on a numeric sheet
   * (`Units | £ thousands`) or a row whose leftmost cell names a unit/scale/currency (`Scale | 1000`).
   */
  isTopDownStaticFraming: boolean;
  /** Multi-cell row whose eligible cells were all excluded by `findClaims` (`verification.claims !== null`). */
  isAllExcluded: boolean;
  liveLine: string | null;
  items: IndexedItem[];
  eligibleKeys: string[];
  cellEligibleKeys: Map<number, string[]>;
}

interface IndexedTable {
  tableIndex: number;
  table: WorkbookTableInput;
  sheetPage: number | null;
  maxCols: number;
  hasNumeric: boolean;
  /** Multi-row 1-column text-only cover/notes sheet (`0` typed numbers, `0` formulas, `<= 1` column). */
  isStaticCoverTable: boolean;
  orderedRows: IndexedRow[];
  byExcelRow: Map<number, IndexedRow>;
  /** Full live sheet text used when this table serves as cover/notes framing for other sheets. */
  liveText: string;
}

interface PreparedWorkbook {
  tables: IndexedTable[];
  storedSheets: Readonly<Record<string, string>> | undefined;
  claimedItems: ReadonlySet<string> | undefined;
  rowsByPage: Map<string, Map<number, IndexedRow>>;
  unimportedCoverParts: { sortKey: number; text: string }[];
}

function buildTableLiveText(
  table: WorkbookTableInput,
  sheetPage: number | null,
  orderedRows: readonly IndexedRow[],
  byExcelRow: ReadonlyMap<number, IndexedRow>,
  storedSheets: Readonly<Record<string, string>> | undefined,
): string {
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
          if (tracked.liveLine !== null) lines.push(tracked.liveLine);
          skipContinuation = true;
        } else {
          lines.push(line);
          skipContinuation = false;
        }
      } else if (skipContinuation) {
        if (OMITTED_ROWS_FOOTER.test(line) || line.startsWith('Sheet "')) {
          skipContinuation = false;
          lines.push(line);
        }
      } else {
        lines.push(line);
      }
    }
    for (const tracked of orderedRows) {
      if (
        tracked.row.excelRow !== null &&
        !seenExcelRows.has(tracked.row.excelRow) &&
        tracked.liveLine !== null
      ) {
        lines.push(tracked.liveLine);
      }
    }
    return lines.join("\n");
  }
  const body = orderedRows.flatMap((each) => (each.liveLine !== null ? [each.liveLine] : []));
  return [table.caption, ...body].filter(Boolean).join("\n");
}

function prepareWorkbook(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  claimedItems?: ReadonlySet<string>,
): PreparedWorkbook {
  const indexedTables: IndexedTable[] = [];
  const rowsByPage = new Map<string, Map<number, IndexedRow>>();
  const tablePages = new Set<string>();

  tables.forEach((table, tableIndex) => {
    let currentSection: string | undefined;
    let sheetPage: number | null = null;
    let maxCols = 0;
    let hasNumeric = false;
    for (const row of table.rows) {
      if (row.cells.length > maxCols) maxCols = row.cells.length;
      if (sheetPage === null && row.sheetPage !== null) sheetPage = row.sheetPage;
      if (!row.isHeader && row.cells.some((cell) => isNumericCell(cell))) hasNumeric = true;
    }
    const isStaticCoverTable = !hasNumeric && maxCols <= 1;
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
      const rowHasNumeric = row.cells.some((cell) => isNumericCell(cell));
      const isBaseFraming =
        row.isHeader ||
        isWorkbookSectionRow(texts) ||
        (row.cells.length > 1 && nonEmpty === 1 && !hasTyped && !hasFormula);
      const isTopDownStaticFraming =
        !isBaseFraming &&
        nonEmpty > 0 &&
        ((hasNumeric && !rowHasNumeric) || UNIT_FRAMING_LABEL.test(leftmostTextOf(row)));

      const rowItems: IndexedItem[] = [];
      const eligibleKeys: string[] = [];
      const cellEligibleKeys = new Map<number, string[]>();

      if (!row.isHeader) {
        row.cells.forEach((cell, column) => {
          const colHeading = table.headings[column] ?? "";
          const rowLabel = workbookRowLabel(row.cells, column);
          const keysForCell: string[] = [];
          cell.sentences.forEach((sentence, sentenceIndex) => {
            if (!isWorkbookClaimCell(row.cells, column, sentence.text, colHeading)) return;
            const key = workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text);
            const cellIndexKey = `${sentence.blockId}\u0000${sentenceIndex}`;
            eligibleKeys.push(key);
            keysForCell.push(key);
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
          if (keysForCell.length > 0) cellEligibleKeys.set(column, keysForCell);
        });
      }

      const isAllExcluded =
        !isBaseFraming &&
        !isTopDownStaticFraming &&
        claimedItems !== undefined &&
        eligibleKeys.length > 0 &&
        eligibleKeys.every((key) => !claimedItems.has(key));

      const indexedRow: IndexedRow = {
        row,
        tableIndex,
        rowIndex,
        orderKey: rowOrderKey(row, rowIndex),
        isBaseFraming,
        isTopDownStaticFraming,
        isAllExcluded,
        liveLine: rowLiveLine(row),
        items: rowItems,
        eligibleKeys,
        cellEligibleKeys,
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

    const orderedRows = [...tableRows].sort(
      (a, b) => a.orderKey - b.orderKey || a.rowIndex - b.rowIndex,
    );
    const liveText = buildTableLiveText(table, sheetPage, orderedRows, byExcelRow, storedSheets);
    indexedTables.push({
      tableIndex,
      table,
      sheetPage,
      maxCols,
      hasNumeric,
      isStaticCoverTable,
      orderedRows,
      byExcelRow,
      liveText,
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
    claimedItems,
    rowsByPage,
    unimportedCoverParts,
  };
}

function coverTextForTable(
  prepared: PreparedWorkbook,
  target: IndexedTable,
  activeDynamicCoverTables: ReadonlySet<number>,
): string {
  const parts: { sortKey: number; text: string }[] = [...prepared.unimportedCoverParts];
  for (const other of prepared.tables) {
    if (other.tableIndex === target.tableIndex) continue;
    if (target.sheetPage !== null && other.sheetPage === target.sheetPage) continue;
    const include =
      other.isStaticCoverTable ||
      (activeDynamicCoverTables.has(other.tableIndex) &&
        (target.hasNumeric || other.tableIndex < target.tableIndex));
    if (include && other.liveText !== "") {
      parts.push({ sortKey: other.sheetPage ?? 10_000 + other.tableIndex, text: other.liveText });
    }
  }
  parts.sort((a, b) => a.sortKey - b.sortKey);
  return parts.map((each) => each.text).join("\n\n");
}

function buildRowFraming(
  prepared: PreparedWorkbook,
  tableInfo: IndexedTable,
  indexedRow: IndexedRow,
  activeTopDownSet: ReadonlySet<IndexedRow>,
  coverText: string,
): string {
  const includeRow = (tracked: IndexedRow): boolean =>
    tracked !== indexedRow &&
    (tracked.isBaseFraming ||
      (tracked.orderKey < indexedRow.orderKey && activeTopDownSet.has(tracked)));

  const sheetPage = indexedRow.row.sheetPage ?? tableInfo.sheetPage;
  const pageKey = sheetPage !== null ? String(sheetPage) : null;
  const stored = pageKey !== null ? prepared.storedSheets?.[pageKey] : undefined;
  const byRow = pageKey !== null ? prepared.rowsByPage.get(pageKey) : undefined;

  if (stored !== undefined) {
    const lines: string[] = [];
    const seenExcelRows = new Set<number>();
    let skipContinuation = false;
    for (const line of stored.split("\n")) {
      const match = ROW_LINE.exec(line);
      if (match?.[1]) {
        const rowNum = Number(match[1]);
        const tracked = byRow?.get(rowNum);
        if (tracked) {
          seenExcelRows.add(rowNum);
          if (includeRow(tracked) && tracked.liveLine !== null) lines.push(tracked.liveLine);
          skipContinuation = true;
        } else {
          lines.push(line);
          skipContinuation = false;
        }
      } else if (skipContinuation) {
        if (OMITTED_ROWS_FOOTER.test(line) || line.startsWith('Sheet "')) {
          skipContinuation = false;
          lines.push(line);
        }
      } else {
        lines.push(line);
      }
    }
    if (byRow) {
      const extraRows = [...byRow.entries()]
        .filter(
          ([rowNum, tracked]) =>
            !seenExcelRows.has(rowNum) && includeRow(tracked) && tracked.liveLine !== null,
        )
        .sort(([a], [b]) => a - b);
      for (const [, tracked] of extraRows) {
        if (tracked.liveLine !== null) lines.push(tracked.liveLine);
      }
    }
    return [lines.join("\n"), coverText].filter(Boolean).join("\n\n");
  }

  const liveLines = tableInfo.orderedRows.flatMap((tracked) =>
    includeRow(tracked) && tracked.liveLine !== null ? [tracked.liveLine] : [],
  );
  return [liveLines.join("\n"), coverText].filter(Boolean).join("\n\n");
}

function rowNeighboursFor(
  item: IndexedItem,
  indexedRow: IndexedRow,
  activeSkippedItems: ReadonlySet<string>,
): string {
  const selfNumeric = isNumericCell(item.cell);
  const parts: string[] = [];
  item.row.cells.forEach((each, col) => {
    if (col === item.column || each.text === "") return;
    const heading = item.table.headings[col] ?? "";
    if (selfNumeric && isNumericCell(each) && col !== 0) {
      if (!isWorkbookPeriodOrScaleCell(each.text, heading)) {
        const siblingKeys = indexedRow.cellEligibleKeys.get(col);
        const siblingSkipped =
          col < item.column &&
          siblingKeys !== undefined &&
          siblingKeys.length > 0 &&
          siblingKeys.every((key) => activeSkippedItems.has(key));
        if (!siblingSkipped) return;
      }
    }
    parts.push(`${col}:${heading}=${each.text}`);
  });
  return parts.join(" | ");
}

function computeItemBasis(
  item: IndexedItem,
  indexedRow: IndexedRow,
  activeSkippedItems: ReadonlySet<string>,
  framing: string,
): { claim: string; context: string; basisHash: string } {
  const trimmedSentence = item.sentence.text.trim();
  const baseClaim = workbookCellClaim(trimmedSentence, item.rowLabel, item.colHeading);
  const claim = item.cell.cellRef ? `${item.cell.cellRef}: ${baseClaim}` : baseClaim;
  const fullCellText = item.cell.text;
  const cellLine = fullCellText !== trimmedSentence ? `Cell: ${fullCellText}` : "";
  const occLine = item.sentenceIndex > 0 ? `#${item.sentenceIndex}` : "";
  const neighbours = rowNeighboursFor(item, indexedRow, activeSkippedItems);
  const context = [cellLine, occLine, item.frame, neighbours, framing].filter(Boolean).join("\n\n");
  return { claim, context, basisHash: workbookFingerprint(claim, context) };
}

type SkipMatcher = (item: IndexedItem, basisHash: string) => boolean;

/**
 * Single-pass topological DAG resolution (#3920):
 * 1. Text-only tables first (ascending `tableIndex`), then numeric/formula tables — so an
 *    all-skipped 2-col `Notes` sheet feeds `P&L` regardless of tab order without cycles.
 * 2. Within each table, rows in ascending `(excelRow ?? rowIndex)` order — so multi-cell framing
 *    rows (`Units | £ thousands`, `Scale | 1000`, all-skipped rows, `findClaims`-excluded rows)
 *    apply strictly top-down (`other.orderKey < r.orderKey`), eliminating cross-call collapse.
 * 3. Within each row, items in ascending column order — skipped numeric siblings feed left-to-right.
 */
function resolveTopological(
  prepared: PreparedWorkbook,
  isSkippedMatch: SkipMatcher,
): ResolvedWorkbookBasis {
  const topoTables = [...prepared.tables].sort(
    (a, b) => Number(a.hasNumeric) - Number(b.hasNumeric) || a.tableIndex - b.tableIndex,
  );
  const items = new Map<string, WorkbookItemBasis>();
  const activeSkippedItems = new Set<string>();
  const validSkipKeys = new Set<string>();
  const activeDynamicCoverTables = new Set<number>();

  for (const tableInfo of topoTables) {
    const coverText = coverTextForTable(prepared, tableInfo, activeDynamicCoverTables);
    const activeTopDownSet = new Set<IndexedRow>();
    const nonBaseFramingCache = new Map<number, string>();
    let allNonHeaderRowsFraming = true;

    for (const indexedRow of tableInfo.orderedRows) {
      let framing: string;
      if (indexedRow.isBaseFraming) {
        framing = buildRowFraming(prepared, tableInfo, indexedRow, activeTopDownSet, coverText);
      } else {
        const prefixSize = activeTopDownSet.size;
        const cached = nonBaseFramingCache.get(prefixSize);
        if (cached !== undefined) {
          framing = cached;
        } else {
          framing = buildRowFraming(prepared, tableInfo, indexedRow, activeTopDownSet, coverText);
          nonBaseFramingCache.set(prefixSize, framing);
        }
      }

      for (const item of indexedRow.items) {
        const { claim, context, basisHash } = computeItemBasis(
          item,
          indexedRow,
          activeSkippedItems,
          framing,
        );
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

      const rowAllSkipped =
        !indexedRow.isBaseFraming &&
        indexedRow.eligibleKeys.length > 0 &&
        indexedRow.eligibleKeys.every((key) => activeSkippedItems.has(key));
      const rowIsTopDownFraming =
        indexedRow.isTopDownStaticFraming || indexedRow.isAllExcluded || rowAllSkipped;
      if (rowIsTopDownFraming) activeTopDownSet.add(indexedRow);

      if (
        !indexedRow.row.isHeader &&
        indexedRow.eligibleKeys.length > 0 &&
        !indexedRow.isBaseFraming &&
        !rowIsTopDownFraming
      ) {
        allNonHeaderRowsFraming = false;
      }
    }

    if (!tableInfo.hasNumeric && !tableInfo.isStaticCoverTable && allNonHeaderRowsFraming) {
      activeDynamicCoverTables.add(tableInfo.tableIndex);
    }
  }

  const claimedItems = prepared.claimedItems;
  return {
    items,
    activeSkippedItems,
    validSkipKeys,
    isSkipped: (blockId, occurrence, text) =>
      activeSkippedItems.has(workbookItemKey(blockId, occurrence, text)),
    isExcluded: (blockId, occurrence, text) =>
      claimedItems !== undefined && !claimedItems.has(workbookItemKey(blockId, occurrence, text)),
  };
}

/**
 * Evaluates every eligible per-cell workbook item's exact basis given a known set of skipped item
 * keys (`workbookItemKey(blockId, occurrence, text)`). Used during `judgedOutside.land()` to
 * compare hand-out vs live states against the batch's effective skips.
 */
export function resolveWorkbookBasisWithActiveSkips(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  activeSkippedItems: ReadonlySet<string>,
  claimedItems?: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  return resolveTopological(prepareWorkbook(tables, storedSheets, claimedItems), (item) =>
    activeSkippedItems.has(item.key),
  );
}

/**
 * Resolves every eligible per-cell workbook item's standing basis and active skips in a single
 * top-down DAG pass (#3920): a skip entry stands iff its stored 22-char `basisHash` matches the
 * item's live basis under base framing and rows above it.
 */
export function resolveWorkbookBasis(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  skipped: ReadonlySet<string>,
  claimedItems?: ReadonlySet<string>,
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
  return resolveTopological(
    prepareWorkbook(tables, storedSheets, claimedItems),
    (item, basisHash) => hashesByIndexKey.get(item.cellIndexKey)?.has(basisHash) === true,
  );
}

/**
 * Resolves carried per-cell skips and standing bases for a new version of a workbook (`carryChecks`),
 * matching by `(cellRef, sentenceIndex)` and exact 22-char `basisHash` in the same top-down DAG
 * pass so unchanged framing carries and any changed unit row or Cover sheet invalidates dependent rows.
 */
export function resolveWorkbookBasisForCarry(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  fromSkippedByCell: ReadonlyMap<string, ReadonlySet<string>>,
  claimedItems?: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  return resolveTopological(
    prepareWorkbook(tables, storedSheets, claimedItems),
    (item, basisHash) => {
      if (!item.cell.cellRef) return false;
      const cellKey = `${item.cell.cellRef}\u0000${item.sentenceIndex}`;
      return fromSkippedByCell.get(cellKey)?.has(basisHash) === true;
    },
  );
}

/**
 * Whether any row strictly above a reported workbook item on the same sheet carries NO claim mark
 * in `blocks` (`markedBlockIds`) and changed its live text since handout (`handoutTables`) (#3920,
 * PR #3954 concurrent-task guard). Marked data rows above a reported item (e.g. an accepted
 * contradicted figure) do not trigger a spurious refusal.
 */
export function unmarkedRowAboveChanged(
  handoutTables: readonly WorkbookTableInput[],
  liveTables: readonly WorkbookTableInput[],
  reportedItemKeys: readonly string[],
  markedBlockIds: ReadonlySet<string>,
): boolean {
  if (reportedItemKeys.length === 0) return false;
  const reportedSet = new Set(reportedItemKeys);
  const maxOrderByTable = new Map<number, number>();
  liveTables.forEach((table, tableIndex) => {
    table.rows.forEach((row, rowIndex) => {
      if (row.isHeader) return;
      const order = rowOrderKey(row, rowIndex);
      for (const cell of row.cells) {
        for (const sentence of cell.sentences) {
          if (
            reportedSet.has(workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text))
          ) {
            const prev = maxOrderByTable.get(tableIndex);
            if (prev === undefined || order > prev) maxOrderByTable.set(tableIndex, order);
          }
        }
      }
    });
  });

  for (const [tableIndex, maxOrder] of maxOrderByTable) {
    const hTable = handoutTables[tableIndex];
    const lTable = liveTables[tableIndex];
    if (!hTable || !lTable) return true;
    const hRows = new Map<number, string>();
    hTable.rows.forEach((row, rowIndex) => {
      const order = rowOrderKey(row, rowIndex);
      if (order < maxOrder) hRows.set(order, rowLiveLine(row) ?? "");
    });
    const lRows = new Map<number, { line: string; marked: boolean }>();
    lTable.rows.forEach((row, rowIndex) => {
      const order = rowOrderKey(row, rowIndex);
      if (order < maxOrder) {
        lRows.set(order, {
          line: rowLiveLine(row) ?? "",
          marked: row.cells.some((cell) => cell.blockId !== "" && markedBlockIds.has(cell.blockId)),
        });
      }
    });
    for (const [order, hLine] of hRows) {
      const live = lRows.get(order);
      if (!live) return true;
      if (!live.marked && live.line !== hLine) return true;
    }
    for (const [order, live] of lRows) {
      if (!hRows.has(order) && !live.marked) return true;
    }
  }
  return false;
}

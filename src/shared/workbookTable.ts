/**
 * Shared structural rules and unified standing/skip basis for verified workbook tables (#3920):
 * section rows, formula-only rows, row-label lookup, cell eligibility, claim formatting, period/
 * scale qualifier detection, per-cell skip keys, and monotonic greatest-fixed-point sheet framing.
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

const QUALIFIER_COLUMN_HEADING =
  /\b(?:year|yr|period|quarter|month|date|scale|units?|multiplier|currency|ccy|basis|status|factor)\b|(?:年度|年份|期间|季度|月份|日期|单位|币种|货币|状态|口径|系数|倍数)/iu;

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
 */
export function isWorkbookPeriodOrScaleCell(shown: string, colHeading = ""): boolean {
  const trimmed = shown.trim();
  if (trimmed === "") return false;
  if (FOUR_DIGIT_YEAR.test(trimmed) || DATE_OR_PERIOD.test(trimmed)) return true;
  return colHeading !== "" && QUALIFIER_COLUMN_HEADING.test(colHeading);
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
): { blockId: string; occurrence: number; basisHash: string } | null {
  const match = CELL_SKIP_KEY.exec(entry);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { blockId: match[1], occurrence: Number(match[2]), basisHash: match[3] };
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
  /** Item keys (`workbookItemKey`) whose skips stand at the resolved fixed point. */
  activeSkippedItems: ReadonlySet<string>;
  /** Exact `workbookSkipKey(...)` strings valid at the resolved fixed point. */
  validSkipKeys: ReadonlySet<string>;
  /** Whether the sentence is skipped at the resolved fixed point. */
  isSkipped(blockId: string, occurrence: number, text: string): boolean;
}

const isNumericCell = (cell: WorkbookRowCell): boolean =>
  cell.isTyped || cell.isFormula || isWorkbookTextFigure(cell.text);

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
  isBaseFraming: boolean;
  liveLine: string | null;
  eligibleKeys: string[];
  cellEligibleKeys: Map<number, string[]>;
}

interface PreparedWorkbook {
  tables: readonly WorkbookTableInput[];
  storedSheets: Readonly<Record<string, string>> | undefined;
  items: IndexedItem[];
  rows: IndexedRow[];
  rowsByPage: Map<string, Map<number, IndexedRow>>;
  coverText: string;
  tablePages: Set<string>;
}

function rowLiveLine(row: WorkbookRowInput): string | null {
  const texts = row.cells.map((cell) => cell.text);
  while (texts.length > 0 && texts.at(-1) === "") texts.pop();
  if (texts.length === 0) return null;
  return row.excelRow !== null ? `Row ${row.excelRow}: ${texts.join(" | ")}` : texts.join(" | ");
}

function prepareWorkbook(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
): PreparedWorkbook {
  const items: IndexedItem[] = [];
  const rows: IndexedRow[] = [];
  const rowsByPage = new Map<string, Map<number, IndexedRow>>();
  const tablePages = new Set<string>();

  tables.forEach((table, tableIndex) => {
    let currentSection: string | undefined;
    table.rows.forEach((row, rowIndex) => {
      const section = currentSection;
      const texts = row.cells.map((cell) => cell.text);
      if (isWorkbookSectionRow(texts)) currentSection = texts[0];
      const frame = [table.caption, section].filter(Boolean).join("\n");
      const nonEmpty = texts.filter((each) => each !== "").length;
      const hasTyped = row.cells.some((cell) => cell.isTyped);
      const hasFormula = row.cells.some((cell) => cell.isFormula);
      const isBaseFraming =
        row.isHeader ||
        isWorkbookSectionRow(texts) ||
        (row.cells.length > 1 && nonEmpty === 1 && !hasTyped && !hasFormula);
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
            items.push({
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

      const indexedRow: IndexedRow = {
        row,
        tableIndex,
        rowIndex,
        isBaseFraming,
        liveLine: rowLiveLine(row),
        eligibleKeys,
        cellEligibleKeys,
      };
      rows.push(indexedRow);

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
  });

  const coverParts = storedSheets
    ? Object.entries(storedSheets)
        .filter(([page]) => !tablePages.has(page))
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, text]) => text)
    : [];

  return {
    tables,
    storedSheets,
    items,
    rows,
    rowsByPage,
    coverText: coverParts.join("\n\n"),
    tablePages,
  };
}

interface FramingCache {
  activeAllSkippedRows: ReadonlySet<IndexedRow>;
  fullByPage: Map<string, string>;
  excludingByPageRow: Map<string, string>;
  fullByTable: Map<number, string>;
}

function buildPageFraming(
  prepared: PreparedWorkbook,
  pageKey: string,
  excludeExcelRow: number | null,
  activeAllSkippedRows: ReadonlySet<IndexedRow>,
): string {
  const stored = prepared.storedSheets?.[pageKey];
  const byRow = prepared.rowsByPage.get(pageKey);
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
          const include =
            rowNum !== excludeExcelRow &&
            (tracked.isBaseFraming || activeAllSkippedRows.has(tracked));
          if (include && tracked.liveLine !== null) lines.push(tracked.liveLine);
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
            !seenExcelRows.has(rowNum) &&
            rowNum !== excludeExcelRow &&
            (tracked.isBaseFraming || activeAllSkippedRows.has(tracked)) &&
            tracked.liveLine !== null,
        )
        .sort(([a], [b]) => a - b);
      for (const [, tracked] of extraRows) {
        if (tracked.liveLine !== null) lines.push(tracked.liveLine);
      }
    }
    const pageText = lines.join("\n");
    return [pageText, prepared.coverText].filter(Boolean).join("\n\n");
  }
  if (!byRow) return prepared.coverText;
  const liveLines = [...byRow.entries()]
    .filter(
      ([rowNum, tracked]) =>
        rowNum !== excludeExcelRow &&
        (tracked.isBaseFraming || activeAllSkippedRows.has(tracked)) &&
        tracked.liveLine !== null,
    )
    .sort(([a], [b]) => a - b)
    .flatMap(([, tracked]) => (tracked.liveLine !== null ? [tracked.liveLine] : []));
  return [liveLines.join("\n"), prepared.coverText].filter(Boolean).join("\n\n");
}

function framingForItem(
  prepared: PreparedWorkbook,
  item: IndexedItem,
  indexedRow: IndexedRow,
  cache: FramingCache,
): string {
  const isSelfFraming = indexedRow.isBaseFraming || cache.activeAllSkippedRows.has(indexedRow);
  if (item.row.sheetPage !== null) {
    const pageKey = String(item.row.sheetPage);
    if (!isSelfFraming || item.row.excelRow === null) {
      let full = cache.fullByPage.get(pageKey);
      if (full === undefined) {
        full = buildPageFraming(prepared, pageKey, null, cache.activeAllSkippedRows);
        cache.fullByPage.set(pageKey, full);
      }
      return full;
    }
    const exKey = `${pageKey}\u0000${item.row.excelRow}`;
    let excluded = cache.excludingByPageRow.get(exKey);
    if (excluded === undefined) {
      excluded = buildPageFraming(prepared, pageKey, item.row.excelRow, cache.activeAllSkippedRows);
      cache.excludingByPageRow.set(exKey, excluded);
    }
    return excluded;
  }
  // Fallback when no `verification.pages` / `verification.sheets` exists (e.g. unit fixtures).
  const tableRows = prepared.rows.filter((each) => each.tableIndex === item.tableIndex);
  if (!isSelfFraming) {
    let full = cache.fullByTable.get(item.tableIndex);
    if (full === undefined) {
      full = [
        tableRows
          .filter(
            (each) =>
              (each.isBaseFraming || cache.activeAllSkippedRows.has(each)) &&
              each.liveLine !== null,
          )
          .map((each) => each.liveLine)
          .join("\n"),
        prepared.coverText,
      ]
        .filter(Boolean)
        .join("\n\n");
      cache.fullByTable.set(item.tableIndex, full);
    }
    return full;
  }
  return [
    tableRows
      .filter(
        (each) =>
          each !== indexedRow &&
          (each.isBaseFraming || cache.activeAllSkippedRows.has(each)) &&
          each.liveLine !== null,
      )
      .map((each) => each.liveLine)
      .join("\n"),
    prepared.coverText,
  ]
    .filter(Boolean)
    .join("\n\n");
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
      const siblingKeys = indexedRow.cellEligibleKeys.get(col);
      const siblingSkipped =
        siblingKeys !== undefined &&
        siblingKeys.length > 0 &&
        siblingKeys.every((key) => activeSkippedItems.has(key));
      if (!siblingSkipped && !isWorkbookPeriodOrScaleCell(each.text, heading)) return;
    }
    parts.push(`${col}:${heading}=${each.text}`);
  });
  return parts.join(" | ");
}

function computeItemBasis(
  prepared: PreparedWorkbook,
  item: IndexedItem,
  indexedRow: IndexedRow,
  activeSkippedItems: ReadonlySet<string>,
  cache: FramingCache,
): { claim: string; context: string; basisHash: string } {
  const trimmedSentence = item.sentence.text.trim();
  const baseClaim = workbookCellClaim(trimmedSentence, item.rowLabel, item.colHeading);
  const claim = item.cell.cellRef ? `${item.cell.cellRef}: ${baseClaim}` : baseClaim;
  const fullCellText = item.cell.text;
  const cellLine = fullCellText !== trimmedSentence ? `Cell: ${fullCellText}` : "";
  const occLine = item.sentenceIndex > 0 ? `#${item.sentenceIndex}` : "";
  const neighbours = rowNeighboursFor(item, indexedRow, activeSkippedItems);
  const framing = framingForItem(prepared, item, indexedRow, cache);
  const context = [cellLine, occLine, item.frame, neighbours, framing].filter(Boolean).join("\n\n");
  return { claim, context, basisHash: workbookFingerprint(claim, context) };
}

function allSkippedRowsOf(
  rows: readonly IndexedRow[],
  activeSkippedItems: ReadonlySet<string>,
): Set<IndexedRow> {
  const result = new Set<IndexedRow>();
  if (activeSkippedItems.size === 0) return result;
  for (const row of rows) {
    if (row.isBaseFraming || row.eligibleKeys.length === 0) continue;
    if (row.eligibleKeys.every((key) => activeSkippedItems.has(key))) result.add(row);
  }
  return result;
}

function resolveWithActiveSkipsPrepared(
  prepared: PreparedWorkbook,
  activeSkippedItems: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  const rowLookup = new Map<WorkbookRowInput, IndexedRow>();
  for (const indexedRow of prepared.rows) rowLookup.set(indexedRow.row, indexedRow);
  const activeAllSkippedRows = allSkippedRowsOf(prepared.rows, activeSkippedItems);
  const cache: FramingCache = {
    activeAllSkippedRows,
    fullByPage: new Map(),
    excludingByPageRow: new Map(),
    fullByTable: new Map(),
  };
  const items = new Map<string, WorkbookItemBasis>();
  const validSkipKeys = new Set<string>();
  for (const item of prepared.items) {
    const indexedRow = rowLookup.get(item.row);
    if (!indexedRow) continue;
    const { claim, context, basisHash } = computeItemBasis(
      prepared,
      item,
      indexedRow,
      activeSkippedItems,
      cache,
    );
    const skipped = activeSkippedItems.has(item.key);
    const skipKey = workbookSkipKey(item.sentence.blockId, item.sentenceIndex, basisHash);
    if (skipped) validSkipKeys.add(skipKey);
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
  const activeCopy = new Set(activeSkippedItems);
  return {
    items,
    activeSkippedItems: activeCopy,
    validSkipKeys,
    isSkipped: (blockId, occurrence, text) =>
      activeCopy.has(workbookItemKey(blockId, occurrence, text)),
  };
}

/**
 * Evaluates every eligible per-cell workbook item's exact basis given a known set of skipped item
 * keys (`workbookItemKey(blockId, occurrence, text)`), without fixed-point filtering. Used during
 * `judgedOutside.land()` to compare hand-out vs live states against the batch's effective skips.
 */
export function resolveWorkbookBasisWithActiveSkips(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  activeSkippedItems: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  return resolveWithActiveSkipsPrepared(prepareWorkbook(tables, storedSheets), activeSkippedItems);
}

/**
 * Resolves every eligible per-cell workbook item's standing basis and active skips using the
 * monotonic greatest-fixed-point algorithm (#3920): a skip entry stands iff its stored 22-char
 * `basisHash` matches the item's live basis under the converged all-skipped framing rows.
 */
export function resolveWorkbookBasis(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  skipped: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  const prepared = prepareWorkbook(tables, storedSheets);
  const hashesByIndexKey = new Map<string, Set<string>>();
  for (const entry of skipped) {
    const parsed = parseWorkbookSkipKey(entry);
    if (!parsed) continue;
    const indexKey = `${parsed.blockId}\u0000${parsed.occurrence}`;
    let set = hashesByIndexKey.get(indexKey);
    if (!set) {
      set = new Set();
      hashesByIndexKey.set(indexKey, set);
    }
    set.add(parsed.basisHash);
  }
  if (hashesByIndexKey.size === 0) {
    return resolveWithActiveSkipsPrepared(prepared, new Set());
  }
  const rowLookup = new Map<WorkbookRowInput, IndexedRow>();
  for (const indexedRow of prepared.rows) rowLookup.set(indexedRow.row, indexedRow);
  const itemByKey = new Map<string, IndexedItem>();
  let activeSkippedItems = new Set<string>();
  for (const item of prepared.items) {
    itemByKey.set(item.key, item);
    if (hashesByIndexKey.has(item.cellIndexKey)) activeSkippedItems.add(item.key);
  }
  while (activeSkippedItems.size > 0) {
    const activeAllSkippedRows = allSkippedRowsOf(prepared.rows, activeSkippedItems);
    const cache: FramingCache = {
      activeAllSkippedRows,
      fullByPage: new Map(),
      excludingByPageRow: new Map(),
      fullByTable: new Map(),
    };
    const next = new Set<string>();
    for (const key of activeSkippedItems) {
      const item = itemByKey.get(key);
      if (!item) continue;
      const indexedRow = rowLookup.get(item.row);
      if (!indexedRow) continue;
      const { basisHash } = computeItemBasis(prepared, item, indexedRow, activeSkippedItems, cache);
      if (hashesByIndexKey.get(item.cellIndexKey)?.has(basisHash)) next.add(key);
    }
    if (next.size === activeSkippedItems.size) break;
    activeSkippedItems = next;
  }
  return resolveWithActiveSkipsPrepared(prepared, activeSkippedItems);
}

/**
 * Resolves carried per-cell skips and standing bases for a new version of a workbook (`carryChecks`),
 * matching by `(cellRef, sentenceIndex)` and exact 22-char `basisHash` via the same greatest-fixed-point
 * algorithm so unchanged two-cell unit rows carry and changed ones invalidate the whole sheet (#3920).
 */
export function resolveWorkbookBasisForCarry(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  fromSkippedByCell: ReadonlyMap<string, ReadonlySet<string>>,
): ResolvedWorkbookBasis {
  const prepared = prepareWorkbook(tables, storedSheets);
  if (fromSkippedByCell.size === 0) {
    return resolveWithActiveSkipsPrepared(prepared, new Set());
  }
  const rowLookup = new Map<WorkbookRowInput, IndexedRow>();
  for (const indexedRow of prepared.rows) rowLookup.set(indexedRow.row, indexedRow);
  const itemByKey = new Map<string, IndexedItem>();
  const candidateHashes = new Map<string, ReadonlySet<string>>();
  let activeSkippedItems = new Set<string>();
  for (const item of prepared.items) {
    itemByKey.set(item.key, item);
    if (!item.cell.cellRef) continue;
    const cellKey = `${item.cell.cellRef}\u0000${item.sentenceIndex}`;
    const hashes = fromSkippedByCell.get(cellKey);
    if (hashes && hashes.size > 0) {
      candidateHashes.set(item.key, hashes);
      activeSkippedItems.add(item.key);
    }
  }
  while (activeSkippedItems.size > 0) {
    const activeAllSkippedRows = allSkippedRowsOf(prepared.rows, activeSkippedItems);
    const cache: FramingCache = {
      activeAllSkippedRows,
      fullByPage: new Map(),
      excludingByPageRow: new Map(),
      fullByTable: new Map(),
    };
    const next = new Set<string>();
    for (const key of activeSkippedItems) {
      const item = itemByKey.get(key);
      if (!item) continue;
      const indexedRow = rowLookup.get(item.row);
      if (!indexedRow) continue;
      const { basisHash } = computeItemBasis(prepared, item, indexedRow, activeSkippedItems, cache);
      if (candidateHashes.get(key)?.has(basisHash)) next.add(key);
    }
    if (next.size === activeSkippedItems.size) break;
    activeSkippedItems = next;
  }
  return resolveWithActiveSkipsPrepared(prepared, activeSkippedItems);
}

/**
 * Shared structural rules and unified standing/skip basis for verified workbook tables (#3920):
 * section rows, formula-only rows, row-label lookup, cell eligibility, claim formatting, period/
 * scale qualifier detection, per-cell skip keys, and file-alone sheet framing.
 * Pure logic on plain table inputs with no Node or Electron imports so core and renderer cannot drift.
 */
import { holdsFigures } from "./figures";
import { memoized } from "./memo";
import { targetHash } from "./proposals";
import { isClaim } from "./sentences";

export { workbookCellSpans } from "./workbookCellSpans";

/** A letter or digit: a formatted claim with none states nothing to check. */
export const WORKBOOK_WORDS = /[\p{L}\p{N}]/u;

const FOUR_DIGIT_YEAR = /^(?:19|20)\d{2}$/;
const SCALE = "(?:bn|mn|[kKmMbB]|thousand|million|billion|trillion|[万亿]元?)";
const NUMBER_TEXT = new RegExp(
  `^[\\s(-]*[£$€¥]?\\s*-?[\\d,]*\\.?\\d+\\s*[%)]?(?:\\s*${SCALE})?$`,
  "i",
);
const CURRENCY_TEXT = new RegExp(
  `^(?:(?:GBP|USD|EUR|JPY|CNY|RMB|CHF|CAD|AUD|HKD|SGD|INR|NZD|SEK|NOK|DKK|KRW|TWD)\\s*-?[\\d,]+(?:\\.\\d+)?(?:\\s*${SCALE})?|-?[\\d,]+(?:\\.\\d+)?(?:\\s*${SCALE})?\\s*(?:GBP|USD|EUR|JPY|CNY|RMB|CHF|CAD|AUD|HKD|SGD|INR|NZD|SEK|NOK|DKK|KRW|TWD))$`,
  "i",
);
const QUANTITY_TEXT =
  /^-?[\d,]+(?:\.\d+)?\s*(?:days?|weeks?|months?|years?|hours?|minutes?|bps?|tonnes?|tons?|kg|km|miles?|shares?|units?)$/i;

const DATE_OR_PERIOD =
  /^(?:\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|(?:19|20)\d{2}\s*[-/]?\s*(?:Q[1-4]|H[12])|(?:Q[1-4]|H[12])\s*[-/]?\s*(?:19|20)?\d{2}|FY\s*(?:19|20)?\d{2}|(?:19|20)\d{2}年(?:\d{1,2}月)?)$/i;

const NUMBERED_PERIOD_HEADING = /\b(?:year|yr|fy|quarter|qtr|month|mo|period)\s*\d+\b/i;

const QUALIFIER_COLUMN_HEADING =
  /\b(?:year|yr|period|quarter|month|date|scale|multiplier|currency|ccy|basis|status|factor)\b|(?:年度|年份|期间|季度|月份|日期|币种|货币|状态|口径|系数|倍数)/iu;

/**
 * English and Chinese unit, scale, currency or basis label on any cell of a row
 * (standalone label, colon-prefixed cell like `Units: £ thousands` or `单位：万元`, or
 * a unit statement like `Figures are presented in £ thousands`) (#3920).
 */
export const WORKBOOK_UNIT_LABEL =
  /^(?:(?:(?:reporting\s+|monetary\s+|presentation\s+)?(?:units?|currency|ccy|scale(?:\s+factor)?|denomination|multiplier|factor|basis(?:\s+of\s+preparation)?)|(?:金额|货币|计数)?单位|币种|货币|量纲|口径)(?:\s*[:：]|$)|(?:denominated\s+in|(?:all\s+)?(?:amounts?|figures?)(?:\s+are)?(?:\s+(?:presented|reported|stated|expressed))?\s+in)(?:\s|[:：]|$))/iu;

/**
 * Standalone currency or scale symbol/code cell (`£k`, `£m`, `£bn`, `¥k`, `¥m`, `$k`, `$m`, `$bn`,
 * `€k`, `€m`, `%`, `bps`, `千元`, `万元`, `亿元`, `GBP`, `USD`, `EUR`, `CNY`, `RMB`), optionally
 * parenthesised (#3920).
 */
export const WORKBOOK_UNIT_SYMBOL =
  /^[(\s（]*(?:[£$€¥](?:k|m|bn|b)?|%|bps|千元|万元|亿元|GBP|USD|EUR|CNY|RMB)[)\s）]*$/i;

const ROW_LINE = /^Row (\d+): /;
const SHEET_HEADER_NAME = /^Sheet "(.+)"(?: \([A-Z]+\d+:[A-Z]+\d+\))?:$/;
const OMITTED_ROWS_FOOTER = /^… \(\d+ more rows omitted\)$/;
const CELL_SKIP_KEY = /^cell:(.+):(\d+):([0-9a-z]{1,11})((?:\n.*)*)$/;

/** Extracts the sheet name from a `Sheet "Name":` or `Sheet "Name" (A1:B2):` header line. */
export function sheetNameOfHeader(headerLine: string): string | null {
  return SHEET_HEADER_NAME.exec(headerLine)?.[1] ?? null;
}

/** A sheet's name as a cell reference writes it, `PL` or `'My Sheet'`, unquoted. */
function unquotedSheetName(written: string): string {
  return written.length >= 2 && written.startsWith("'") && written.endsWith("'")
    ? written.slice(1, -1).replace(/''/g, "'")
    : written;
}

/** Extracts the unquoted sheet name from a cell reference like `PL!B2` or `'My Sheet'!B2`. */
export function sheetNameOfCellRef(cellRef: string | undefined): string | null {
  if (!cellRef) return null;
  const bang = cellRef.lastIndexOf("!");
  if (bang <= 0) return null;
  return unquotedSheetName(cellRef.slice(0, bang));
}

/** A numbered row's line on `sheet` by the name `report_check`'s `rows` takes: "Budget!8: …" (#3986). */
export function givenRowLine(line: string, sheet: string | null): string {
  const row = sheet === null ? null : ROW_LINE.exec(line);
  return row ? `${sheet}!${row[1]}: ${line.slice(row[0].length)}` : line;
}

/**
 * A figure's row as an agent is given it (#3986): named as `sheets` names it, without the sheet's
 * name above it, which the row's name now says. Its basis keeps the row as it was (`rowText`).
 */
export function rowTextAsGiven(rowText: string, cellRef: string | undefined): string {
  const sheet = sheetNameOfCellRef(cellRef);
  const lines = rowText.split("\n");
  const named = lines[0] === sheet && lines.length > 1 ? lines.slice(1) : lines;
  return named.map((line) => givenRowLine(line, sheet)).join("\n");
}

/** A text cell that clearly states a figure ("GBP 500,000", "USD 1 million", "14 days"), never a bare year heading. */
export function isWorkbookTextFigure(shown: string): boolean {
  const trimmed = shown.trim();
  if (trimmed === "" || FOUR_DIGIT_YEAR.test(trimmed)) return false;
  return NUMBER_TEXT.test(trimmed) || CURRENCY_TEXT.test(trimmed) || QUANTITY_TEXT.test(trimmed);
}

const BARE_GROUPABLE_NUMBER = /^(-?)([1-9]\d{3,})(\.\d+)?$/;

/**
 * A bare numeric cell's figure written with thousands separators ("9917500" → "9,917,500",
 * "-421000" → "-421,000"), or null when the text is not a plain 4+-digit number or is a
 * 4-digit calendar year ("1900"–"2099") (#4038).
 */
export function groupedWorkbookFigure(text: string): string | null {
  const match = BARE_GROUPABLE_NUMBER.exec(text.trim());
  if (!match) return null;
  const sign = match[1] ?? "";
  const digits = match[2] ?? "";
  const fraction = match[3] ?? "";
  if (!sign && !fraction && FOUR_DIGIT_YEAR.test(digits)) return null;
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction}`;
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

/** One cell of a workbook table row as shared rules read it. */
export interface WorkbookRowCell {
  readonly text: string;
  /** Its first paragraph, where it has paragraphs after it: what says whether it holds a figure (#4021). */
  readonly head?: string;
  readonly isFormula: boolean;
  readonly isTyped: boolean;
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

const isWorkbookCell = (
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
 * Whether cell `column` is its row's label (`workbookRowLabel`) for a cell to its right: an item,
 * which carries it in its own claim, or a formula, worked out again and no claim of its own. Where
 * `onlyLabelsItsRow` looks at the words.
 */
export const labelsItsRow = (cells: readonly WorkbookRowCell[], column: number): boolean =>
  rowLabelColumn(cells, cells.length) === column &&
  cells.some((cell, at) => at > column && (cell.isFormula || isWorkbookCell(cells, at)));

/**
 * Whether words would count in no prose table (no figure, and under `isClaim`'s three words), read
 * once while they stay the same: the window reads a Note's marks again after every change.
 */
const labelWordsOnly = memoized(
  20_000,
  (text: string) => text,
  (text: string) => !isClaim(text) && !holdsFigures(text),
);

/**
 * Whether `text` in cell `column` only labels its row: the cell is the row's label for an item or a
 * formula to its right (`labelsItsRow`), and it would not count in a prose table either.
 */
export const onlyLabelsItsRow = (
  cells: readonly WorkbookRowCell[],
  column: number,
  text: string,
): boolean => labelsItsRow(cells, column) && labelWordsOnly(text);

/**
 * Whether cell `column` of `cells` is an eligible per-cell workbook item (#3920):
 * - Section rows emit no items.
 * - Formula-only rows (`isOnlyWorkedOutRow`) skip only their formula cells, keeping non-formula
 *   text cells (e.g. "Approved by the board").
 * - Mixed rows emit every non-empty cell including formulas.
 * - `WORKBOOK_WORDS` is tested on the formatted claim so symbol cells (`✓`, `✗`, `—`, `×`) with a
 *   row label or column heading are emitted.
 * - A cell that only labels its row (`onlyLabelsItsRow`) is no item (#3506).
 */
export const isWorkbookClaimCell = (
  cells: readonly WorkbookRowCell[],
  column: number,
  text?: string,
  colHeading = "",
): boolean =>
  isWorkbookCell(cells, column, text, colHeading) &&
  !onlyLabelsItsRow(cells, column, (text ?? cells[column]?.text ?? "").trim());

function rowLabelColumn(cells: readonly WorkbookRowCell[], column: number): number {
  for (let j = 0; j < column; j++) {
    const cell = cells[j];
    if (cell && cell.text !== "" && !cell.isTyped && !cell.isFormula) return j;
  }
  return -1;
}

/**
 * A workbook cell's row label: the first non-empty text cell (neither typed-in number nor formula)
 * to the left of `column` (`0 <= j < column`), or "" when none sits to its left (#3920).
 */
export const workbookRowLabel = (cells: readonly WorkbookRowCell[], column: number): string =>
  cells[rowLabelColumn(cells, column)]?.text ?? "";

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
 * editing its row label, unit, header or framing withdraws the skip immediately (#3920), or its
 * `workbookReadBy` record so only its own row and the rows it was read by do (#3986).
 */
export const workbookSkipKey = (blockId: string, sentenceIndex: number, basis: string): string =>
  `cell:${blockId}:${sentenceIndex}:${basis}`;

/** A per-cell skip key's parts, with the `basisHash` or the `workbookReadBy` record it was kept by. */
export type WorkbookSkip = { blockId: string; sentenceIndex: number } & (
  | { basisHash: string; readBy?: never }
  | { readBy: string; basisHash?: never }
);

/** Parses a per-cell skip key created by `workbookSkipKey`; null for any other skip entry. */
export function parseWorkbookSkipKey(entry: string): WorkbookSkip | null {
  const match = CELL_SKIP_KEY.exec(entry);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const cell = { blockId: match[1], sentenceIndex: Number(match[2]) };
  return match[4] ? { ...cell, readBy: match[3] + match[4] } : { ...cell, basisHash: match[3] };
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
  readonly blockId: string;
  readonly occurrence: number;
  readonly text: string;
}

export interface WorkbookCellInput extends WorkbookRowCell {
  readonly blockId: string;
  readonly cellRef?: string;
  readonly sentences: readonly WorkbookSentenceInput[];
}

export interface WorkbookRowInput {
  readonly excelRow: number | null;
  readonly sheetPage: number | null;
  readonly isHeader: boolean;
  readonly cells: readonly WorkbookCellInput[];
}

export interface WorkbookTableInput {
  readonly caption: string;
  readonly headings: readonly string[];
  readonly rows: readonly WorkbookRowInput[];
  /** Sheet page fallback when a table has no rows carrying a `sheetPage` (e.g. only inserted rows). */
  readonly sheetPage?: number | null;
}

/** Heading before framing rows omitted by a sheet's general preview (#3974). */
export const WORKBOOK_FRAMING_HEADING = "Rows the figures are read by:";

/** Byte budget matching the 4-part Class 2 commentary cap across cross-sheet framing (#3974). */
export const MAX_CROSS_SHEET_CLASS2_BYTES = 96_000;

/** Row-level UTF-8 byte budget for `rowText` and `rowNeighboursFor` (#3974). */
export const MAX_ROW_UTF8_BYTES = 4_000;
export const ROW_TRUNCATED_MARK = "… [truncated]";
const utf8Encoder = new TextEncoder();

/** UTF-8 byte length of a string (portable across Node and browser). */
export const utf8ByteLength = (text: string): number => utf8Encoder.encode(text).length;

/** Truncates `text` to at most `maxBytes` UTF-8 bytes with a visible mark when cut (#3974). */
export function truncateUtf8Bytes(text: string, maxBytes = MAX_ROW_UTF8_BYTES): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  const markBytes = utf8ByteLength(ROW_TRUNCATED_MARK);
  const budget = Math.max(0, maxBytes - markBytes);
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = text.slice(0, mid);
    if (utf8ByteLength(candidate) <= budget) lo = mid;
    else hi = mid - 1;
  }
  let end = lo;
  if (end > 0) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, Math.max(0, end))}${ROW_TRUNCATED_MARK}`;
}

/**
 * Selects the canonical first `maxBytes` UTF-8 bytes of Class 2 commentary lines across all sheets
 * in sheet order, stopping immediately on the first line that exceeds the cap so a shorter later
 * sheet never slips past an earlier capped sheet (#3974).
 */
export function selectCanonicalClass2Prefix(
  sheets: readonly { class2Lines: readonly string[] }[],
  maxBytes = MAX_CROSS_SHEET_CLASS2_BYTES,
): { included: string[][]; omitted: string[][] } {
  let usedBytes = 0;
  let capped = false;
  const included: string[][] = [];
  const omitted: string[][] = [];
  for (const sheet of sheets) {
    const inc: string[] = [];
    const omi: string[] = [];
    for (const line of sheet.class2Lines) {
      const cost = utf8ByteLength(line) + 1;
      if (!capped && usedBytes + cost <= maxBytes) {
        usedBytes += cost;
        inc.push(line);
      } else {
        capped = true;
        omi.push(line);
      }
    }
    included.push(inc);
    omitted.push(omi);
  }
  return { included, omitted };
}

export interface ResolvedWorkbookSheet {
  page: string;
  /** Sheet header line (e.g. `Sheet "PL":`). */
  headerLine: string;
  /** Sheet text with bounded general preview plus every framing row (in place or under `WORKBOOK_FRAMING_HEADING`). */
  text: string;
  /** Sheet header plus every resolved framing row for this sheet (used when full previews exceed the Tool result bound). */
  framingText: string;
  /** Exact resolved framing lines for this sheet, in order. */
  framingLines: readonly string[];
  /** Class 1 framing lines (header, preamble, unit-labelled rows): always given whole (#3974). */
  class1Lines: readonly string[];
  /** Class 2 framing lines (other text-only commentary rows): subject to the 4-part cap (#3974). */
  class2Lines: readonly string[];
  /** Its rows of each kind a report's `rows` reads (`rowKindsIn`, #3986). */
  rowKinds: WorkbookRowKinds;
}

/** A workbook's rows by what a report's `rows` makes of them (#3986), by "Sheet!row" in sheet order. */
export interface WorkbookRowKinds {
  /** Rows that hold no figure: `rows` says which figures each applies to. */
  withoutFigures: readonly string[];
  /**
   * Column headings and framing rows with a figure in them, such as a scale factor beside its
   * label: no report answers for them, and each applies to every figure, as before rows were asked.
   */
  framingEveryFigure: readonly string[];
  /** Rows that hold a figure: the only rows a list in `rows` may name. */
  withFigures: readonly string[];
  /** Cells that hold a figure, by "Sheet!B4": a list in `rows` may name a figure by its cell. */
  figureCells: readonly string[];
  /**
   * Every other line that frames the figures: those of the sheets that are no numbered row of the
   * file (a row added in the Note, a sheet's heading line), a row without figures that a row added
   * in the Note reads like, and the framing rows of a table on no sheet. No report can name them,
   * so each applies to every figure, as before rows were asked; a row added in the Note with a
   * figure in it frames nothing, as before.
   */
  unnamed: readonly string[];
  /**
   * Lines that read like a numbered row of the file but that no report can name, which `sheets`
   * shows as they are: rows added in the Note, and a row of the file one of them reads like.
   */
  asTyped: readonly string[];
}

export interface WorkbookItemBasis {
  blockId: string;
  /** Per-text occurrence within the cell (matches `SelectedSentence.occurrence`). */
  occurrence: number;
  /** Positional sentence index within the cell (`0, 1, 2, ...`, used in `skipKey` and `carryChecks`). */
  sentenceIndex: number;
  cellRef?: string;
  /** The cell's own row with its column headings and values, matching `rowNeighboursFor` (#3974). */
  rowText: string;
  claim: string;
  context: string;
  basisHash: string;
  skipped: boolean;
  skipKey: string;
  /** What it is judged by but the numbers of its rows: the same where a row was put in above (#4972). */
  readsAs(): string;
}

export interface ResolvedWorkbookBasis {
  /** Basis for every eligible per-cell workbook sentence, keyed by `workbookItemKey(blockId, occurrence, text)`. */
  items: ReadonlyMap<string, WorkbookItemBasis>;
  /** Each numbered row of the sheets as `sheets` gives them, by "Sheet!row" (#3986). */
  sheetRows(): ReadonlyMap<string, string>;
  /** The rows of every sheet by what a report's `rows` makes of them (#3986). */
  rowKinds(): WorkbookRowKinds;
  /** Item keys (`workbookItemKey`) whose skips stand under the file-alone single-pass resolver. */
  activeSkippedItems: ReadonlySet<string>;
  /** Exact `workbookSkipKey(...)` strings valid under the file-alone single-pass resolver. */
  validSkipKeys: ReadonlySet<string>;
  /** Whether the sentence is skipped under the resolved file-alone basis. */
  isSkipped(blockId: string, occurrence: number, text: string): boolean;
}

const isNumericCell = (cell: WorkbookRowCell): boolean =>
  cell.isTyped || cell.isFormula || isWorkbookTextFigure(cell.head ?? cell.text);

const hasNonQualifierFigureInValueCol = (
  row: { cells: readonly WorkbookRowCell[] },
  headings: readonly string[],
): boolean =>
  row.cells.some(
    (cell, col) =>
      col > 0 &&
      isNumericCell(cell) &&
      !isWorkbookPeriodOrScaleCell(cell.head ?? cell.text, headings[col] ?? ""),
  );

/**
 * Whether a workbook row states units, currency, scale or reporting basis (#3920):
 * - ANY cell matches `WORKBOOK_UNIT_LABEL` (EN/ZH label, `单位：万元`, `Presentation currency`,
 *   `Figures are presented in …`), figures or not, OR
 * - ANY cell holds a standalone `WORKBOOK_UNIT_SYMBOL` (`£k`, `¥m`, `%`, `万元`, `GBP`, …) on a
 *   row with no non-qualifier figure in `col > 0` (so inline per-row `Unit` columns beside
 *   numeric figures like `Operating profit | 45 | 48 | £k` stay row-local).
 */
export function isWorkbookUnitLabelledRow(
  row: { cells: readonly WorkbookRowCell[] },
  headings: readonly string[] = [],
): boolean {
  if (row.cells.some((cell) => cell.text !== "" && WORKBOOK_UNIT_LABEL.test(cell.text))) {
    return true;
  }
  if (!hasNonQualifierFigureInValueCol(row, headings)) {
    return row.cells.some((cell) => cell.text !== "" && WORKBOOK_UNIT_SYMBOL.test(cell.text));
  }
  return false;
}

/**
 * Structural Class 1 framing rows (always given whole, never capped): preamble rows above a
 * table's header and header rows only. Unit-label word lists are used ONLY for ordering priority
 * inside Class 2, never to exempt rows from the cap (#3974).
 */
export function isWorkbookClass1FramingRow(
  row: { isHeader: boolean; cells: readonly WorkbookRowCell[] },
  _headings: readonly string[] = [],
  isPreamble = false,
): boolean {
  if (!row.cells.some((cell) => cell.text !== "")) return false;
  return isPreamble || row.isHeader;
}

/**
 * Whether a workbook row frames its sheet's and other sheets' figures (#3920, #3950, #3974):
 * structural Class 1 (preamble, header), unit-labelled row, or non-empty text-only commentary
 * with no non-qualifier numeric figure in `col > 0`.
 */
export function isWorkbookFramingRow(
  row: { isHeader: boolean; cells: readonly WorkbookRowCell[] },
  headings: readonly string[] = [],
  isPreamble = false,
): boolean {
  if (isWorkbookClass1FramingRow(row, headings, isPreamble)) return true;
  if (isWorkbookUnitLabelledRow(row, headings)) return true;
  if (!row.cells.some((cell) => cell.text !== "")) return false;
  return !hasNonQualifierFigureInValueCol(row, headings);
}

/** Sheet page keys imported into the Note (`verification.pages`), distinguishing deleted tables from unimported sheets. */
export const importedSheetPages = (
  pages: Readonly<Record<string, number>> | undefined,
): ReadonlySet<string> | undefined =>
  pages ? new Set(Object.values(pages).map(String)) : undefined;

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
  /** Frames every other row on its own sheet and every row on every other sheet (#3920). */
  isFramingRow: boolean;
  /** Structural Class 1 framing (header, preamble): always given whole (#3974). */
  isClass1FramingRow: boolean;
  /** Ordering priority within Class 2: unit-labelled rows are handed out before other commentary (#3974). */
  isUnitPriorityRow: boolean;
  liveLine: string | null;
  items: IndexedItem[];
}

interface IndexedTable {
  tableIndex: number;
  table: WorkbookTableInput;
  sheetPage: number | null;
  rows: IndexedRow[];
  byExcelRow: Map<number, IndexedRow>;
  /** Framing lines from this table for every other sheet (#3920). */
  crossSheetFramingText: string;
}

interface PreparedWorkbook {
  tables: IndexedTable[];
  storedSheets: Readonly<Record<string, string>> | undefined;
  rowsByPage: Map<string, Map<number, IndexedRow>>;
  tablesByPage: Map<string, IndexedTable[]>;
  unimportedCoverParts: { sortKey: number; text: string }[];
}

function collectFramingLines(
  stored: string | undefined,
  rows: readonly IndexedRow[],
  byRow: ReadonlyMap<number, IndexedRow> | undefined,
  excludedRow: IndexedRow | null,
  includeFooter: boolean,
): { lines: string[]; framingLines: string[] } {
  const includeRow = (tracked: IndexedRow): boolean =>
    tracked !== excludedRow && tracked.isFramingRow && tracked.liveLine !== null;

  if (stored !== undefined) {
    const lines: string[] = [];
    const framingLines: string[] = [];
    const seenRows = new Set<IndexedRow>();
    let skipContinuation = false;
    for (const line of stored.split("\n")) {
      const match = ROW_LINE.exec(line);
      if (match?.[1]) {
        const rowNum = Number(match[1]);
        const tracked = byRow?.get(rowNum);
        if (tracked) {
          seenRows.add(tracked);
          if (includeRow(tracked) && tracked.liveLine !== null) {
            lines.push(tracked.liveLine);
            framingLines.push(tracked.liveLine);
          }
        }
        skipContinuation = true;
      } else if (skipContinuation) {
        if (OMITTED_ROWS_FOOTER.test(line)) {
          skipContinuation = false;
          if (includeFooter) lines.push(line);
        } else if (line.startsWith('Sheet "')) {
          skipContinuation = false;
          lines.push(line);
        }
      } else if (!OMITTED_ROWS_FOOTER.test(line) || includeFooter) {
        lines.push(line);
      }
    }
    for (const tracked of rows) {
      if (!seenRows.has(tracked) && includeRow(tracked) && tracked.liveLine !== null) {
        lines.push(tracked.liveLine);
        framingLines.push(tracked.liveLine);
      }
    }
    return { lines, framingLines };
  }

  const framingLines = rows.flatMap((tracked) =>
    includeRow(tracked) && tracked.liveLine !== null ? [tracked.liveLine] : [],
  );
  return { lines: framingLines, framingLines };
}

function buildCrossSheetFramingText(
  table: WorkbookTableInput,
  sheetPage: number | null,
  tableRows: readonly IndexedRow[],
  byExcelRow: ReadonlyMap<number, IndexedRow>,
  storedSheets: Readonly<Record<string, string>> | undefined,
): string {
  const hasFraming = tableRows.some((row) => row.isFramingRow && row.liveLine !== null);
  if (!hasFraming) return "";
  const pageKey = sheetPage !== null ? String(sheetPage) : null;
  const stored = pageKey !== null ? storedSheets?.[pageKey] : undefined;
  const { lines } = collectFramingLines(stored, tableRows, byExcelRow, null, true);
  if (stored !== undefined) return lines.join("\n");
  return [table.caption, ...lines].filter(Boolean).join("\n");
}

function prepareWorkbook(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  importedPages?: ReadonlySet<string>,
): PreparedWorkbook {
  const indexedTables: IndexedTable[] = [];
  const rowsByPage = new Map<string, Map<number, IndexedRow>>();
  const tablesByPage = new Map<string, IndexedTable[]>();
  const tablePages = new Set<string>();

  tables.forEach((table, tableIndex) => {
    let currentSection: string | undefined;
    let sheetPage: number | null = table.sheetPage ?? null;
    for (const row of table.rows) {
      if (row.sheetPage !== null) {
        sheetPage = row.sheetPage;
        break;
      }
    }
    const tableRows: IndexedRow[] = [];
    const byExcelRow = new Map<number, IndexedRow>();
    const headerRowIndex = table.rows.findIndex((row) => row.isHeader);

    table.rows.forEach((row, rowIndex) => {
      const section = currentSection;
      const texts = row.cells.map((cell) => cell.text);
      if (isWorkbookSectionRow(texts)) currentSection = texts[0];
      const frame = [table.caption, section].filter(Boolean).join("\n");
      const isPreamble = headerRowIndex > 0 && rowIndex < headerRowIndex;
      const isClass1FramingRow = isWorkbookClass1FramingRow(row, table.headings, isPreamble);
      const isUnitPriorityRow =
        !isClass1FramingRow && isWorkbookUnitLabelledRow(row, table.headings);
      const isFramingRow =
        isClass1FramingRow || isUnitPriorityRow || isWorkbookFramingRow(row, table.headings, false);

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
        isFramingRow,
        isClass1FramingRow,
        isUnitPriorityRow,
        liveLine: rowLiveLine(row),
        items: rowItems,
      };
      tableRows.push(indexedRow);

      if (row.excelRow !== null) byExcelRow.set(row.excelRow, indexedRow);
      const rowPage = row.sheetPage ?? sheetPage;
      if (rowPage !== null) {
        const pageKey = String(rowPage);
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
    const indexedTable: IndexedTable = {
      tableIndex,
      table,
      sheetPage,
      rows: tableRows,
      byExcelRow,
      crossSheetFramingText,
    };
    indexedTables.push(indexedTable);
    if (sheetPage !== null) {
      const pageKey = String(sheetPage);
      tablePages.add(pageKey);
      const list = tablesByPage.get(pageKey);
      if (list) list.push(indexedTable);
      else tablesByPage.set(pageKey, [indexedTable]);
    }
  });

  const unimportedCoverParts = storedSheets
    ? Object.entries(storedSheets)
        .filter(([page]) => !tablePages.has(page) && !(importedPages?.has(page) ?? false))
        .map(([page, text]) => ({ sortKey: Number(page), text }))
        .sort((a, b) => a.sortKey - b.sortKey)
    : [];

  return {
    tables: indexedTables,
    storedSheets,
    rowsByPage,
    tablesByPage,
    unimportedCoverParts,
  };
}

function partitionFramingLines(
  framingLines: readonly string[],
  class1Set: ReadonlySet<string>,
  unitPrioritySet: ReadonlySet<string>,
): { class1Lines: string[]; class2Lines: string[] } {
  const class1Lines: string[] = [];
  const unitPriorityLines: string[] = [];
  const otherClass2Lines: string[] = [];
  for (const line of framingLines) {
    if (class1Set.has(line)) class1Lines.push(line);
    else if (unitPrioritySet.has(line)) unitPriorityLines.push(line);
    else otherClass2Lines.push(line);
  }
  return { class1Lines, class2Lines: [...unitPriorityLines, ...otherClass2Lines] };
}

function classifyUnimportedSheet(storedText: string): {
  headerLine: string;
  framingLines: string[];
  class1Lines: string[];
  class2Lines: string[];
} {
  const rawLines = storedText.split("\n");
  const headerLine = rawLines.find((line) => line.startsWith('Sheet "')) ?? "";
  const framingLines: string[] = [];
  const class1Lines: string[] = [];
  const unitPriorityLines: string[] = [];
  const otherClass2Lines: string[] = [];
  let seenRow = false;
  for (const line of rawLines) {
    if (
      line === "" ||
      line.startsWith('Sheet "') ||
      OMITTED_ROWS_FOOTER.test(line) ||
      line === WORKBOOK_FRAMING_HEADING
    ) {
      continue;
    }
    framingLines.push(line);
    const body = line.replace(ROW_LINE, "");
    const cells: WorkbookRowCell[] = body
      .split(" | ")
      .map((text) => ({ text: text.trim(), isFormula: false, isTyped: false }));
    const isFirstRow = !seenRow;
    seenRow = true;
    if (isFirstRow) {
      class1Lines.push(line);
    } else if (isWorkbookUnitLabelledRow({ cells })) {
      unitPriorityLines.push(line);
    } else {
      otherClass2Lines.push(line);
    }
  }
  return {
    headerLine,
    framingLines,
    class1Lines,
    class2Lines: [...unitPriorityLines, ...otherClass2Lines],
  };
}

function coverTextForTable(prepared: PreparedWorkbook, target: IndexedTable): string {
  const sheets: {
    sortKey: number;
    headerLine: string;
    class1Lines: string[];
    class2Lines: string[];
    isTarget: boolean;
  }[] = [];

  for (const part of prepared.unimportedCoverParts) {
    const classified = classifyUnimportedSheet(part.text);
    sheets.push({
      sortKey: part.sortKey,
      headerLine: classified.headerLine,
      class1Lines: classified.class1Lines,
      class2Lines: classified.class2Lines,
      isTarget: false,
    });
  }

  const emittedPages = new Set<string>();
  for (const other of prepared.tables) {
    const isTarget =
      other.tableIndex === target.tableIndex ||
      (target.sheetPage !== null && other.sheetPage === target.sheetPage);
    if (other.sheetPage !== null) {
      const pageKey = String(other.sheetPage);
      if (emittedPages.has(pageKey)) continue;
      emittedPages.add(pageKey);
      const pageTables = prepared.tablesByPage.get(pageKey) ?? [other];
      const pageRows = pageTables.flatMap((each) => each.rows);
      if (!pageRows.some((row) => row.isFramingRow && row.liveLine !== null)) continue;
      const stored = prepared.storedSheets?.[pageKey];
      const byRow = prepared.rowsByPage.get(pageKey);
      const { lines, framingLines } = collectFramingLines(stored, pageRows, byRow, null, false);
      const headerLine =
        lines.find((line) => line.startsWith('Sheet "')) ?? pageTables[0]?.table.caption ?? "";
      const class1Set = new Set(
        pageRows.flatMap((row) =>
          row.isClass1FramingRow && row.liveLine !== null ? [row.liveLine] : [],
        ),
      );
      const unitPrioritySet = new Set(
        pageRows.flatMap((row) =>
          row.isUnitPriorityRow && row.liveLine !== null ? [row.liveLine] : [],
        ),
      );
      const { class1Lines, class2Lines } = partitionFramingLines(
        framingLines,
        class1Set,
        unitPrioritySet,
      );
      sheets.push({ sortKey: other.sheetPage, headerLine, class1Lines, class2Lines, isTarget });
    } else if (other.crossSheetFramingText !== "") {
      const class1Lines: string[] = [];
      const unitPriorityLines: string[] = [];
      const otherClass2Lines: string[] = [];
      for (const row of other.rows) {
        if (!row.isFramingRow || row.liveLine === null) continue;
        if (row.isClass1FramingRow) class1Lines.push(row.liveLine);
        else if (row.isUnitPriorityRow) unitPriorityLines.push(row.liveLine);
        else otherClass2Lines.push(row.liveLine);
      }
      sheets.push({
        sortKey: 10_000 + other.tableIndex,
        headerLine: other.table.caption,
        class1Lines,
        class2Lines: [...unitPriorityLines, ...otherClass2Lines],
        isTarget,
      });
    }
  }

  sheets.sort((a, b) => a.sortKey - b.sortKey);
  // Canonical UTF-8-byte prefix across ALL workbook Class 2 (shared with `buildSheetFramingPlan`),
  // so `basis(S)` is independent of batching and omitted rows are in NEITHER basis NOR sent (#3974).
  const { included } = selectCanonicalClass2Prefix(sheets);
  const parts: string[] = [];
  sheets.forEach((sheet, idx) => {
    if (sheet.isTarget) return;
    const body = [...sheet.class1Lines, ...(included[idx] ?? [])];
    if (body.length > 0) {
      parts.push([sheet.headerLine, ...body].filter(Boolean).join("\n"));
    }
  });
  return parts.join("\n\n");
}

function buildRowFraming(
  prepared: PreparedWorkbook,
  tableInfo: IndexedTable,
  excludedRow: IndexedRow | null,
  coverText: string,
): string {
  const sheetPage = excludedRow?.row.sheetPage ?? tableInfo.sheetPage;
  const pageKey = sheetPage !== null ? String(sheetPage) : null;
  const stored = pageKey !== null ? prepared.storedSheets?.[pageKey] : undefined;
  const byRow = pageKey !== null ? prepared.rowsByPage.get(pageKey) : undefined;
  const pageTables = pageKey !== null ? prepared.tablesByPage.get(pageKey) : undefined;
  const pageRows =
    pageTables && pageTables.length > 1 ? pageTables.flatMap((each) => each.rows) : tableInfo.rows;
  const { lines } = collectFramingLines(stored, pageRows, byRow, excludedRow, true);
  return [lines.join("\n"), coverText].filter(Boolean).join("\n\n");
}

export type WorkbookSheetFraming = Pick<
  ResolvedWorkbookSheet,
  "headerLine" | "class1Lines" | "class2Lines"
> & {
  /** Its rows that hold no figure, which the line above a check's sheets names (#3986). */
  rowsWithoutFigures: readonly string[];
  /** Whether it holds a figure, so "all" on one of its rows is its own figures. */
  holdsFigures: boolean;
  /** Its lines that `sheets` shows as they are (`WorkbookRowKinds.asTyped`). */
  asTyped: readonly string[];
};

/**
 * Resolves each sheet's live text and framing rows from the same `prepareWorkbook` pass used by
 * `resolveWorkbookBasis*` (#3974):
 * - Preserves unimported cover/notes sheets verbatim and omits deleted imported tables.
 * - Patches rows inside the stored preview, drops deleted imported rows, and inserts TipTap rows.
 * - Appends every framing row omitted by the preview cap under `WORKBOOK_FRAMING_HEADING` so the
 *   general preview stays bounded while every framing row reaches the AI.
 */
export function resolveWorkbookSheets(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  importedPages?: ReadonlySet<string>,
): Record<string, ResolvedWorkbookSheet> | undefined {
  if (!storedSheets) return undefined;
  return sheetsOf(
    prepareWorkbook(tables, storedSheets, importedPages),
    storedSheets,
    importedPages,
  );
}

function sheetsOf(
  prepared: PreparedWorkbook,
  storedSheets: Readonly<Record<string, string>>,
  importedPages: ReadonlySet<string> | undefined,
): Record<string, ResolvedWorkbookSheet> {
  const added = addedRowLines(prepared);
  const texts = sheetTextsOf(prepared, storedSheets, importedPages);
  const claimed = rowsReadLikeBy(Object.values(texts), added);
  return Object.fromEntries(
    Object.entries(texts).map(([page, sheet]) => [
      page,
      { ...sheet, rowKinds: rowKindsIn(prepared, page, sheet.text, added, claimed) },
    ]),
  );
}

/**
 * The lines of the rows added in the Note, each with whether it frames the figures. None is a
 * numbered row of the file, even one whose first cell reads "Row 5: …" (#3986). A line break in a
 * cell puts a row over several lines of its sheet's text, each read alone, so each is here.
 */
function addedRowLines(prepared: PreparedWorkbook): Map<string, boolean> {
  const added = new Map<string, boolean>();
  for (const table of prepared.tables) {
    for (const { row, liveLine, isFramingRow } of table.rows) {
      if (row.excelRow !== null || liveLine === null) continue;
      for (const line of liveLine.split("\n")) {
        added.set(line, isFramingRow || added.get(line) === true);
      }
    }
  }
  return added;
}

/**
 * The rows of the file, as "SHEET!ROW", that a row added in the Note reads like: it begins with
 * the row's name, as the file gives it ("Row 8: …" on its sheet) or as `sheets` does ("Budget!8:
 * …"). An agent can't tell the two apart, so neither is a row it answers for (#3986).
 */
function rowsReadLikeBy(
  sheets: readonly { text: string }[],
  added: ReadonlyMap<string, boolean>,
): Set<string> {
  const claimed = new Set<string>();
  for (const { text } of sheets) {
    let sheet: string | null = null;
    for (const line of text.split("\n")) {
      sheet = sheetNameOfHeader(line) ?? sheet;
      if (!added.has(line)) continue;
      const row = ROW_LINE.exec(line)?.[1];
      const head = line.indexOf(": ");
      const named =
        row !== undefined
          ? sheet !== null && `${sheet.toUpperCase()}!${row}`
          : head > 0 && rowNamed(line.slice(0, head), null);
      if (named) claimed.add(named);
    }
  }
  return claimed;
}

/**
 * The rows of one sheet's text by kind (#3986): those that hold no figure (unit lines, notes,
 * headings above the column headings, and every row of a sheet not imported); its column headings
 * and framing rows that hold a figure; every row that holds a figure; and its other lines.
 */
function rowKindsIn(
  prepared: PreparedWorkbook,
  page: string,
  text: string,
  added: ReadonlyMap<string, boolean>,
  claimed: ReadonlySet<string>,
): WorkbookRowKinds {
  const byRow = new Map<number, IndexedRow>();
  for (const table of prepared.tablesByPage.get(page) ?? []) {
    for (const tracked of table.rows) {
      if (tracked.row.excelRow !== null) byRow.set(tracked.row.excelRow, tracked);
    }
  }
  const without = new Set<string>();
  const everyFigure = new Set<string>();
  const withFigures = new Set<string>();
  const figureCells = new Set<string>();
  const unnamed: string[] = [];
  const asTyped: string[] = [];
  let sheet: string | null = null;
  for (const line of text.split("\n")) {
    sheet = sheetNameOfHeader(line) ?? sheet;
    const row = ROW_LINE.exec(line)?.[1];
    const frames = added.get(line);
    if (sheet === null || row === undefined || frames !== undefined) {
      if (frames !== false) unnamed.push(line);
      if (row !== undefined && frames !== undefined) asTyped.push(line);
      continue;
    }
    const name = `${sheet}!${row}`;
    const tracked = byRow.get(Number(row));
    const figures = tracked?.items.filter((item) => isNumericCell(item.cell)) ?? [];
    const figured = figures.length > 0;
    if (!figured && !tracked?.row.isHeader && claimed.has(name.toUpperCase())) {
      unnamed.push(line);
      asTyped.push(line);
      continue;
    }
    if (figured) withFigures.add(name);
    for (const { cell } of figures) if (cell.cellRef) figureCells.add(cell.cellRef);
    if (tracked?.row.isHeader || (figured && tracked?.isFramingRow)) everyFigure.add(name);
    else if (!figured) without.add(name);
  }
  return {
    withoutFigures: [...without],
    framingEveryFigure: [...everyFigure],
    withFigures: [...withFigures],
    figureCells: [...figureCells],
    unnamed,
    asTyped,
  };
}

function sheetTextsOf(
  prepared: PreparedWorkbook,
  storedSheets: Readonly<Record<string, string>>,
  importedPages: ReadonlySet<string> | undefined,
): Record<string, Omit<ResolvedWorkbookSheet, "rowKinds">> {
  const result: Record<string, Omit<ResolvedWorkbookSheet, "rowKinds">> = {};

  for (const [page, storedText] of Object.entries(storedSheets)) {
    const pageTables = prepared.tablesByPage.get(page);
    if (!pageTables || pageTables.length === 0) {
      if (!importedPages?.has(page)) {
        const classified = classifyUnimportedSheet(storedText);
        result[page] = {
          page,
          headerLine: classified.headerLine,
          text: storedText,
          framingText: storedText,
          framingLines: classified.framingLines,
          class1Lines: classified.class1Lines,
          class2Lines: classified.class2Lines,
        };
      }
      continue;
    }

    const byExcelRow = new Map<number, IndexedRow>();
    const leadingInserted: IndexedRow[] = [];
    const insertedAfter = new Map<number, IndexedRow[]>();
    const allRows: IndexedRow[] = [];

    for (const tableInfo of pageTables) {
      let lastExcelRow: number | null = null;
      for (const tracked of tableInfo.rows) {
        allRows.push(tracked);
        if (tracked.row.excelRow !== null) {
          byExcelRow.set(tracked.row.excelRow, tracked);
          lastExcelRow = tracked.row.excelRow;
        } else if (tracked.liveLine !== null) {
          if (lastExcelRow === null) {
            leadingInserted.push(tracked);
          } else {
            const list = insertedAfter.get(lastExcelRow);
            if (list) list.push(tracked);
            else insertedAfter.set(lastExcelRow, [tracked]);
          }
        }
      }
    }

    const lines: string[] = [];
    const emittedRows = new Set<IndexedRow>();
    const emittedAfter = new Set<number>();
    let emittedLeading = false;
    let skipContinuation = false;
    const emitRow = (tracked: IndexedRow) => {
      emittedRows.add(tracked);
      if (tracked.liveLine !== null) lines.push(tracked.liveLine);
    };
    const flushRemainingInserted = () => {
      if (!emittedLeading) {
        emittedLeading = true;
        for (const inserted of leadingInserted) emitRow(inserted);
      }
      for (const [anchor, insertedList] of insertedAfter) {
        if (!emittedAfter.has(anchor)) {
          emittedAfter.add(anchor);
          for (const inserted of insertedList) emitRow(inserted);
        }
      }
    };

    for (const line of storedText.split("\n")) {
      const match = ROW_LINE.exec(line);
      if (match?.[1]) {
        if (!emittedLeading) {
          emittedLeading = true;
          for (const inserted of leadingInserted) emitRow(inserted);
        }
        const rowNum = Number(match[1]);
        const tracked = byExcelRow.get(rowNum);
        if (tracked) {
          emitRow(tracked);
          const insertedList = insertedAfter.get(rowNum);
          if (insertedList) {
            for (const inserted of insertedList) emitRow(inserted);
            emittedAfter.add(rowNum);
          }
        }
        skipContinuation = true;
      } else if (skipContinuation) {
        if (OMITTED_ROWS_FOOTER.test(line)) {
          flushRemainingInserted();
          skipContinuation = false;
          lines.push(line);
        } else if (line.startsWith('Sheet "')) {
          skipContinuation = false;
          lines.push(line);
        }
      } else {
        if (OMITTED_ROWS_FOOTER.test(line)) flushRemainingInserted();
        lines.push(line);
        if (line.startsWith('Sheet "') && !emittedLeading) {
          emittedLeading = true;
          for (const inserted of leadingInserted) emitRow(inserted);
        }
      }
    }
    flushRemainingInserted();

    const extraFraming = allRows.filter(
      (tracked) => tracked.isFramingRow && tracked.liveLine !== null && !emittedRows.has(tracked),
    );
    if (extraFraming.length > 0) {
      if (!lines.includes(WORKBOOK_FRAMING_HEADING)) lines.push(WORKBOOK_FRAMING_HEADING);
      for (const tracked of extraFraming) {
        if (tracked.liveLine !== null) lines.push(tracked.liveLine);
      }
    } else if (lines.at(-1) === WORKBOOK_FRAMING_HEADING) {
      lines.pop();
    }

    const { lines: framingOut, framingLines } = collectFramingLines(
      storedText,
      allRows,
      byExcelRow,
      null,
      false,
    );
    const headerLine =
      framingOut.find((line) => line.startsWith('Sheet "')) ?? storedText.split("\n", 1)[0] ?? "";
    const class1Set = new Set(
      allRows.flatMap((tracked) =>
        tracked.isClass1FramingRow && tracked.liveLine !== null ? [tracked.liveLine] : [],
      ),
    );
    const unitPrioritySet = new Set(
      allRows.flatMap((tracked) =>
        tracked.isUnitPriorityRow && tracked.liveLine !== null ? [tracked.liveLine] : [],
      ),
    );
    const { class1Lines, class2Lines } = partitionFramingLines(
      framingLines,
      class1Set,
      unitPrioritySet,
    );
    result[page] = {
      page,
      headerLine,
      text: lines.join("\n"),
      framingText: framingLines.length > 0 ? framingOut.join("\n") : "",
      framingLines,
      class1Lines,
      class2Lines,
    };
  }

  return result;
}

/** Each sheet's live text with bounded general preview and every framing row (#3974). */
export function liveWorkbookSheets(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  importedPages?: ReadonlySet<string>,
): Record<string, string> | undefined {
  const resolved = resolveWorkbookSheets(tables, storedSheets, importedPages);
  if (!resolved) return undefined;
  return Object.fromEntries(Object.entries(resolved).map(([page, each]) => [page, each.text]));
}

/** Each sheet's resolved framing rows only (for bounded delivery when full previews exceed the Tool result bound). */
export function workbookFramingSheets(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  importedPages?: ReadonlySet<string>,
): Record<string, string> | undefined {
  const resolved = resolveWorkbookSheets(tables, storedSheets, importedPages);
  if (!resolved) return undefined;
  const ordered = Object.entries(resolved).sort(([a], [b]) => Number(a) - Number(b));
  const { included } = selectCanonicalClass2Prefix(ordered.map(([, each]) => each));
  return Object.fromEntries(
    ordered.flatMap(([page, each], idx) => {
      const body = [...each.class1Lines, ...(included[idx] ?? [])];
      if (body.length === 0) return [];
      const text = [each.headerLine, ...body].filter(Boolean).join("\n");
      return text !== "" ? [[page, text]] : [];
    }),
  );
}

/**
 * Each numbered row of a workbook's sheets as `sheets` gives it (#3986), by "Sheet!row" with the
 * sheet's name as its header gives it: the rows an agent can name as what it read a figure by.
 */
function sheetRowsOf(
  sheets: Readonly<Record<string, ResolvedWorkbookSheet>>,
  added: ReadonlyMap<string, boolean>,
): Map<string, string> {
  const rows = new Map<string, string>();
  for (const { text } of Object.values(sheets)) {
    let sheet: string | null = null;
    for (const line of text.split("\n")) {
      sheet = sheetNameOfHeader(line) ?? sheet;
      const row = ROW_LINE.exec(line)?.[1];
      if (sheet !== null && row !== undefined && !added.has(line) && !rows.has(`${sheet}!${row}`)) {
        rows.set(`${sheet}!${row}`, line);
      }
    }
  }
  return rows;
}

const ROW_NAMED = /^\$?[A-Z]{0,3}\$?(\d+)(?::\$?[A-Z]{0,3}\$?(\d+))?$/i;

/** "SHEET!row" for a row an agent named ("Sheet!5", "Sheet!A5", "Sheet!5:5", or 5 on `sheet`). */
function rowNamed(named: unknown, sheet: string | null): string | null {
  const text = typeof named === "number" ? String(named) : typeof named === "string" ? named : "";
  const bang = text.lastIndexOf("!");
  const onSheet = bang >= 0 ? unquotedSheetName(text.slice(0, bang).trim()) : sheet;
  const row = ROW_NAMED.exec(text.slice(bang + 1).trim());
  if (!onSheet || !row?.[1] || (row[2] !== undefined && Number(row[2]) !== Number(row[1]))) {
    return null;
  }
  return `${onSheet.toUpperCase()}!${Number(row[1])}`;
}

const FIGURE_NAMED = /^(?:\$?([A-Z]{1,3}))?\$?(\d+)$/i;

/**
 * "SHEET!row" of the figure an agent named in a list (#3986): by its row ("Sheet!4", or 4 on
 * `sheet`) when the row holds a figure, or by its cell ("Sheet!B4", or "B4" on `sheet`) when the
 * cell holds one. Null for anything else: a label, a cell that holds no figure, a range.
 */
function figureRowNamed(
  named: unknown,
  sheet: string,
  figures: { rows: ReadonlySet<string>; cells: ReadonlySet<string> },
): string | null {
  const text = typeof named === "number" ? String(named) : typeof named === "string" ? named : "";
  const bang = text.lastIndexOf("!");
  const onSheet = (
    bang >= 0 ? unquotedSheetName(text.slice(0, bang).trim()) : sheet
  )?.toUpperCase();
  const parts = FIGURE_NAMED.exec(text.slice(bang + 1).trim());
  if (!onSheet || !parts?.[2]) return null;
  const row = `${onSheet}!${Number(parts[2])}`;
  const column = parts[1]?.toUpperCase();
  if (column === undefined) return figures.rows.has(row) ? row : null;
  return figures.cells.has(`${onSheet}!${column}${Number(parts[2])}`) ? row : null;
}

/** What a report's `rows` says each row without figures applies to (#3986). */
export interface WorkbookRowsApplying {
  /** By row: "all", every figure on its sheet; or the rows of the figures it applies to. */
  rowsApply?: Readonly<Record<string, unknown>>;
}

/**
 * Which figures one row without figures applies to, by a report's answer for it (#3986). The one
 * rule: "all" applies it to the figures on its sheet, and a list to the figures it names, when
 * every entry names a figure by its row or its cell (`figureRowNamed`); any other answer, a row
 * left out among them, applies it to every figure, as before rows were asked, so no answer makes a
 * row apply to nothing: "all" on a sheet with no figure, such as a cover's unit line, too.
 * `unread`: what of a list can't be read, as the report wrote it; `unanswered`: whether the
 * answer is neither "all" nor a list of figures.
 */
function rowAnswer(
  answer: unknown,
  row: string,
  figures: {
    rows: ReadonlySet<string>;
    cells: ReadonlySet<string>;
    sheets: ReadonlySet<string>;
  },
): { applies: (own: string) => boolean; unread: string[]; unanswered: boolean } {
  const sheet = row.slice(0, row.lastIndexOf("!"));
  if (answer === "all") {
    const ofSheet = `${sheet.toUpperCase()}!`;
    return {
      applies: figures.sheets.has(sheet.toUpperCase())
        ? (own) => own.startsWith(ofSheet)
        : () => true,
      unread: [],
      unanswered: false,
    };
  }
  const named = Array.isArray(answer)
    ? answer.map((each) => figureRowNamed(each, sheet, figures))
    : [];
  const unread = Array.isArray(answer)
    ? answer
        .filter((_, i) => named[i] === null)
        .map((each) => (typeof each === "string" ? each : JSON.stringify(each)))
    : [];
  if (Array.isArray(answer) && named.length > 0 && unread.length === 0) {
    return { applies: (own) => named.includes(own), unread, unanswered: false };
  }
  return { applies: () => true, unread, unanswered: answer !== undefined && unread.length === 0 };
}

/**
 * The rows without figures that apply to the per-cell figure in `cellRef`, by what a report's
 * `rows` says of each (`rowAnswer`, #3986). `notGiven`: what of a list can't be read, as the
 * report wrote it; `notListed`: each key that isn't a row without figures; `notAnswered`: each row
 * whose answer is neither "all" nor a list of figures, and each spelling of a row answered more
 * than once. Two answers for one row narrow nothing, so it applies to every figure.
 */
export function workbookRowsApplying({
  withoutFigures,
  withFigures,
  figureCells,
}: WorkbookRowKinds): (
  said: Readonly<Record<string, unknown>>,
  cellRef: string,
) => {
  rows: string[];
  notGiven: string[];
  notListed: string[];
  notAnswered: string[];
} {
  const rows = new Set(withFigures.map((row) => row.toUpperCase()));
  const figures = {
    rows,
    cells: new Set(
      figureCells.map((cell) => {
        const bang = cell.lastIndexOf("!");
        return `${(sheetNameOfCellRef(cell) ?? "").toUpperCase()}!${cell.slice(bang + 1).toUpperCase()}`;
      }),
    ),
    sheets: new Set([...rows].map((row) => row.slice(0, row.lastIndexOf("!")))),
  };
  return (said, cellRef) => {
    const own = rowNamed(cellRef, sheetNameOfCellRef(cellRef));
    const answers = new Map<string, unknown>();
    const spellings = new Map<string, string[]>();
    const notListed: string[] = [];
    for (const [named, value] of Object.entries(said)) {
      const key = rowNamed(named, null);
      const row = withoutFigures.find((each) => each.toUpperCase() === key);
      if (row === undefined) notListed.push(named);
      else {
        answers.set(row, value);
        spellings.set(row, [...(spellings.get(row) ?? []), named]);
      }
    }
    const notGiven: string[] = [];
    const notAnswered: string[] = [];
    const applying = withoutFigures.filter((row) => {
      const keys = spellings.get(row) ?? [];
      if (keys.length > 1) {
        notAnswered.push(...keys);
        return true;
      }
      const { applies, unread, unanswered } = rowAnswer(answers.get(row), row, figures);
      notGiven.push(...unread);
      if (unanswered) notAnswered.push(row);
      return own === null || applies(own);
    });
    return { rows: applying, notGiven, notListed, notAnswered };
  };
}

/**
 * A per-cell figure's record of what its result was read by (#3986): a digest of what the agent
 * is given for it, its claim (its cell, figure, row label and column heading) and its row with
 * the column headings; of each row without figures that applies to it and each row that applies
 * to every figure (column headings, framing rows with a figure), as `sheets` gives them now (none
 * once one is gone); of which rows hold no figure, so one added or taken away asks every figure
 * again; and of every line no report can name (`WorkbookRowKinds.unnamed`), so one added, taken
 * away or changed does too. Then a line for each row without figures that applies, none when none
 * does. Marks keep it (`JudgedWith.rows`), so what goes into it stays as it is: "rows:v1".
 */
export function workbookReadBy(
  item: Pick<WorkbookItemBasis, "claim" | "rowText">,
  rows: readonly string[],
  sheetRows: ReadonlyMap<string, string>,
  kinds: WorkbookRowKinds,
): string {
  const read = [...rows, ...kinds.framingEveryFigure].map((row) => [
    row,
    sheetRows.get(row) ?? null,
  ]);
  const digest = workbookFingerprint(
    `rows:v1\n${item.claim}`,
    JSON.stringify([item.rowText, read, kinds.withoutFigures, kinds.unnamed]),
  );
  return `${digest}\n${rows.join("\n")}`;
}

/** The rows a `workbookReadBy` record names. */
export const workbookReadByRows = (record: string): string[] =>
  record
    .split("\n")
    .slice(1)
    .filter((row) => row !== "");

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
  return truncateUtf8Bytes(parts.join(" | "), MAX_ROW_UTF8_BYTES);
}

function rowTextFor(item: IndexedItem): string {
  const selfNumeric = isNumericCell(item.cell);
  const headerless = item.table.headings.every((heading) => heading.trim() === "");
  const parts: string[] = [];
  item.row.cells.forEach((each, col) => {
    if (each.text === "") return;
    const rawHeading = item.table.headings[col] ?? "";
    if (col !== item.column && !headerless && selfNumeric && isNumericCell(each) && col !== 0) {
      if (!isWorkbookPeriodOrScaleCell(each.text, rawHeading)) return;
    }
    const heading = formatWorkbookColumnHeading(rawHeading);
    parts.push(heading ? `${heading}: ${each.text}` : each.text);
  });
  const body = parts.join(" | ");
  if (body === "") return "";
  const rowLine = item.row.excelRow !== null ? `Row ${item.row.excelRow}: ${body}` : body;
  const full = item.frame ? `${item.frame}\n${rowLine}` : rowLine;
  return truncateUtf8Bytes(full, MAX_ROW_UTF8_BYTES);
}

interface SheetFramingIndex {
  prefixHashes: string[];
  suffixHashes: string[];
  allHash: string;
  rowPosition: Map<IndexedRow, number>;
}

function buildSheetFramingIndex(
  prepared: PreparedWorkbook,
  tableInfo: IndexedTable,
): SheetFramingIndex {
  const pageKey = tableInfo.sheetPage !== null ? String(tableInfo.sheetPage) : null;
  const stored = pageKey !== null ? prepared.storedSheets?.[pageKey] : undefined;
  const byRow = pageKey !== null ? prepared.rowsByPage.get(pageKey) : undefined;
  const pageTables = pageKey !== null ? prepared.tablesByPage.get(pageKey) : undefined;
  const pageRows =
    pageTables && pageTables.length > 1 ? pageTables.flatMap((each) => each.rows) : tableInfo.rows;

  const lineEntries: { row: IndexedRow | null; text: string }[] = [];
  if (stored !== undefined) {
    const seenRows = new Set<IndexedRow>();
    let skipContinuation = false;
    for (const line of stored.split("\n")) {
      const match = ROW_LINE.exec(line);
      if (match?.[1]) {
        const tracked = byRow?.get(Number(match[1]));
        if (tracked) {
          seenRows.add(tracked);
          if (tracked.isFramingRow && tracked.liveLine !== null) {
            lineEntries.push({ row: tracked, text: tracked.liveLine });
          }
        }
        skipContinuation = true;
      } else if (skipContinuation) {
        if (OMITTED_ROWS_FOOTER.test(line) || line.startsWith('Sheet "')) {
          skipContinuation = false;
          lineEntries.push({ row: null, text: line });
        }
      } else {
        lineEntries.push({ row: null, text: line });
      }
    }
    for (const tracked of pageRows) {
      if (!seenRows.has(tracked) && tracked.isFramingRow && tracked.liveLine !== null) {
        lineEntries.push({ row: tracked, text: tracked.liveLine });
      }
    }
  } else {
    for (const tracked of pageRows) {
      if (tracked.isFramingRow && tracked.liveLine !== null) {
        lineEntries.push({ row: tracked, text: tracked.liveLine });
      }
    }
  }

  const n = lineEntries.length;
  const prefixHashes: string[] = new Array<string>(n + 1);
  const suffixHashes: string[] = new Array<string>(n + 1);
  prefixHashes[0] = "";
  for (let i = 0; i < n; i++) {
    prefixHashes[i + 1] = targetHash(`${prefixHashes[i] ?? ""}\n${lineEntries[i]?.text ?? ""}`);
  }
  suffixHashes[n] = "";
  for (let i = n - 1; i >= 0; i--) {
    suffixHashes[i] = targetHash(`${lineEntries[i]?.text ?? ""}\n${suffixHashes[i + 1] ?? ""}`);
  }
  const rowPosition = new Map<IndexedRow, number>();
  for (let i = 0; i < n; i++) {
    const row = lineEntries[i]?.row;
    if (row && !rowPosition.has(row)) rowPosition.set(row, i);
  }
  return {
    prefixHashes,
    suffixHashes,
    allHash: prefixHashes[n] ?? "",
    rowPosition,
  };
}

function computeItemBasis(
  item: IndexedItem,
  ownFramingHash: string,
  coverHash: string,
): { claim: string; localContext: string; basisHash: string; rowText: string } {
  const trimmedSentence = item.sentence.text.trim();
  const baseClaim = workbookCellClaim(trimmedSentence, item.rowLabel, item.colHeading);
  const claim = item.cell.cellRef ? `${item.cell.cellRef}: ${baseClaim}` : baseClaim;
  const fullCellText = item.cell.text;
  const cellLine = fullCellText !== trimmedSentence ? `Cell: ${fullCellText}` : "";
  const occLine = item.sentenceIndex > 0 ? `#${item.sentenceIndex}` : "";
  const neighbours = rowNeighboursFor(item);
  const localContext = [cellLine, occLine, item.frame, neighbours].filter(Boolean).join("\n\n");
  // The row as the agent is given it: each is cut to the row budget at its own place (#3974).
  const rowText = rowTextFor(item);
  const basisHash = workbookFingerprint(
    claim,
    [localContext, rowText, ownFramingHash, coverHash].filter(Boolean).join("\n\n"),
  );
  return { claim, localContext, basisHash, rowText };
}

/** The skip keys that stand for an item: none when it isn't skipped. */
type SkipMatcher = (basis: ItemBasis) => readonly string[];

/** A sheet's lines without what a row put in or taken out elsewhere on it changes. */
const unnumbered = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !OMITTED_ROWS_FOOTER.test(line))
    .map((line) => line.replace(ROW_LINE, ""))
    .join("\n");

interface ItemBasis {
  item: IndexedItem;
  rowText: string;
  claim: string;
  context: () => string;
  basisHash: string;
  skipKey: string;
  readsAs: () => string;
}

/**
 * Each eligible per-cell item's basis in a workbook's tables, which no skip changes: worked out
 * once, then read with each set of skips a check needs (#3948).
 */
export interface WorkbookBases {
  readonly items: readonly ItemBasis[];
  /** Each numbered row of the sheets as `sheets` gives them, by "Sheet!row" (#3986). */
  sheetRows(): ReadonlyMap<string, string>;
  /** The rows of every sheet by what a report's `rows` makes of them (#3986). */
  rowKinds(): WorkbookRowKinds;
}

/**
 * File-alone single-pass basis resolution (#3920, #3974): framing is hashed once per sheet so
 * memory and time are O(1) per item regardless of framing length.
 */
export function workbookBases(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  importedPages?: ReadonlySet<string>,
): WorkbookBases {
  const prepared = prepareWorkbook(tables, storedSheets, importedPages);
  const items: ItemBasis[] = [];
  for (const tableInfo of prepared.tables) {
    const coverText = coverTextForTable(prepared, tableInfo);
    const coverHash = coverText !== "" ? targetHash(coverText) : "";
    const framingIndex = buildSheetFramingIndex(prepared, tableInfo);
    let sheetReadsAs: string | undefined;
    const framingReadsAs = (excludedRow: IndexedRow | null): string => {
      const read = () =>
        targetHash(unnumbered(buildRowFraming(prepared, tableInfo, excludedRow, coverText)));
      if (excludedRow) return read();
      sheetReadsAs ??= read();
      return sheetReadsAs;
    };
    let framingAbove = 0;

    for (const indexedRow of tableInfo.rows) {
      const above = framingAbove;
      if (indexedRow.isFramingRow) framingAbove++;
      if (indexedRow.items.length === 0) continue;
      const pos = indexedRow.isFramingRow ? framingIndex.rowPosition.get(indexedRow) : undefined;
      const ownFramingHash =
        pos !== undefined
          ? targetHash(
              `${framingIndex.prefixHashes[pos] ?? ""}\n${framingIndex.suffixHashes[pos + 1] ?? ""}`,
            )
          : framingIndex.allHash;
      const excludedRow = indexedRow.isFramingRow ? indexedRow : null;

      for (const item of indexedRow.items) {
        const { claim, localContext, basisHash, rowText } = computeItemBasis(
          item,
          ownFramingHash,
          coverHash,
        );
        items.push({
          item,
          rowText,
          claim,
          context: () => {
            const framing = buildRowFraming(prepared, tableInfo, excludedRow, coverText);
            return [localContext, framing].filter(Boolean).join("\n\n");
          },
          basisHash,
          skipKey: workbookSkipKey(item.sentence.blockId, item.sentenceIndex, basisHash),
          readsAs: () => {
            const sheet = item.cell.cellRef?.replace(/![^!]*$/u, "") ?? "";
            const said = item.cell.cellRef ? claim.slice(item.cell.cellRef.length + 2) : claim;
            return workbookFingerprint(
              // Under which of the sheet's labels it is: the same row under another says something else.
              `${sheet}\n${above}\n${said}`,
              [localContext, unnumbered(rowText), framingReadsAs(excludedRow)].join("\n\n"),
            );
          },
        });
      }
    }
  }
  let sheets: Record<string, ResolvedWorkbookSheet> | undefined;
  const resolved = () => {
    sheets ??= storedSheets ? sheetsOf(prepared, storedSheets, importedPages) : {};
    return sheets;
  };
  let sheetRows: Map<string, string> | undefined;
  let kinds: WorkbookRowKinds | undefined;
  return {
    items,
    sheetRows: () => {
      sheetRows ??= sheetRowsOf(resolved(), addedRowLines(prepared));
      return sheetRows;
    },
    rowKinds: () => {
      const inOrder = Object.keys(resolved())
        .sort((a, b) => Number(a) - Number(b))
        .flatMap((page) => resolved()[page]?.rowKinds ?? []);
      kinds ??= {
        withoutFigures: inOrder.flatMap((each) => each.withoutFigures),
        framingEveryFigure: inOrder.flatMap((each) => each.framingEveryFigure),
        withFigures: inOrder.flatMap((each) => each.withFigures),
        figureCells: inOrder.flatMap((each) => each.figureCells),
        asTyped: inOrder.flatMap((each) => each.asTyped),
        unnamed: [
          ...inOrder.flatMap((each) => each.unnamed),
          ...prepared.tables.flatMap(({ sheetPage, crossSheetFramingText }) =>
            sheetPage !== null && storedSheets?.[String(sheetPage)] !== undefined
              ? []
              : crossSheetFramingText.split("\n").filter(Boolean),
          ),
        ],
      };
      return kinds;
    },
  };
}

function resolveFileAlone(bases: WorkbookBases, skipsOf: SkipMatcher): ResolvedWorkbookBasis {
  const items = new Map<string, WorkbookItemBasis>();
  const activeSkippedItems = new Set<string>();
  const validSkipKeys = new Set<string>();

  for (const basis of bases.items) {
    const { item, rowText, claim, context, basisHash, skipKey, readsAs } = basis;
    const standing = skipsOf(basis);
    const skipped = standing.length > 0;
    if (skipped) {
      activeSkippedItems.add(item.key);
      for (const key of standing) validSkipKeys.add(key);
    }
    const entry: WorkbookItemBasis = {
      blockId: item.sentence.blockId,
      occurrence: item.sentence.occurrence,
      sentenceIndex: item.sentenceIndex,
      ...(item.cell.cellRef && { cellRef: item.cell.cellRef }),
      rowText,
      claim,
      get context(): string {
        return context();
      },
      basisHash,
      skipped,
      skipKey,
      readsAs,
    };
    items.set(item.key, entry);
  }

  return {
    items,
    sheetRows: bases.sheetRows,
    rowKinds: bases.rowKinds,
    activeSkippedItems,
    validSkipKeys,
    isSkipped: (blockId, occurrence, text) =>
      activeSkippedItems.has(workbookItemKey(blockId, occurrence, text)),
  };
}

/** `resolveWorkbookBasisWithActiveSkips` of bases already worked out. */
export const resolveBasesWithActiveSkips = (
  bases: WorkbookBases,
  activeSkippedItems: ReadonlySet<string>,
): ResolvedWorkbookBasis =>
  resolveFileAlone(bases, ({ item, skipKey }) =>
    activeSkippedItems.has(item.key) ? [skipKey] : [],
  );

/**
 * Evaluates every eligible per-cell workbook item's exact basis given a known set of skipped item
 * keys (`workbookItemKey(blockId, occurrence, text)`). Used during `judgedOutside.land()` and
 * `verifyClaims` to compute exact basis hashes and skip keys for a known skip set.
 */
export function resolveWorkbookBasisWithActiveSkips(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  activeSkippedItems: ReadonlySet<string>,
  importedPages?: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  return resolveBasesWithActiveSkips(
    workbookBases(tables, storedSheets, importedPages),
    activeSkippedItems,
  );
}

/** `resolveWorkbookBasis` of bases already worked out. */
export function resolveBases(
  bases: WorkbookBases,
  skipped: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  const skipsByIndexKey = new Map<string, { entry: string; skip: WorkbookSkip }[]>();
  for (const entry of skipped) {
    const skip = parseWorkbookSkipKey(entry);
    if (!skip) continue;
    const indexKey = `${skip.blockId}\u0000${skip.sentenceIndex}`;
    skipsByIndexKey.set(indexKey, [...(skipsByIndexKey.get(indexKey) ?? []), { entry, skip }]);
  }
  return resolveFileAlone(bases, (basis) => {
    const skips = skipsByIndexKey.get(basis.item.cellIndexKey) ?? [];
    const bySheet = skips.flatMap(({ entry, skip }) =>
      skip.basisHash === basis.basisHash ? [entry] : [],
    );
    const byRows = skips.flatMap(({ entry, skip }) =>
      skip.readBy === undefined ? [] : [{ entry, readBy: skip.readBy }],
    );
    if (byRows.length === 0) return bySheet;
    // A skip by rows decides alone, as a figure's record does; the whole-sheet one beside it is
    // kept for builds before #3986, which read only that.
    const read = byRows.flatMap(({ entry, readBy }) =>
      readBy ===
      workbookReadBy(basis, workbookReadByRows(readBy), bases.sheetRows(), bases.rowKinds())
        ? [entry]
        : [],
    );
    return read.length > 0 ? [...read, ...bySheet] : [];
  });
}

/**
 * Resolves every eligible per-cell workbook item's standing basis and active skips in a single
 * file-alone pass (#3920): a skip entry stands iff its stored `basisHash` matches the item's live
 * basis under its row neighbours and file-alone sheet framing, or its `workbookReadBy` record
 * matches its row and the rows it names as they are now (#3986).
 */
export function resolveWorkbookBasis(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  skipped: ReadonlySet<string>,
  importedPages?: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  return resolveBases(workbookBases(tables, storedSheets, importedPages), skipped);
}

/**
 * Resolves carried per-cell skips and standing bases for a new version of a workbook (`carryChecks`),
 * matching by `(cellRef, sentenceIndex)` and exact `basisHash` so unchanged framing carries and
 * any changed unit row or Cover/Notes sheet invalidates dependent rows; one whose row has moved, by
 * how it reads (`skippedReadsAs`).
 */
export function resolveWorkbookBasisForCarry(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  fromSkippedByCell: ReadonlyMap<string, ReadonlySet<string>>,
  importedPages?: ReadonlySet<string>,
  skippedReadsAs: ReadonlySet<string> = new Set(),
): ResolvedWorkbookBasis {
  return resolveFileAlone(
    workbookBases(tables, storedSheets, importedPages),
    ({ item, basisHash, skipKey, readsAs }) =>
      (item.cell.cellRef &&
        fromSkippedByCell.get(`${item.cell.cellRef}\u0000${item.sentenceIndex}`)?.has(basisHash)) ||
      (skippedReadsAs.size > 0 && skippedReadsAs.has(readsAs()))
        ? [skipKey]
        : [],
  );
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

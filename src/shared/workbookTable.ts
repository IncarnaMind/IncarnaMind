/**
 * Shared structural rules for verified workbook tables (#3920): section rows, formula-only rows,
 * row-label lookup, cell eligibility, claim formatting, and per-cell skip keys. Pure, with no
 * Yjs, ProseMirror, Node or Electron imports so core and renderer cannot drift.
 */
import { sentenceKey } from "./mindCheck";

/** A letter or digit: a cell with none states nothing to check. */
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

/** A text cell that clearly states a figure ("GBP 500,000", "USD 1 million", "14 days"), never a bare year heading. */
export function isWorkbookTextFigure(shown: string): boolean {
  const trimmed = shown.trim();
  if (trimmed === "" || FOUR_DIGIT_YEAR.test(trimmed)) return false;
  return NUMBER_TEXT.test(trimmed) || CURRENCY_TEXT.test(trimmed) || QUANTITY_TEXT.test(trimmed);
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
 * numbers): the formulas are worked out again by the engine, and no Document is asked about it (#3412).
 */
export const isOnlyWorkedOutRow = (cells: readonly WorkbookRowCell[]): boolean =>
  cells.some((cell) => cell.isFormula) && !cells.some((cell) => cell.isTyped);

/**
 * Whether a non-header workbook row produces per-cell items (not a section row and not a
 * formula-only row). Every non-empty cell on an eligible row — including column A text cells
 * and formula cells on mixed rows — is an item for the model to judge (#3920).
 */
export const isWorkbookClaimRow = (cells: readonly WorkbookRowCell[]): boolean =>
  !isOnlyWorkedOutRow(cells) && !isWorkbookSectionRow(cells.map((cell) => cell.text));

/** Whether cell `column` of `cells` is an eligible per-cell workbook claim item. */
export const isWorkbookClaimCell = (
  cells: readonly WorkbookRowCell[],
  column: number,
  text?: string,
): boolean => {
  if (column < 0 || column >= cells.length) return false;
  if (!isWorkbookClaimRow(cells)) return false;
  const shown = (text ?? cells[column]?.text ?? "").trim();
  return shown !== "" && WORKBOOK_WORDS.test(shown);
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
 * Skip key for a per-cell workbook item judged `nothing to check`: scoped by paragraph Block id,
 * sentence occurrence within that paragraph, and text hash so identical text in different cells
 * never hides another cell and editing the cell's text re-enables checking (#3920).
 */
export const workbookSkipKey = (blockId: string, occurrence: number, text: string): string =>
  `cell:${blockId}:${occurrence}:${sentenceKey(text)}`;

/** Parses the Excel row number from a `WorkbookCheck.cells` entry like `"Actual!B2"`. */
export function workbookCellRowNumber(cellRef: string): number | null {
  const match = /![A-Z]+(\d+)$/i.exec(cellRef);
  if (!match?.[1]) return null;
  const row = Number(match[1]);
  return Number.isInteger(row) && row >= 1 ? row : null;
}

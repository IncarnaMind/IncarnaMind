/**
 * Parses Excel chart formulas (quoted/Chinese/apostrophe sheet names, multi-area unions,
 * whole-column/row ranges, and workbook defined names) and formats cell values for chart series.
 * External workbook references and URLs are rejected without opening anything. Pure.
 */
import { parseCellRef } from "../../../shared/units";
import { cellName } from "../../workbooks/parse";
import type { Sheet, Workbook } from "./grid";
import { cellIndex } from "./sheetLayout";

export interface ParsedArea {
  sheet: string | null;
  top: number;
  left: number;
  bottom: number;
  right: number;
}

const EXTERNAL_REF = /(?:^|[!(,])(?:\[[^\]]+\]|https?:|file:|\\\\)/i;
const QUOTED_SHEET_PREFIX = /^'((?:[^']|'')+)'!(.+)$/;
const PLAIN_SHEET_PREFIX = /^([^!']+)!(.+)$/;
const COL_ONLY_RANGE = /^\$?([A-Za-z]{1,3}):\$?([A-Za-z]{1,3})$/;
const ROW_ONLY_RANGE = /^\$?(\d{1,7}):\$?(\d{1,7})$/;
const ERROR_VALUE = /^#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA|SPILL!|CALC!)$/i;

function colLettersToIndex(letters: string): number | null {
  let col = 0;
  for (const ch of letters.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col >= 1 && col <= 16_384 ? col - 1 : null;
}

function splitUnion(expr: string): string[] {
  let trimmed = expr.trim();
  while (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    let depth = 0;
    let inQuote = false;
    let wrapsWhole = true;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (ch === "'") {
        if (inQuote && trimmed[i + 1] === "'") i++;
        else inQuote = !inQuote;
      } else if (!inQuote) {
        if (ch === "(") depth++;
        else if (ch === ")") {
          depth--;
          if (depth === 0 && i < trimmed.length - 1) {
            wrapsWhole = false;
            break;
          }
        }
      }
    }
    if (!wrapsWhole) break;
    trimmed = trimmed.slice(1, -1).trim();
  }
  const parts: string[] = [];
  let start = 0;
  let inQuote = false;
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "'") {
      if (inQuote && trimmed[i + 1] === "'") i++;
      else inQuote = !inQuote;
    } else if (!inQuote) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) {
        parts.push(trimmed.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  parts.push(trimmed.slice(start).trim());
  return parts.filter(Boolean);
}

function parseSingleArea(part: string, sheetMap: ReadonlyMap<string, Sheet>): ParsedArea | null {
  if (EXTERNAL_REF.test(part)) return null;
  let sheet: string | null = null;
  let ref = part.trim();
  const quoted = QUOTED_SHEET_PREFIX.exec(ref);
  if (quoted) {
    sheet = (quoted[1] ?? "").replace(/''/g, "'");
    ref = (quoted[2] ?? "").trim();
  } else {
    const plain = PLAIN_SHEET_PREFIX.exec(ref);
    if (plain) {
      sheet = (plain[1] ?? "").trim();
      ref = (plain[2] ?? "").trim();
    }
  }
  if (sheet?.includes("[") || sheet?.includes("]")) return null;
  const targetSheet = sheet !== null ? sheetMap.get(sheet.toLowerCase()) : undefined;
  const colRange = COL_ONLY_RANGE.exec(ref);
  if (colRange) {
    const a = colLettersToIndex(colRange[1] ?? "");
    const b = colLettersToIndex(colRange[2] ?? "");
    if (a === null || b === null || !targetSheet) return null;
    return {
      sheet: targetSheet.name,
      top: 1,
      bottom: Math.max(1, targetSheet.rowCount),
      left: Math.min(a, b),
      right: Math.max(a, b),
    };
  }
  const rowRange = ROW_ONLY_RANGE.exec(ref);
  if (rowRange) {
    const a = Number(rowRange[1]);
    const b = Number(rowRange[2]);
    if (!(a >= 1 && b >= 1) || !targetSheet) return null;
    return {
      sheet: targetSheet.name,
      top: Math.min(a, b),
      bottom: Math.max(a, b),
      left: 0,
      right: Math.max(0, targetSheet.columnCount - 1),
    };
  }
  const [startRaw, endRaw] = ref.split(":");
  const start = parseCellRef((startRaw ?? "").replace(/\$/g, ""));
  const end = endRaw !== undefined ? parseCellRef(endRaw.replace(/\$/g, "")) : start;
  if (!start || !end) return null;
  return {
    sheet: targetSheet?.name ?? sheet,
    top: Math.min(start.row, end.row),
    bottom: Math.max(start.row, end.row),
    left: Math.min(start.column, end.column),
    right: Math.max(start.column, end.column),
  };
}

export function parseFormulaAreas(
  formula: string,
  workbook: Workbook,
  sheetMap: ReadonlyMap<string, Sheet>,
  seen = new Set<string>(),
): ParsedArea[] | null {
  const cleaned = formula.trim().replace(/^=/, "").trim();
  if (!cleaned || EXTERNAL_REF.test(cleaned)) return null;
  const parts = splitUnion(cleaned);
  if (parts.length === 0) return null;
  const areas: ParsedArea[] = [];
  for (const part of parts) {
    const area = parseSingleArea(part, sheetMap);
    if (area) {
      areas.push(area);
      continue;
    }
    const key = part.toLowerCase();
    if (seen.has(key)) return null;
    const named = workbook.facts?.names?.find(
      (entry) =>
        entry.name.toLowerCase() === key ||
        `${entry.sheet ?? ""}!${entry.name}`.toLowerCase() === key,
    );
    if (!named) return null;
    seen.add(key);
    const expanded = parseFormulaAreas(named.refersTo, workbook, sheetMap, seen);
    if (!expanded) return null;
    areas.push(...expanded);
  }
  return areas;
}

export function parseNumericDisplay(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed || ERROR_VALUE.test(trimmed)) return null;
  const parenNeg = trimmed.startsWith("(") && trimmed.endsWith(")");
  const body = parenNeg ? trimmed.slice(1, -1).trim() : trimmed;
  const percent = body.endsWith("%");
  const core = (percent ? body.slice(0, -1) : body)
    .replace(/^[$£€¥₹₩]\s*|\s*[$£€¥₹₩]$/g, "")
    .replace(/,/g, "")
    .trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(core)) return null;
  const parsed = Number(core);
  if (!Number.isFinite(parsed)) return null;
  const signed = parenNeg ? -Math.abs(parsed) : parsed;
  return percent ? signed / 100 : signed;
}

export function isRowHidden(sheet: Sheet, row: number): boolean {
  return (
    sheet.hiddenRows?.has(row) === true ||
    sheet.filteredRows?.has(row) === true ||
    sheet.layout?.rows.get(row)?.hidden === true
  );
}

export function isColHidden(sheet: Sheet, col: number): boolean {
  return sheet.layout?.columns.get(col)?.hidden === true;
}

export function formatCodeAt(
  sheet: Sheet,
  workbook: Workbook,
  row: number,
  col: number,
): string | null {
  const at = cellIndex(row, col);
  const styleIdx =
    sheet.layout?.styles.get(at) ??
    sheet.layout?.rows.get(row)?.style ??
    sheet.layout?.columns.get(col)?.style;
  const code =
    (styleIdx !== undefined ? workbook.layout?.styles[styleIdx]?.numberFormat?.code : undefined) ??
    sheet.formats?.get(cellName(row, col));
  return code && !/^general$/i.test(code.trim()) ? code : null;
}

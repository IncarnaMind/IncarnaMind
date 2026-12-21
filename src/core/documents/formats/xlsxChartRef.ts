/**
 * Parses Excel chart formulas (quoted/Chinese/apostrophe sheet names, multi-area unions,
 * whole-column/row ranges, and workbook/sheet defined names). External workbook references,
 * URLs and over-long formulas are rejected without opening anything. Pure.
 */
import { parseCellRef } from "../../../shared/units";
import { cellName } from "../../workbooks/parse";
import type { Sheet, Workbook } from "./grid";
import { cellIndex } from "./sheetLayout";

/** Excel's own maximum formula length; longer formulas are refused before parsing (#2079). */
export const MAX_CHART_FORMULA_LENGTH = 8_192;

export interface ParsedArea {
  sheet: string | null;
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export type FormulaAreasResult =
  | { kind: "areas"; areas: ParsedArea[] }
  | { kind: "too-long" }
  | { kind: "unresolved" };

const EXTERNAL_URL = /(?:^|[!,'(])(?:https?:|file:|\\\\)/i;
const EXTERNAL_BOOK = /(?:^|[!,'(])\[(?!0\]!)[^\]]*\]/;
const WORKBOOK_NAME_PREFIX = /^\[0\]!(.+)$/;
const QUOTED_SHEET_PREFIX = /^'((?:[^']|'')+)'!(.+)$/;
const PLAIN_SHEET_PREFIX = /^([^!']+)!(.+)$/;
const COL_ONLY_RANGE = /^\$?([A-Za-z]{1,3}):\$?([A-Za-z]{1,3})$/;
const ROW_ONLY_RANGE = /^\$?(\d{1,7}):\$?(\d{1,7})$/;

function colLettersToIndex(letters: string): number | null {
  let col = 0;
  for (const ch of letters.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col >= 1 && col <= 16_384 ? col - 1 : null;
}

function isExternalFormula(text: string): boolean {
  return EXTERNAL_URL.test(text) || EXTERNAL_BOOK.test(text);
}

/** Strips balanced outer parentheses and splits top-level union commas in one linear pass. */
export function splitUnion(expr: string): string[] {
  const trimmed = expr.trim();
  const len = trimmed.length;
  if (len === 0) return [];
  const match = new Int32Array(len);
  match.fill(-1);
  const stack: number[] = [];
  let inQuote = false;
  for (let i = 0; i < len; i++) {
    const ch = trimmed[i];
    if (ch === "'") {
      if (inQuote && trimmed[i + 1] === "'") i++;
      else inQuote = !inQuote;
    } else if (!inQuote) {
      if (ch === "(") stack.push(i);
      else if (ch === ")" && stack.length > 0) {
        const open = stack.pop() as number;
        match[open] = i;
      }
    }
  }
  let lo = 0;
  let hi = len - 1;
  while (lo < hi && match[lo] === hi) {
    lo++;
    hi--;
    while (lo <= hi && trimmed.charCodeAt(lo) <= 32) lo++;
    while (hi >= lo && trimmed.charCodeAt(hi) <= 32) hi--;
  }
  const inner = trimmed.slice(lo, hi + 1);
  const parts: string[] = [];
  let start = 0;
  inQuote = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "'") {
      if (inQuote && inner[i + 1] === "'") i++;
      else inQuote = !inQuote;
    } else if (!inQuote) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) {
        parts.push(inner.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  parts.push(inner.slice(start).trim());
  return parts.filter(Boolean);
}

function parseSingleArea(part: string, sheetMap: ReadonlyMap<string, Sheet>): ParsedArea | null {
  if (isExternalFormula(part)) return null;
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

/**
 * Looks up a defined name written as `[0]!Name` (workbook-wide), `Sheet!Name` / `'My Data'!Name`
 * (sheet's own name first, else workbook-wide), or bare `Name` (workbook-wide first).
 */
function lookupDefinedName(
  part: string,
  workbook: Workbook,
): { name: string; sheet: string | null; refersTo: string } | undefined {
  const names = workbook.facts?.names;
  if (!names || names.length === 0) return undefined;
  const wbPrefix = WORKBOOK_NAME_PREFIX.exec(part);
  if (wbPrefix) {
    const target = (wbPrefix[1] ?? "").trim().toLowerCase();
    return names.find((entry) => entry.sheet === null && entry.name.toLowerCase() === target);
  }
  let sheet: string | null = null;
  let name = part.trim();
  const quoted = QUOTED_SHEET_PREFIX.exec(name);
  if (quoted) {
    sheet = (quoted[1] ?? "").replace(/''/g, "'").toLowerCase();
    name = (quoted[2] ?? "").trim();
  } else {
    const plain = PLAIN_SHEET_PREFIX.exec(name);
    if (plain) {
      sheet = (plain[1] ?? "").trim().toLowerCase();
      name = (plain[2] ?? "").trim();
    }
  }
  const lower = name.toLowerCase();
  if (sheet !== null) {
    return (
      names.find(
        (entry) => entry.sheet?.toLowerCase() === sheet && entry.name.toLowerCase() === lower,
      ) ?? names.find((entry) => entry.sheet === null && entry.name.toLowerCase() === lower)
    );
  }
  return (
    names.find((entry) => entry.sheet === null && entry.name.toLowerCase() === lower) ??
    names.find((entry) => entry.name.toLowerCase() === lower)
  );
}

export function parseFormulaAreas(
  formula: string,
  workbook: Workbook,
  sheetMap: ReadonlyMap<string, Sheet>,
  seen = new Set<string>(),
): FormulaAreasResult {
  if (formula.length > MAX_CHART_FORMULA_LENGTH) return { kind: "too-long" };
  const cleaned = formula.trim().replace(/^=/, "").trim();
  if (!cleaned || isExternalFormula(cleaned)) return { kind: "unresolved" };
  const parts = splitUnion(cleaned);
  if (parts.length === 0) return { kind: "unresolved" };
  const areas: ParsedArea[] = [];
  for (const part of parts) {
    const area = parseSingleArea(part, sheetMap);
    if (area) {
      areas.push(area);
      continue;
    }
    const named = lookupDefinedName(part, workbook);
    if (!named) return { kind: "unresolved" };
    const canonical = `${named.sheet?.toLowerCase() ?? ""}!${named.name.toLowerCase()}`;
    if (seen.has(canonical)) return { kind: "unresolved" };
    seen.add(canonical);
    const expanded = parseFormulaAreas(named.refersTo, workbook, sheetMap, seen);
    if (expanded.kind !== "areas") return expanded;
    areas.push(...expanded.areas);
  }
  return { kind: "areas", areas };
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

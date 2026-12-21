/**
 * Parses Excel chart formulas (quoted/Chinese/apostrophe sheet names, multi-area unions,
 * whole-column/row ranges, and workbook/sheet defined names). External workbook references,
 * URLs and over-long formulas are rejected linearly without opening anything. Pure.
 */
import { parseCellRef } from "../../../shared/units";
import type { Sheet, Workbook } from "./grid";

/** Excel's own maximum formula length; longer formulas are refused before parsing (#2079). */
export const MAX_CHART_FORMULA_LENGTH = 8_192;

export interface ParsedArea {
  sheet: string | null;
  top: number;
  left: number;
  bottom: number;
  right: number;
  wholeColumn?: true;
  wholeRow?: true;
}

export interface DefinedNameEntry {
  readonly name: string;
  readonly sheet: string | null;
  readonly refersTo: string;
}

/** O(1) lookup tables and memoized expansions built once per workbook so large name tables stay linear. */
export interface DefinedNameIndex {
  readonly workbook: ReadonlyMap<string, DefinedNameEntry>;
  readonly bySheet: ReadonlyMap<string, ReadonlyMap<string, DefinedNameEntry>>;
  readonly any: ReadonlyMap<string, DefinedNameEntry>;
  readonly cache: Map<string, FormulaAreasResult>;
}

export type FormulaAreasResult =
  | { kind: "areas"; areas: ParsedArea[] }
  | { kind: "too-long" }
  | { kind: "too-many-points" }
  | { kind: "unresolved" };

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

const isBoundary = (text: string, at: number): boolean => {
  if (at === 0) return true;
  const prev = text[at - 1];
  return prev === "!" || prev === "," || prev === "'" || prev === "(";
};

/** Linear-time check for external URLs or external workbook `[...]` references (zero backtracking). */
function isExternalFormula(text: string): boolean {
  const lower = text.toLowerCase();
  const lastClose = text.lastIndexOf("]");
  for (let i = 0; i < text.length; i++) {
    if (!isBoundary(text, i)) continue;
    const ch = lower[i];
    if (
      (ch === "h" && (lower.startsWith("http:", i) || lower.startsWith("https:", i))) ||
      (ch === "f" && lower.startsWith("file:", i)) ||
      (ch === "\\" && text[i + 1] === "\\")
    ) {
      return true;
    }
    if (ch === "[" && lastClose > i) {
      if (text.startsWith("[0]!", i)) {
        i += 3;
        continue;
      }
      return true;
    }
  }
  return false;
}

/** Builds O(1) lookup maps for workbook- and sheet-scoped defined names. */
export function buildDefinedNameIndex(workbook: Workbook): DefinedNameIndex {
  const wb = new Map<string, DefinedNameEntry>();
  const bySheet = new Map<string, Map<string, DefinedNameEntry>>();
  const any = new Map<string, DefinedNameEntry>();
  for (const entry of workbook.facts?.names ?? []) {
    const key = entry.name.toLowerCase();
    if (!any.has(key)) any.set(key, entry);
    if (entry.sheet === null) {
      if (!wb.has(key)) wb.set(key, entry);
    } else {
      const sheetKey = entry.sheet.toLowerCase();
      let bucket = bySheet.get(sheetKey);
      if (!bucket) {
        bucket = new Map();
        bySheet.set(sheetKey, bucket);
      }
      if (!bucket.has(key)) bucket.set(key, entry);
    }
  }
  return { workbook: wb, bySheet, any, cache: new Map() };
}

/** Strips balanced outer parentheses and splits top-level union commas in one linear pass. */
export function splitUnion(expr: string): string[] {
  const trimmed = expr.trim();
  const len = trimmed.length;
  if (len === 0) return [];
  if (!trimmed.includes("(") && !trimmed.includes(",")) return [trimmed];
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
      wholeColumn: true,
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
      wholeRow: true,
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

function lookupDefinedName(part: string, names: DefinedNameIndex): DefinedNameEntry | undefined {
  if (names.any.size === 0) return undefined;
  const wbPrefix = WORKBOOK_NAME_PREFIX.exec(part);
  if (wbPrefix) {
    return names.workbook.get((wbPrefix[1] ?? "").trim().toLowerCase());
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
    return names.bySheet.get(sheet)?.get(lower) ?? names.workbook.get(lower);
  }
  return names.workbook.get(lower) ?? names.any.get(lower);
}

export function parseFormulaAreas(
  formula: string,
  workbook: Workbook,
  sheetMap: ReadonlyMap<string, Sheet>,
  nameIndex?: DefinedNameIndex,
  seen = new Set<string>(),
  maxAreas = 50_000,
): FormulaAreasResult {
  if (formula.length > MAX_CHART_FORMULA_LENGTH) return { kind: "too-long" };
  const cleaned = formula.trim().replace(/^=/, "").trim();
  if (!cleaned || isExternalFormula(cleaned)) return { kind: "unresolved" };
  const names = nameIndex ?? buildDefinedNameIndex(workbook);
  const topLevel = seen.size === 0;
  if (topLevel) {
    const cached = names.cache.get(cleaned);
    if (cached) return cached;
  }
  const parts = splitUnion(cleaned);
  if (parts.length === 0) return { kind: "unresolved" };
  const areas: ParsedArea[] = [];
  let result: FormulaAreasResult = { kind: "areas", areas };
  for (const part of parts) {
    const area = parseSingleArea(part, sheetMap);
    if (area) {
      areas.push(area);
      if (areas.length > maxAreas) {
        result = { kind: "too-many-points" };
        break;
      }
      continue;
    }
    const named = lookupDefinedName(part, names);
    if (!named) {
      result = { kind: "unresolved" };
      break;
    }
    const canonical = `${named.sheet?.toLowerCase() ?? ""}!${named.name.toLowerCase()}`;
    if (seen.has(canonical)) {
      result = { kind: "unresolved" };
      break;
    }
    const cachedName = names.cache.get(`#name:${canonical}`);
    let expanded: FormulaAreasResult;
    if (cachedName) {
      expanded = cachedName;
    } else {
      seen.add(canonical);
      expanded = parseFormulaAreas(
        named.refersTo,
        workbook,
        sheetMap,
        names,
        seen,
        maxAreas - areas.length,
      );
      seen.delete(canonical);
      if (expanded.kind !== "too-many-points" || areas.length === 0) {
        names.cache.set(`#name:${canonical}`, expanded);
      }
    }
    if (expanded.kind !== "areas") {
      result = expanded;
      break;
    }
    if (areas.length + expanded.areas.length > maxAreas) {
      result = { kind: "too-many-points" };
      break;
    }
    for (const item of expanded.areas) areas.push(item);
  }
  if (topLevel) names.cache.set(cleaned, result);
  return result;
}

/**
 * Keeps workbook `sheets` context in `check_mind_yourself` and `report_check` within the Tool
 * result bound (#3941, #3974): full previews when they fit, two-class framing (Class 1 always
 * whole; Class 2 own-sheet first up to the 4-part cap, with omitted-sheet notices and reachable
 * `sheetsFrom` cursors) and covered-interval tracking so verdicts never land on unread framing.
 */
import {
  givenRowLine,
  MAX_CROSS_SHEET_CLASS2_BYTES,
  selectCanonicalClass2Prefix,
  sheetNameOfCellRef,
  sheetNameOfHeader,
} from "../../shared/workbookTable";
import { estimateTokens } from "../answers/context";
import { RESULT_BYTES, RESULT_TOKENS } from "./resultBound";

/** The Tool result bound every connected program takes (#3941, #3970). */
export const SHEET_RESULT_MAX_TOKENS = RESULT_TOKENS;

/** As `SHEET_RESULT_MAX_TOKENS`, in UTF-8 bytes. */
export const SHEET_RESULT_MAX_BYTES = RESULT_BYTES;

const MAX_SINGLE_ENTRY_CHARS = 4_000;
const utf8 = new TextEncoder();

const ROW_NUM_PREFIX = /^Row (\d+): /;

/** Estimated tokens and UTF-8 bytes of a JSON-serialized Tool result. */
export function jsonResultSize(value: unknown): { tokens: number; bytes: number } {
  const text = JSON.stringify(value);
  return { tokens: estimateTokens(text), bytes: utf8.encode(text).length };
}

/** Whether a Tool result fits within the `#3941` token and byte bounds. */
export function fitsSheetResultBound(
  value: unknown,
  maxTokens = SHEET_RESULT_MAX_TOKENS,
  maxBytes = SHEET_RESULT_MAX_BYTES,
): boolean {
  const { tokens, bytes } = jsonResultSize(value);
  return tokens <= maxTokens && bytes <= maxBytes;
}

export { sheetNameOfCellRef, sheetNameOfHeader };

/** Default English continuation notice (used by standalone unit tests; `access.ts` uses i18n). */
export const sheetContinuationNotice = (nextOffset: number): string =>
  `Workbook sheets continue in more parts: call check_mind_yourself with mindId and sheetsFrom: ${nextOffset} (and follow each sheetsNext) to read every remaining part before judging.`;

/** The most rows without figures the line above a check's sheets names; the rest apply to every figure. */
const ROWS_WITHOUT_FIGURES_NAMED = 20;

/** A workbook's rows without figures, as the line above a check's sheets names them (#3986). */
export interface RowsWithoutFigures {
  listed: readonly string[];
  /** The first on a sheet that holds a figure, the one the line shows as "all". */
  forAll?: string;
}

/** The rows without figures of a workbook's sheets, in their order (#3986). */
export function rowsWithoutFiguresOf(
  sheets: readonly SheetFramingInput[] | undefined,
): RowsWithoutFigures {
  return {
    listed: (sheets ?? []).flatMap((each) => each.rowsWithoutFigures ?? []),
    forAll: sheets?.find((each) => each.holdsFigures)?.rowsWithoutFigures?.[0],
  };
}

/**
 * The sheets as an agent is given them: each row by the name `report_check`'s `rows` takes back,
 * "Budget!8" in place of "Row 8", so naming a row is a copy; above a check's first part, its rows
 * without figures and the one question `rows` answers of them, with one on a sheet that holds
 * figures as "all", where there is one, and a shape, not an answer, for the other form (#3986).
 * The rows' own lines, which what figures were judged with keeps, stay as they are, and so do the
 * lines `asTyped` holds, which no report can name: a row added in the Note never takes a row's name.
 */
export function sheetsAsGiven(
  sheets: readonly string[],
  first: boolean,
  { listed, forAll }: RowsWithoutFigures = { listed: [] },
  asTyped: ReadonlySet<string> = new Set(),
): string[] {
  const named = sheets.map((sheet) => {
    let name: string | null = null;
    return sheet
      .split("\n")
      .map((line) => {
        name = sheetNameOfHeader(line) ?? name;
        return asTyped.has(line) ? line : givenRowLine(line, name);
      })
      .join("\n");
  });
  if (!first || listed.length === 0) return named;
  const more = listed.length - ROWS_WITHOUT_FIGURES_NAMED;
  const example = `${forAll === undefined ? "" : `"${forAll}": "all", `}"Sheet!9": ["Sheet!4", "Sheet!5"]`;
  return [
    `Rows without figures: ${listed.slice(0, ROWS_WITHOUT_FIGURES_NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""}. In report_check rows, give the figures each applies to: {${example}}. "all": its sheet's figures. Left out: every figure.`,
    ...named,
  ];
}

export interface SheetLineEntry {
  header: string;
  sheetName: string;
  line: string;
  rowNum: number | null;
}

export interface SheetFramingInput {
  headerLine: string;
  class1Lines: readonly string[];
  class2Lines: readonly string[];
  /** The sheet's rows that hold no figure, by "Sheet!row" (#3986). */
  rowsWithoutFigures?: readonly string[];
  /** Whether the sheet holds a figure, so "all" on one of its rows is its own figures (#3986). */
  holdsFigures?: boolean;
  /** Its lines shown as they are, since no report can name them (#3986). */
  asTyped?: readonly string[];
}

export interface OmittedSheetClass2 {
  sheet: string;
  rows: string;
  from: number;
}

export interface SheetFramingPlan {
  entries: readonly SheetLineEntry[];
  /** Exclusive end index of Class 1 entries (`[0, class1End)`). */
  class1End: number;
  /** Exclusive end index of automatically paged entries (Class 1 + own Class 2 + capped cross-sheet Class 2). */
  autoEnd: number;
  /** Exact `[start, end)` range of Class 2 entries per uppercase sheet name. */
  class2RangeBySheet: ReadonlyMap<string, readonly [number, number]>;
  /** Cross-sheet Class 2 sheets omitted past the 4-part cap (still reachable via `sheetsFrom`). */
  omittedCrossSheet: readonly OmittedSheetClass2[];
  /** The sheets' lines every part shows as they are (`SheetFramingInput.asTyped`, #3986). */
  asTyped?: ReadonlySet<string>;
}

function safePrefix(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, Math.max(1, end));
}

function splitLongLine(line: string): string[] {
  if (line.length <= MAX_SINGLE_ENTRY_CHARS) return [line];
  const rowPrefixMatch = ROW_NUM_PREFIX.exec(line);
  const prefix = rowPrefixMatch?.[0] ?? "";
  const chunks: string[] = [];
  let rest = line;
  while (rest.length > MAX_SINGLE_ENTRY_CHARS) {
    const budget =
      chunks.length === 0 ? MAX_SINGLE_ENTRY_CHARS : MAX_SINGLE_ENTRY_CHARS - prefix.length;
    const part = safePrefix(rest, Math.max(1, budget));
    chunks.push(chunks.length === 0 ? part : `${prefix}${part}`);
    rest = rest.slice(part.length);
  }
  if (rest.length > 0) {
    chunks.push(chunks.length === 0 ? rest : `${prefix}${rest}`);
  }
  return chunks;
}

function pushLines(
  target: SheetLineEntry[],
  header: string,
  sheetName: string,
  lines: readonly string[],
): void {
  for (const rawLine of lines) {
    if (rawLine === "") continue;
    const rowMatch = ROW_NUM_PREFIX.exec(rawLine);
    const rowNum = rowMatch?.[1] ? Number(rowMatch[1]) : null;
    for (const piece of splitLongLine(rawLine)) {
      target.push({ header, sheetName, line: piece, rowNum });
    }
  }
}

export function flattenFramingSheets(framingSheets: readonly string[]): SheetLineEntry[] {
  const entries: SheetLineEntry[] = [];
  for (const sheet of framingSheets) {
    const lines = sheet.split("\n").filter((line) => line !== "");
    if (lines.length === 0) continue;
    const first = lines[0] ?? "";
    const sheetName = sheetNameOfHeader(first) ?? "";
    const hasHeader = first.startsWith('Sheet "');
    const header = hasHeader ? first : "";
    const body = hasHeader ? lines.slice(1) : lines;
    if (body.length === 0 && header !== "") {
      entries.push({ header, sheetName, line: "", rowNum: null });
      continue;
    }
    pushLines(entries, header, sheetName, body);
  }
  return entries;
}

/** Stable per-sheet occurrence keys for framing entries so shared draws never omit uncovered rows (#3974). */
export function sheetEntryKeys(entries: readonly SheetLineEntry[]): string[] {
  const counts = new Map<string, number>();
  return entries.map((entry) => {
    const base = `${entry.header}\u0000${entry.line}`;
    const occ = counts.get(base) ?? 0;
    counts.set(base, occ + 1);
    return `${base}\u0000${occ}`;
  });
}

function formatEntries(entries: readonly SheetLineEntry[]): string[] {
  const grouped: { header: string; lines: string[] }[] = [];
  for (const entry of entries) {
    const prev = grouped.at(-1);
    if (prev && prev.header === entry.header) {
      if (entry.line !== "") prev.lines.push(entry.line);
    } else {
      grouped.push({
        header: entry.header,
        lines: entry.line !== "" ? [entry.line] : [],
      });
    }
  }
  return grouped.map(({ header, lines }) => [header, ...lines].filter(Boolean).join("\n"));
}

/**
 * Orders framing sheets so sheets referenced by the judged cells come first, then all remaining
 * cross-sheet framing sheets, preserving relative order within each group (#3974).
 */
export function orderFramingSheets(
  framingSheets: readonly string[],
  prioritySheetNames: readonly string[],
): string[] {
  if (prioritySheetNames.length === 0 || framingSheets.length <= 1) return [...framingSheets];
  const priority = new Set(prioritySheetNames.map((name) => name.toUpperCase()));
  const first: string[] = [];
  const rest: string[] = [];
  for (const sheet of framingSheets) {
    const firstLine = sheet.split("\n", 1)[0] ?? "";
    const name = sheetNameOfHeader(firstLine);
    if (name && priority.has(name.toUpperCase())) first.push(sheet);
    else rest.push(sheet);
  }
  return [...first, ...rest];
}

function formatRowRange(entries: readonly SheetLineEntry[]): string {
  const nums = entries.flatMap((entry) => (entry.rowNum !== null ? [entry.rowNum] : []));
  const first = nums[0];
  const last = nums.at(-1);
  if (first !== undefined && last !== undefined) {
    return first === last ? `${first}` : `${first}–${last}`;
  }
  return `1–${entries.length}`;
}

/**
 * Builds the deterministic two-class framing delivery plan (#3974):
 * 1. Class 1 (header, preamble, unit-labelled) for all sheets — priority sheets first, always whole.
 * 2. Class 2 (commentary) for priority (judged cells' own) sheets — always required for own cells.
 * 3. Class 2 for other sheets — included automatically up to `MAX_CROSS_SHEET_CLASS2_BYTES` (the
 *    4-part cap); rows past the cap are listed in `omittedCrossSheet` with their `sheetsFrom` offset
 *    so nothing is unreachable.
 */
export function buildSheetFramingPlan(
  sheets: readonly SheetFramingInput[],
  prioritySheetNames: readonly string[],
): SheetFramingPlan {
  const priority = new Set(prioritySheetNames.map((name) => name.toUpperCase()));
  const { included, omitted } = selectCanonicalClass2Prefix(sheets, MAX_CROSS_SHEET_CLASS2_BYTES);
  const withNames = sheets.map((sheet, index) => ({
    ...sheet,
    index,
    sheetName: sheetNameOfHeader(sheet.headerLine) ?? sheet.headerLine,
  }));
  const prioritySheets = withNames.filter((s) => priority.has(s.sheetName.toUpperCase()));
  const otherSheets = withNames.filter((s) => !priority.has(s.sheetName.toUpperCase()));

  const entries: SheetLineEntry[] = [];
  for (const sheet of [...prioritySheets, ...otherSheets]) {
    pushLines(entries, sheet.headerLine, sheet.sheetName, sheet.class1Lines);
  }
  const class1End = entries.length;

  const class2RangeBySheet = new Map<string, readonly [number, number]>();
  for (const sheet of prioritySheets) {
    const start = entries.length;
    pushLines(entries, sheet.headerLine, sheet.sheetName, sheet.class2Lines);
    if (entries.length > start) {
      class2RangeBySheet.set(sheet.sheetName.toUpperCase(), [start, entries.length]);
    }
  }

  for (const sheet of otherSheets) {
    const includedLines = included[sheet.index] ?? [];
    if (includedLines.length === 0) continue;
    const start = entries.length;
    pushLines(entries, sheet.headerLine, sheet.sheetName, includedLines);
    if (entries.length > start) {
      class2RangeBySheet.set(sheet.sheetName.toUpperCase(), [start, entries.length]);
    }
  }

  const autoEnd = entries.length;
  const omittedCrossSheet: OmittedSheetClass2[] = [];

  // Compute every `omittedCrossSheet[i].from` AFTER final `autoEnd` is known so every cursor is
  // guaranteed `>= autoEnd` and reaches that exact sheet's omitted rows (#3974).
  for (const sheet of otherSheets) {
    const skippedLines = omitted[sheet.index] ?? [];
    if (skippedLines.length === 0) continue;
    const from = entries.length;
    const sheetOmitted: SheetLineEntry[] = [];
    pushLines(sheetOmitted, sheet.headerLine, sheet.sheetName, skippedLines);
    if (sheetOmitted.length > 0) {
      for (const entry of sheetOmitted) entries.push(entry);
      omittedCrossSheet.push({
        sheet: sheet.sheetName,
        rows: formatRowRange(sheetOmitted),
        from,
      });
    }
  }

  return {
    entries,
    class1End,
    autoEnd,
    class2RangeBySheet,
    omittedCrossSheet,
    asTyped: new Set(sheets.flatMap((sheet) => sheet.asTyped ?? [])),
  };
}

/** Merges a newly handed-out `[start, end)` range into a sorted list of covered intervals in place. */
export function addCoveredRange(
  covered: [number, number][],
  start: number,
  end: number,
): [number, number][] {
  if (end <= start) return covered;
  const all: [number, number][] = [...covered, [start, end]];
  all.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [s, e] of all) {
    const prev = merged.at(-1);
    if (prev && s <= prev[1]) {
      prev[1] = Math.max(prev[1], e);
    } else {
      merged.push([s, e]);
    }
  }
  covered.splice(0, covered.length, ...merged);
  return covered;
}

/**
 * Returns the lowest offset inside `required` ranges that is NOT covered by `covered`, or `null`
 * when every required range is fully covered (#3974).
 */
export function firstUncoveredOffset(
  covered: readonly (readonly [number, number])[],
  required: readonly (readonly [number, number])[],
): number | null {
  let lowest: number | null = null;
  for (const [reqStart, reqEnd] of required) {
    if (reqEnd <= reqStart) continue;
    let cursor = reqStart;
    for (const [covStart, covEnd] of covered) {
      if (covEnd <= cursor) continue;
      if (covStart > cursor) break;
      cursor = Math.max(cursor, covEnd);
      if (cursor >= reqEnd) break;
    }
    if (cursor < reqEnd && (lowest === null || cursor < lowest)) {
      lowest = cursor;
    }
  }
  return lowest;
}

export interface PackedWorkbookSheets {
  sheets: string[];
  sheetsNext: number | undefined;
  deliveredStart: number;
  /** Exclusive end index of the delivered entries (`[start, deliveredEnd)`). */
  deliveredEnd: number;
  /** Total entries in the plan. */
  totalEntries: number;
  /** True when full sheet previews did not fit and framing-only / paged delivery was used. */
  usedFraming: boolean;
}

/**
 * Packs workbook `sheets` into a Tool result within `{ maxTokens, maxBytes }`.
 * When `plan` is provided, automatic paging stops at `plan.autoEnd` (4-part cross-sheet Class 2
 * cap) while explicit `from >= plan.autoEnd` calls still serve past-cap entries up to `entries.length`.
 */
export function packWorkbookSheets(options: {
  sheets: readonly string[];
  framingSheets: readonly string[];
  from: number | undefined;
  buildResult: (sheets: string[], sheetsNext: number | undefined) => unknown;
  plan?: SheetFramingPlan;
  covered?: readonly (readonly [number, number])[];
  /** The rows without figures a check's first part names above its sheets (#3986). */
  withoutFigures?: RowsWithoutFigures;
  maxTokens?: number;
  maxBytes?: number;
}): PackedWorkbookSheets {
  const maxTokens = options.maxTokens ?? SHEET_RESULT_MAX_TOKENS;
  const maxBytes = options.maxBytes ?? SHEET_RESULT_MAX_BYTES;
  const given = (candidateSheets: readonly string[]): string[] =>
    sheetsAsGiven(
      candidateSheets,
      options.from === undefined,
      options.withoutFigures,
      options.plan?.asTyped,
    );
  const fits = (candidateSheets: string[], sheetsNext: number | undefined): boolean =>
    fitsSheetResultBound(
      options.buildResult(given(candidateSheets), sheetsNext),
      maxTokens,
      maxBytes,
    );

  const entries = options.plan ? options.plan.entries : flattenFramingSheets(options.framingSheets);
  const totalEntries = entries.length;
  const autoLimit = options.plan ? options.plan.autoEnd : totalEntries;

  const covered = options.covered ?? [];
  if (options.from === undefined && covered.length === 0) {
    const full = [...options.sheets];
    if (fits(full, undefined)) {
      return {
        sheets: given(full),
        sheetsNext: undefined,
        deliveredStart: 0,
        deliveredEnd: autoLimit,
        totalEntries,
        usedFraming: false,
      };
    }
    const autoAll = formatEntries(entries.slice(0, autoLimit));
    if (fits(autoAll, undefined)) {
      return {
        sheets: given(autoAll),
        sheetsNext: undefined,
        deliveredStart: 0,
        deliveredEnd: autoLimit,
        totalEntries,
        usedFraming: true,
      };
    }
  }

  const from = Math.max(0, Math.floor(options.from ?? 0));
  const limit = options.from === undefined || from < autoLimit ? autoLimit : totalEntries;
  const start = firstUncoveredOffset(covered, [[from, limit]]) ?? Math.max(from, limit);
  if (start >= limit) {
    return {
      sheets: [],
      sheetsNext: undefined,
      deliveredStart: start,
      deliveredEnd: start,
      totalEntries,
      usedFraming: true,
    };
  }

  const gapEnd = covered.find(([startOfRange]) => startOfRange > start)?.[0] ?? limit;
  const partEnd = Math.min(gapEnd, limit);
  const nextGap = firstUncoveredOffset(covered, [[partEnd, limit]]) ?? undefined;
  const remaining = partEnd - start;
  const allRemaining = formatEntries(entries.slice(start, partEnd));
  if (fits(allRemaining, nextGap)) {
    return {
      sheets: given(allRemaining),
      sheetsNext: nextGap,
      deliveredStart: start,
      deliveredEnd: partEnd,
      totalEntries,
      usedFraming: true,
    };
  }

  let lo = 0;
  let hi = remaining - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = formatEntries(entries.slice(start, start + mid));
    if (fits(candidate, start + mid)) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  // On a continuation call (`from !== undefined`), guarantee at least one entry progresses.
  const count = options.from !== undefined && lo === 0 ? 1 : lo;
  const next = start + count;
  return {
    sheets: count > 0 ? given(formatEntries(entries.slice(start, next))) : [],
    sheetsNext: next < partEnd ? next : nextGap,
    deliveredStart: start,
    deliveredEnd: next,
    totalEntries,
    usedFraming: true,
  };
}

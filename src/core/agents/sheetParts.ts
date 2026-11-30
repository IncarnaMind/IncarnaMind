/**
 * Keeps workbook `sheets` context in `check_mind_yourself` and `report_check` within the Tool
 * result bound (#3941, #3974): full previews when they fit, framing rows alone when previews
 * pass the bound, and paged framing parts with `sheetsNext` when even framing rows pass it.
 */
import { estimateTokens } from "../answers/context";

/** Matches `READ_PART_TOKENS` and `#3941` Tool result token bound. */
export const SHEET_RESULT_MAX_TOKENS = 8_000;

/** Matches `#3941` Tool result UTF-8 byte bound (holds across every script and client). */
export const SHEET_RESULT_MAX_BYTES = 32_000;

const MAX_SINGLE_ENTRY_CHARS = 4_000;
const utf8 = new TextEncoder();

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

/** Instruction prepended when workbook framing rows continue in further parts (#3974). */
export const sheetContinuationNotice = (nextOffset: number): string =>
  `Workbook sheets continue in more parts: call check_mind_yourself with mindId and sheetsFrom: ${nextOffset} (and follow each sheetsNext) to read every remaining part before judging.`;

export const SHEET_PARTS_DONE_NOTICE =
  "All workbook sheet parts have been given; judge the sentences and call report_check.";

interface SheetLineEntry {
  header: string;
  line: string;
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
  const rowPrefixMatch = /^(Row \d+: )/.exec(line);
  const prefix = rowPrefixMatch?.[1] ?? "";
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

function flattenFramingSheets(framingSheets: readonly string[]): SheetLineEntry[] {
  const entries: SheetLineEntry[] = [];
  for (const sheet of framingSheets) {
    const lines = sheet.split("\n").filter((line) => line !== "");
    if (lines.length === 0) continue;
    const first = lines[0] ?? "";
    const hasHeader = first.startsWith('Sheet "');
    const header = hasHeader ? first : "";
    const body = hasHeader ? lines.slice(1) : lines;
    if (body.length === 0 && header !== "") {
      entries.push({ header, line: "" });
      continue;
    }
    for (const rawLine of body) {
      for (const piece of splitLongLine(rawLine)) {
        entries.push({ header, line: piece });
      }
    }
  }
  return entries;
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

const SHEET_HEADER_NAME = /^Sheet "([^"]+)"/;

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
    const name = SHEET_HEADER_NAME.exec(firstLine)?.[1];
    if (name && priority.has(name.toUpperCase())) first.push(sheet);
    else rest.push(sheet);
  }
  return [...first, ...rest];
}

export interface PackedWorkbookSheets {
  sheets: string[];
  sheetsNext: number | undefined;
  /** Total flattened framing entries across `framingSheets`, for tracking unread parts (#3974). */
  totalEntries: number;
}

/**
 * Packs workbook `sheets` into a Tool result within `{ maxTokens, maxBytes }`:
 * - On an initial call (`from === undefined`): sends full `sheets` when they fit, else
 *   `framingSheets` whole when they fit, else pages `framingSheets` from offset 0 with `sheetsNext`.
 * - On a continuation call (`from !== undefined`): pages `framingSheets` from `from` with `sheetsNext`
 *   until every framing row of every sheet has been delivered.
 */
export function packWorkbookSheets(options: {
  sheets: readonly string[];
  framingSheets: readonly string[];
  from: number | undefined;
  buildResult: (sheets: string[], sheetsNext: number | undefined) => unknown;
  maxTokens?: number;
  maxBytes?: number;
}): PackedWorkbookSheets {
  const maxTokens = options.maxTokens ?? SHEET_RESULT_MAX_TOKENS;
  const maxBytes = options.maxBytes ?? SHEET_RESULT_MAX_BYTES;
  const fits = (candidateSheets: string[], sheetsNext: number | undefined): boolean =>
    fitsSheetResultBound(options.buildResult(candidateSheets, sheetsNext), maxTokens, maxBytes);

  const entries = flattenFramingSheets(options.framingSheets);
  const totalEntries = entries.length;

  if (options.from === undefined) {
    const full = [...options.sheets];
    if (fits(full, undefined)) return { sheets: full, sheetsNext: undefined, totalEntries };
    const framing = [...options.framingSheets];
    if (fits(framing, undefined)) return { sheets: framing, sheetsNext: undefined, totalEntries };
  }

  const start = Math.max(0, Math.floor(options.from ?? 0));
  if (start >= totalEntries) return { sheets: [], sheetsNext: undefined, totalEntries };

  const remaining = totalEntries - start;
  const allRemaining = formatEntries(entries.slice(start));
  if (fits(allRemaining, undefined)) {
    return { sheets: allRemaining, sheetsNext: undefined, totalEntries };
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
    sheets: count > 0 ? formatEntries(entries.slice(start, next)) : [],
    sheetsNext: next < totalEntries ? next : undefined,
    totalEntries,
  };
}

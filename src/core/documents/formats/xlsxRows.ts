/**
 * The rows of a sheet a workbook keeps out of view, settled once its rows, merges and filters are
 * read: those it strikes through or hides by hand, which people set aside as an earlier version of
 * a row (#1979), and those a filter or a collapsed group hides, which are current rows out of view
 * (#3963). All of them are read; each is named so the text says what the grid alone doesn't.
 */
import { parseCellRef } from "../../../shared/units";
import type { UnreadParts } from "../../api";
import { ExtractionError } from "./errors";
import type { Sheet, Workbook } from "./grid";
import type { OfficePackage } from "./officePackage";
import { child, descendants, elements, parseXml, textOf, type XmlElement } from "./xml";
import { PartTooLargeError } from "./zip";

/** A sheet part that won't inflate or parse: the file is damaged there, not over a limit. */
export const brokenPart = (error: unknown) =>
  error instanceof ExtractionError &&
  error.reason === "unreadable" &&
  !(error instanceof PartTooLargeError);

/** What a sheet's rows need beside them to settle which it sets aside (`setAsideRows`). */
export interface RowFacts {
  /** Rows hidden by hand or by a filter, not by a collapsed group. */
  hidden: readonly number[];
  /** Rows some of whose cells are struck through: the columns of those that aren't. */
  partlyStruck: ReadonlyMap<number, readonly number[]>;
  /** Rows every cell of which is struck through: the columns that hold a value. */
  struckColumns: ReadonlyMap<number, readonly number[]>;
  /** The sheet says a filter hides some of its rows (`<sheetPr filterMode>`). */
  filterMode: boolean;
  /** The sheet's AutoFilter and its Tables', each with a criterion: the ranges they filter. */
  filters: readonly XmlElement[];
}

/**
 * Settles the rows a sheet sets aside, once its merges and filters are read (they follow its
 * rows). A row struck through but for its revision's label is struck through: the label is
 * merged down beside the rows, or written once above struck rows that leave its column empty. A
 * row a filter hides is a current row the filter doesn't match: one inside a filter's range, or
 * any hidden row when the sheet says a filter is on but no range with a criterion is known.
 */
export function setAsideRows(sheet: Sheet, facts: RowFacts): void {
  const labels = new Set<string>();
  for (const merge of sheet.merges) {
    const [from, to] = merge.split(":").map((ref) => parseCellRef(ref));
    if (from && to && to.row > from.row) labels.add(`${from.row}:${from.column}`);
  }
  const labelAbove = (row: number, column: number) => {
    const below = facts.struckColumns.get(row + 1);
    return below !== undefined && !below.includes(column);
  };
  for (const [row, plain] of facts.partlyStruck)
    if (plain.every((column) => labels.has(`${row}:${column}`) || labelAbove(row, column)))
      sheet.struckRows?.add(row);
  const ranges = facts.filters.flatMap((filter) => {
    if (descendants(filter, "filterColumn").length === 0) return [];
    const [from, to] = (filter.attrs.ref ?? "").split(":").map((ref) => parseCellRef(ref));
    return from && to ? [{ header: from.row, last: to.row }] : [];
  });
  const filtered = (row: number) =>
    ranges.length === 0
      ? facts.filterMode
      : ranges.some((range) => row > range.header && row <= range.last);
  for (const row of facts.hidden) (filtered(row) ? sheet.filteredRows : sheet.hiddenRows)?.add(row);
}

/** The AutoFilters of a sheet's Tables, which their own parts hold (`xl/tables/table1.xml`). */
export async function tableFilters(pkg: OfficePackage, part: string): Promise<XmlElement[]> {
  const { zip } = pkg;
  const filters: XmlElement[] = [];
  for (const { target, type } of (await pkg.internalRelationships(part)).values()) {
    const xml = type.endsWith("/table") && zip.has(target) ? await zip.readText(target) : undefined;
    const filter = xml ? child(parseXml(xml), "autoFilter") : undefined;
    if (filter) filters.push(filter);
  }
  return filters;
}

const isSpace = (code: number) =>
  code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c;

/** Last 512 characters of `tail + chunk`, collapsing trailing whitespace to one space in linear time. */
function appendTail(tail: string, chunk: string): string {
  let end = chunk.length;
  while (end > 0 && isSpace(chunk.charCodeAt(end - 1))) end--;
  if (end === 0) return tail === "" || tail.endsWith(" ") ? tail : `${tail} `.slice(-512);
  const hadSpace = end < chunk.length;
  const kept = chunk.slice(Math.max(0, end - 512), end);
  const combined = kept.length >= 512 ? kept : tail + kept;
  const trimmed = hadSpace ? `${combined} ` : combined;
  return trimmed.slice(-512);
}

/** Strips trailing whitespace and complete XML comments from `text` in linear time. */
function stripTrailingComments(text: string): string {
  let end = text.length;
  while (end > 0) {
    while (end > 0 && isSpace(text.charCodeAt(end - 1))) end--;
    if (end >= 3 && text.startsWith("-->", end - 3)) {
      const open = text.lastIndexOf("<!--", end - 3);
      if (open < 0) break;
      end = open;
      continue;
    }
    break;
  }
  return text.slice(0, end);
}

/**
 * A part's text chunks, passed through, with whether the part ended with its `root` element closed:
 * a part cut short, as a damaged file's is, ends inside its rows or strings and loses the rest.
 */
export function watchedChunks(
  chunks: AsyncIterable<string>,
  root = "worksheet",
): {
  chunks: AsyncIterable<string>;
  whole: () => boolean;
} {
  const close = new RegExp(`</(?:[\\w.-]+:)?${root}\\s*>$`);
  const empty = new RegExp(`<(?:[\\w.-]+:)?${root}(?:\\s[^>]*)?/>$`);
  let tail = "";
  return {
    chunks: (async function* () {
      for await (const chunk of chunks) {
        tail = appendTail(tail, chunk);
        yield chunk;
      }
    })(),
    whole: () => {
      const ended = stripTrailingComments(tail);
      return close.test(ended) || empty.test(ended);
    },
  };
}

/**
 * The rows a workbook's formulas can't read: those past a limit, and each damaged sheet's from
 * the first row not read whole, so a formula that reads them names the sheet as not read rather
 * than working with blanks (#3963).
 */
export function cutRows(
  rowsCut: readonly { sheet: string; from: number }[],
  damaged: ReadonlyMap<string, number>,
): { cut?: { sheet: string; from: number }[] } {
  const cut = [...rowsCut, ...[...damaged].map(([sheet, from]) => ({ sheet, from }))];
  return cut.length > 0 ? { cut } : {};
}

/** The parts of the workbook that weren't read, for the unread list (#740); null when all of it was. */
export function unreadPartsOf(workbook: Workbook): UnreadParts | null {
  const {
    hiddenSheets,
    rowsCut,
    sheetsNotRead,
    damagedSheets = [],
    chartSheetsNotRead = [],
    notWorkedFormulas = 0,
  } = workbook;
  return hiddenSheets.length === 0 &&
    rowsCut.length === 0 &&
    sheetsNotRead.length === 0 &&
    damagedSheets.length === 0 &&
    chartSheetsNotRead.length === 0 &&
    notWorkedFormulas === 0
    ? null
    : {
        hiddenSheets,
        rowsCut,
        sheetsNotRead,
        ...(damagedSheets.length > 0 && { damagedSheets }),
        ...(chartSheetsNotRead.length > 0 && { chartSheets: chartSheetsNotRead }),
        ...(notWorkedFormulas > 0 && { notWorkedFormulas }),
      };
}

/**
 * Throws as a broken part does where a cell of `row` holds a shared string past those read, from
 * a string table cut short (#3963): the cell would read as blank, and a count over it be wrong.
 */
export function wordsKept(row: XmlElement, shared: readonly string[]): void {
  const lost = elements(row).some((c) => {
    if (c.attrs.t !== "s") return false;
    const v = child(c, "v");
    if (!v) return false;
    const raw = textOf(v).trim();
    if (raw === "") return false;
    const index = Number(raw);
    return !Number.isInteger(index) || index < 0 || index >= shared.length;
  });
  if (lost) throw new ExtractionError("unreadable", "A cell's shared string was cut off.");
}

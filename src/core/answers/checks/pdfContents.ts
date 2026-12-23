/**
 * A PDF's list of contents, which its check doesn't ask (#4992). An entry is told from a figure
 * after dots by its number, which says where its title is; a line in doubt is asked, since one left
 * out is a figure nobody checked.
 */
import type { TableGrid } from "../../documents/tables";
import type { DocumentPage } from "./claims";
import { filledLines, type ReadPart, squeezed } from "./pdfLines";

/** A line that ends in a page's number, after dots or a space. */
const ENTRY = /^(?<title>.*[^\s.·…⋯_—–-])(?<gap>[\s.·…⋯_—–-]+)(?<number>\d{1,4}|[ivxlc]+)$/iu;
const LEADERS = /[.·…⋯_](?:\s*[.·…⋯_]){2}|[…⋯]/u;
/** What stands before the digits of a decimal, "1.5", and of an amount below zero, "–412". */
const PART_OF_AN_AMOUNT = /^[.·]$|(?:^|[^—–-])[—–-]$/u;
const ROMAN = /^(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/u;
const ROMAN_DIGITS: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
/** Puts the pages numbered in roman, a book's first, before page 1. */
const BEFORE_PAGE_1 = 10_000;
/** Between two entries of a Chinese list, whose lines a page's stored text runs together. */
const RUN_TOGETHER = /(?<=[.·…⋯_]{2}\s*\d{1,4})\s*(?=\p{Script=Han})/u;
/** This many entries make a list of contents. */
const SEVERAL = 3;
/** A heading runs over this many lines at most. */
const TITLE_LINES = 3;

interface Entry {
  title: string;
  /** As the list prints it. */
  number: string;
  order: number;
  leaders: boolean;
}

function orderOf(number: string): number | null {
  if (/^\d+$/u.test(number)) return Number(number);
  if (!ROMAN.test(number)) return null;
  const digits = [...number].map((each) => ROMAN_DIGITS[each] ?? 0);
  const value = digits.reduce(
    (sum, each, at) => sum + (each < (digits[at + 1] ?? 0) ? -each : each),
    0,
  );
  return value - BEFORE_PAGE_1;
}

function entryOf(line: string): Entry | null {
  const found = ENTRY.exec(line.trim())?.groups;
  const { title = "", gap = "", number = "" } = found ?? {};
  if (!/\p{L}/u.test(title) || LEADERS.test(title) || PART_OF_AN_AMOUNT.test(gap)) return null;
  const order = orderOf(number.toLowerCase());
  if (order === null) return null;
  return {
    title: squeezed(title),
    number: number.toLowerCase(),
    order,
    leaders: LEADERS.test(gap),
  };
}

/** A line of a part of a page, or a piece of one whose lines run together. */
interface Line {
  text: string;
  page: number;
  entry: Entry | null;
  /** The piece of the same line after it. */
  next?: Line;
}

/** Each line that stands on a page, by its words, with those pages. */
function titlesOf(pages: readonly DocumentPage[]): ReadonlyMap<string, ReadonlySet<number>> {
  const titles = new Map<string, Set<number>>();
  for (const { page, text } of pages) {
    const lines = filledLines(text).map(squeezed);
    for (let at = 0; at < lines.length; at++) {
      for (let count = 1; count <= TITLE_LINES && at + count <= lines.length; count++) {
        const title = lines.slice(at, at + count).join("");
        titles.set(title, (titles.get(title) ?? new Set<number>()).add(page));
      }
    }
  }
  return titles;
}

/** The entries among `lines` that stand in a list of contents, by the pages their numbers name. */
function contentsOf(pages: readonly DocumentPage[], lines: readonly Line[]): ReadonlySet<Line> {
  const entries = lines.flatMap((line) => (line.entry ? [{ ...line.entry, line }] : []));
  const contents = new Set<Line>();
  if (entries.length < SEVERAL) return contents;
  const titles = titlesOf(pages);
  const printed = new Map(
    pages.map(({ page, label }) => [page, label?.printed?.toLowerCase() ?? null]),
  );
  const named = new Set<number>();
  const shifted = new Map<number, Set<number>>();
  entries.forEach(({ title, number, order, line }, index) => {
    if (line.next && !line.next.entry) return;
    const places = [...(titles.get(title) ?? [])].filter((page) => page !== line.page);
    if (places.some((page) => printed.get(page) === number)) named.add(index);
    else
      for (const page of places.filter((each) => !printed.get(each)))
        shifted.set(order - page, (shifted.get(order - page) ?? new Set<number>()).add(index));
  });

  const addList = (found: readonly number[]) => {
    if (found.length < SEVERAL) return;
    const isFound = new Set(found.map((index) => entries[index]?.line));
    found.forEach((index, at) => {
      const [entry, after] = [entries[index], entries[found[at + 1] ?? -1]];
      if (!entry) return;
      contents.add(entry.line);
      if (!after) return;
      for (const between of entries.slice(index + 1, found[at + 1])) {
        const fits = between.order >= entry.order && between.order <= after.order;
        const ends = !between.line.next || isFound.has(between.line.next);
        if (between.leaders && fits && ends) contents.add(between.line);
      }
    });
  };
  // Where no page prints its number, one shift holds for the whole list: page 1 is the PDF's fifth.
  for (const byPlace of shifted.size > 0 ? shifted.values() : [new Set<number>()]) {
    let list: number[] = [];
    for (const index of [...named, ...byPlace].sort((a, b) => a - b)) {
      const [last, entry] = [entries[list.at(-1) ?? -1], entries[index]];
      if (!entry) continue;
      if (last && (entry.order < last.order || entry.line.page > last.line.page + 1)) {
        addList(list);
        list = [];
      }
      list.push(index);
    }
    addList(list);
  }
  return contents;
}

const cellsLine = (cells: readonly string[]): string => cells.filter(Boolean).join(" ");

/** Each page's `parts` without the lines of its list of contents. */
export function withoutContents(
  pages: readonly DocumentPage[],
  parts: readonly (readonly ReadPart[])[],
): ReadPart[][] {
  const linesIn = new Map<ReadPart, Line[][]>();
  pages.forEach(({ page, kind }, at) => {
    if (kind !== "page") return;
    for (const part of parts[at] ?? []) {
      const texts =
        part.kind === "text"
          ? part.text.split("\n").map((line) => line.split(RUN_TOGETHER))
          : [part.grid.headings, ...part.grid.rows.map(({ cells }) => cells)].map((cells) => [
              cellsLine(cells),
            ]);
      const lines = texts.map((pieces) =>
        pieces.map((text): Line => ({ text, page, entry: entryOf(text) })),
      );
      for (const pieces of lines)
        pieces.forEach((piece, index) => {
          const next = pieces[index + 1];
          if (next) piece.next = next;
        });
      linesIn.set(part, lines);
    }
  });
  const contents = contentsOf(pages, [...linesIn.values()].flat(2));
  return parts.map((each) =>
    each.flatMap((part) => withoutLines(part, linesIn.get(part) ?? [], contents)),
  );
}

function withoutLines(
  part: ReadPart,
  lines: readonly (readonly Line[])[],
  contents: ReadonlySet<Line>,
): ReadPart[] {
  if (!lines.flat().some((line) => contents.has(line))) return [part];
  if (part.kind === "text") {
    const printed = part.text.split("\n");
    const kept = lines.flatMap((pieces, index) =>
      pieces.some((piece) => contents.has(piece))
        ? pieces.filter((piece) => !contents.has(piece)).map(({ text }) => text)
        : (printed[index] ?? []),
    );
    const text = kept.join("\n");
    return text.trim() === "" ? [] : [{ ...part, text }];
  }
  const isListed = (row: number) => lines[row]?.some((line) => contents.has(line)) === true;
  const grid: TableGrid = {
    ...part.grid,
    headings: isListed(0) ? part.grid.headings.map(() => "") : part.grid.headings,
    rows: part.grid.rows.filter((_, index) => !isListed(index + 1)),
  };
  if (grid.rows.length > 0) return [{ kind: "table", grid }];
  const headings = cellsLine(grid.headings);
  return headings === "" ? [] : [{ kind: "text", text: headings }];
}

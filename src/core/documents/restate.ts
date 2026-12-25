/**
 * Where a quote of a Document stands, and how it reads, once the same file was read again by a
 * newer reader (#5198). The place decides, not the words: a cell is the cell it was, whatever
 * number its Unit has now, and other text is what stands between the lines on either side of it.
 */

import { locationOf } from "../../shared/locations";
import { cleanQuote } from "../../shared/quotedSpans";
import type { TextRange } from "../../shared/quoteMatch";
import { readableQuoteText } from "../../shared/readableQuote";
import type { RestatedPlace } from "../../shared/restated";
import { joinUnits, quoteInUnits } from "../../shared/unitQuotes";
import { type Anchor, anchorsOf, parseCellRef, repeatedLines } from "../../shared/units";
import { changedParts, wordCount } from "../answers/changedWords";
import type { PageText } from "./passages";

export type QuotePlace = Pick<RestatedPlace, "quote" | "pageFrom" | "pageTo">;

export interface Restated {
  now: RestatedPlace;
  reworded: boolean;
  leftOut: boolean;
}

/** The two readings of a Document's file, ready to look its quotes up in. */
export interface Readings {
  was: readonly PageText[];
  now: readonly PageText[];
}

const unitsAt = (units: readonly PageText[], { pageFrom, pageTo }: QuotePlace) =>
  pageFrom === null || pageTo === null
    ? units
    : units.filter(({ page }) => page !== null && page >= pageFrom && page <= pageTo);

const placed = (units: readonly PageText[], quote: string): RestatedPlace | null => {
  const found = quoteInUnits(units, quote);
  return found
    ? {
        quote,
        pageFrom: units[0]?.page ?? null,
        pageTo: units.at(-1)?.page ?? null,
        location: locationOf(units, found),
      }
    : null;
};

/** At least this share of its words stays for longer text to be the quote's own, changed. */
const LEAST_KEPT = 0.5;
/** A place this short is the quote's though none of its words stayed: "1899-12-30 14:03", "14:03". */
const SHORT_PLACE = 80;
/** A quote of fewer words can stand anywhere: only a longer one is followed to where it moved. */
const LEAST_TO_FOLLOW = 5;
/** Lines on either side further apart than this don't tell the place. */
const LONGEST_STRETCH = 20_000;

/**
 * The quote's place in the new reading; null where the earlier one didn't hold it, and where its
 * place can't be told or is gone.
 */
export function restate(readings: Readings, cited: QuotePlace): Restated | null {
  const units = unitsAt(readings.was, cited);
  const found = quoteInUnits(units, cleanQuote(cited.quote));
  if (!found) return null;
  if (units[0]?.kind !== "rows") return restateText(readings, units, found, cited);
  return units[0].label?.sheet === undefined
    ? restateLines(readings, units, found, cited)
    : restateCells(readings.now, units, found, cited);
}

interface QuotedCell {
  key: string;
  row: number;
  repeated: boolean;
  start: number;
  end: number;
  text: string;
}

/** Every cell of consecutive Units of a sheet, with where its text is in theirs joined. */
function cellsOf(units: readonly PageText[]): QuotedCell[] {
  const { starts } = joinUnits(units);
  return units.flatMap((unit, index) => {
    const own = new Set((unit.label?.rows ?? []).slice(repeatedLines(unit.label)));
    return anchorsOf(unit).flatMap((anchor: Anchor) => {
      const cell = parseCellRef(anchor.target);
      if (!cell) return [];
      const start = (starts[index] ?? 0) + anchor.start;
      return [
        {
          key: anchor.target,
          row: cell.row,
          repeated: !own.has(cell.row),
          start,
          end: (starts[index] ?? 0) + anchor.end,
          text: unit.text.slice(anchor.start, anchor.end),
        },
      ];
    });
  });
}

function restateCells(
  now: readonly PageText[],
  units: readonly PageText[],
  found: readonly TextRange[],
  cited: QuotePlace,
): Restated | null {
  const sheet = units[0]?.label?.sheet;
  const quoted = found.map((range) =>
    cellsOf(units).filter((cell) => cell.start < range.end && cell.end > range.start),
  );
  const cells = quoted.flat();
  const own = cells.filter((cell) => !cell.repeated);
  const rows = new Set((own.length > 0 ? own : cells).map((cell) => cell.row));
  const at = now.filter(
    ({ label }) =>
      label?.sheet === sheet &&
      (label?.rows ?? []).slice(repeatedLines(label)).some((row) => rows.has(row)),
  );
  if (at.length === 0) return null;
  const before = locationOf(units, found);
  const kept = placed(at, cited.quote);
  const sameCells =
    kept?.location?.kind === "rows" &&
    before?.kind === "rows" &&
    kept.location.from === before.from &&
    kept.location.to === before.to &&
    kept.location.columns?.from === before.columns?.from &&
    kept.location.columns?.to === before.columns?.to;
  if (sameCells) return { now: kept, reworded: false, leftOut: false };

  const { text } = joinUnits(at);
  const here = cellsOf(at);
  const standing = (cell: QuotedCell | undefined) =>
    cell &&
    (here.find((each) => each.key === cell.key && each.repeated === cell.repeated) ??
      here.find((each) => each.key === cell.key));
  const pieces = quoted.flatMap((of, index) => {
    const range = found[index] as TextRange;
    const still = of.filter((cell) => standing(cell));
    const [first, last] = [still[0], still.at(-1)];
    const [from, to] = [standing(first), standing(last)];
    if (!first || !last || !from || !to || to.end < from.start) return [];
    // A quote can start and end inside a cell: it does still where the cell reads as it did.
    const start = from.text === first.text ? Math.max(0, range.start - first.start) : 0;
    const end = to.text === last.text ? Math.max(0, last.end - range.end) : 0;
    return [readableQuoteText(text.slice(from.start + start, to.end - end))];
  });
  if (pieces.length < quoted.length) return null;
  const read = placed(at, pieces.join(" … "));
  return read && { now: read, reworded: true, leftOut: false };
}

const readRows = new WeakMap<readonly PageText[], ReadonlyMap<number, string>>();

/** Each own row of a CSV: its words alone, whatever parted them into cells. */
function wordsByRow(units: readonly PageText[]): ReadonlyMap<number, string> {
  const read = readRows.get(units);
  if (read) return read;
  const rows = new Map<number, string>();
  for (const { row, repeated, text } of cellsOf(units))
    if (!repeated) rows.set(row, (rows.get(row) ?? "") + text.replace(/[^\p{L}\p{N}]+/gu, ""));
  readRows.set(units, rows);
  return rows;
}

/**
 * A CSV's rows have no numbers of their own: they shift where a line break in a cell ended a row,
 * or its first line only names the separator. A row is the one that has its words.
 */
function restateLines(
  readings: Readings,
  units: readonly PageText[],
  found: readonly TextRange[],
  cited: QuotePlace,
): Restated | null {
  const touched = cellsOf(units).filter((cell) =>
    found.some((range) => cell.start < range.end && cell.end > range.start),
  );
  const own = touched.filter((cell) => !cell.repeated);
  const quoted = [...new Set((own.length > 0 ? own : touched).map((cell) => cell.row))];
  const [was, now] = [wordsByRow(readings.was), wordsByRow(readings.now)];
  const rows = quoted.map((row) => {
    const words = was.get(row) ?? "";
    if (words === "") return undefined;
    const holding = (among: ReadonlyMap<number, string>) =>
      [...among].filter(([, each]) => each.includes(words)).map(([number]) => number);
    const [before, after] = [holding(was), holding(now)];
    return before.length === after.length ? after[before.indexOf(row)] : undefined;
  });
  const [first, last] = [rows[0], rows.at(-1)];
  if (first === undefined || last === undefined || rows.includes(undefined)) return null;
  const at = readings.now.filter(({ label }) =>
    (label?.rows ?? []).slice(repeatedLines(label)).some((row) => row >= first && row <= last),
  );
  const kept = placed(at, cited.quote);
  if (kept?.location?.kind === "rows" && kept.location.from === first && kept.location.to === last)
    return { now: kept, reworded: false, leftOut: false };
  const cells = cellsOf(at).filter(({ row, repeated }) => !repeated && row >= first && row <= last);
  const text = joinUnits(at).text.slice(cells[0]?.start, cells.at(-1)?.end);
  const read = placed(at, readableQuoteText(text));
  return read && { now: read, reworded: true, leftOut: false };
}

const linesOf = (text: string): { start: number; end: number; text: string }[] => {
  let start = 0;
  return text.split("\n").map((line) => {
    const at = start;
    start += line.length + 1;
    return { start: at, end: at + line.length, text: line.trim() };
  });
};

const countsOf = (lines: readonly { text: string }[]) => {
  const counts = new Map<string, number>();
  for (const { text } of lines) counts.set(text, (counts.get(text) ?? 0) + 1);
  return counts;
};

/**
 * What stands between the nearest lines before and after a quote that each reading holds once:
 * the same stretch of the file in both.
 */
function sameStretch(was: string, now: string, quote: TextRange) {
  const [before, after] = [linesOf(was), linesOf(now)];
  const [counted, countedNow] = [countsOf(before), countsOf(after)];
  const inNow = new Map(after.map((line) => [line.text, line]));
  const once = (line: { text: string }) =>
    line.text !== "" && counted.get(line.text) === 1 && countedNow.get(line.text) === 1;
  const above = before.findLast((line) => line.end <= quote.start && once(line));
  const below = before.find((line) => line.start >= quote.end && once(line));
  const from = above ? (inNow.get(above.text)?.end ?? 0) : 0;
  const to = below ? (inNow.get(below.text)?.start ?? now.length) : now.length;
  const start = above?.end ?? 0;
  const end = below?.start ?? was.length;
  if (to < from || end - start > LONGEST_STRETCH || to - from > LONGEST_STRETCH) return null;
  return { was: { start, end }, now: { start: from, end: to } };
}

function restateText(
  { was, now }: Readings,
  units: readonly PageText[],
  found: readonly TextRange[],
  cited: QuotePlace,
): Restated | null {
  // A PDF's page is the page it was: its words never move to another.
  const paged = units[0]?.kind === "page" || units[0]?.kind === undefined;
  const sameUnits = unitsAt(now, cited);
  const pathOf = (each: readonly PageText[]) =>
    JSON.stringify(each.map(({ label }) => [label?.path ?? null, label?.part ?? null]));
  const stands = placed(sameUnits, cited.quote);
  if (stands && (paged || pathOf(sameUnits) === pathOf(units))) {
    return { now: stands, reworded: false, leftOut: false };
  }
  if (sameUnits.length === 0 && paged) return null;

  const [earlier, later] = paged ? [units, sameUnits] : [was, now];
  const old = joinUnits(earlier);
  const next = joinUnits(later);
  const offset = paged ? 0 : (old.starts[was.indexOf(units[0] as PageText)] ?? 0);
  const quote = {
    start: offset + (found[0]?.start ?? 0),
    end: offset + (found.at(-1)?.end ?? 0),
  };
  const stretch = sameStretch(old.text, next.text, quote);
  if (!stretch) return null;
  const at = later.filter((unit, index) => {
    const start = next.starts[index] ?? 0;
    return start <= stretch.now.end && start + unit.text.length >= stretch.now.start;
  });
  const citedAt = (words: string): RestatedPlace | null => {
    if (paged) return placed(later, words);
    for (const size of [1, 2]) {
      for (let first = 0; first + size <= at.length; first++) {
        const place = placed(at.slice(first, first + size), words);
        if (place) return place;
      }
    }
    return null;
  };
  const moved = paged ? null : citedAt(cited.quote);
  if (moved) return { now: moved, reworded: false, leftOut: false };

  const stretchText = old.text.slice(stretch.was.start, stretch.was.end);
  const parts = changedParts(
    stretchText,
    next.text.slice(stretch.now.start, stretch.now.end),
    quote.start - stretch.was.start,
    quote.end - stretch.was.start,
  );
  const wordsOf = (kinds: readonly string[]) =>
    parts
      .filter(({ kind }) => kinds.includes(kind))
      .map(({ text }) => text)
      .join("");
  const words = readableQuoteText(wordsOf(["same", "added"]));
  const quoted = old.text.slice(quote.start, quote.end);
  const kept = wordCount(wordsOf(["same"])) >= wordCount(quoted) * LEAST_KEPT;
  const elsewhere =
    paged || kept || wordCount(quoted) < LEAST_TO_FOLLOW
      ? []
      : later.flatMap((unit) => placed([unit], cited.quote) ?? []);
  if (elsewhere.length === 1 && elsewhere[0])
    return { now: elsewhere[0], reworded: false, leftOut: false };
  const alone = stretchText.trim() === quoted.trim() && quoted.length <= SHORT_PLACE;
  const read = words !== "" && (kept || alone) ? citedAt(words) : null;
  if (read) return { now: read, reworded: true, leftOut: false };
  if (!paged && at.length === 0) return null;
  const { pageFrom, pageTo } = paged
    ? cited
    : { pageFrom: at[0]?.page ?? null, pageTo: at[0]?.page ?? null };
  return {
    now: { quote: cited.quote, pageFrom, pageTo, location: locationOf(units, found) },
    reworded: false,
    leftOut: true,
  };
}

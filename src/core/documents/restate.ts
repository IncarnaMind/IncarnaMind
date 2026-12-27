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
import { joinUnits } from "../../shared/unitQuotes";
import type { UnitTable } from "../../shared/units";
import { changedParts, wordCount } from "../answers/changedWords";
import type { PageText } from "./passages";
import { placed, quoteNear, type Readings, type Restated } from "./restatePlace";
import { citedStretch, restateCells, restateLines } from "./restateRows";

const unitsAt = (units: readonly PageText[], { pageFrom, pageTo }: RestatedPlace) =>
  pageFrom === null || pageTo === null
    ? units
    : units.filter(({ page }) => page !== null && page >= pageFrom && page <= pageTo);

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
export function restate(readings: Readings, cited: RestatedPlace): Restated | null {
  const units = unitsAt(readings.was, cited);
  const found = quoteNear(units, cleanQuote(cited.quote), citedStretch(units, cited));
  if (!found) return null;
  if (units[0]?.kind !== "rows") return restateText(readings, units, found, cited);
  return units[0].label?.sheet === undefined
    ? restateLines(readings, units, found, cited)
    : restateCells(readings.now, units, found, cited);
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

function diffTables(was: readonly UnitTable[], now: readonly UnitTable[]): UnitTable[] {
  const counts = (tables: readonly UnitTable[]) => {
    const map = new Map<string, number>();
    for (const table of tables) {
      const key = JSON.stringify(table);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  };
  const inNow = counts(now);
  const inWas = counts(was);
  const changed: UnitTable[] = [];
  for (const table of was) {
    const key = JSON.stringify(table);
    const left = inNow.get(key) ?? 0;
    if (left > 0) inNow.set(key, left - 1);
    else changed.push(table);
  }
  for (const table of now) {
    const key = JSON.stringify(table);
    const left = inWas.get(key) ?? 0;
    if (left > 0) inWas.set(key, left - 1);
    else changed.push(table);
  }
  return changed;
}

const BETWEEN_TABLE_CELLS = /^[ \t]*$/;

function rowSpanIn(text: string, cells: readonly string[], from: number): TextRange | null {
  const [first, ...rest] = cells;
  if (first === undefined) return null;
  for (let start = text.indexOf(first, from); start >= 0; start = text.indexOf(first, start + 1)) {
    let end = start + first.length;
    const fits = rest.every((cell) => {
      const at = text.indexOf(cell, end);
      if (at < 0 || !BETWEEN_TABLE_CELLS.test(text.slice(end, at))) return false;
      end = at + cell.length;
      return true;
    });
    if (fits) return { start, end };
  }
  return null;
}

function tableSpanIn(text: string, table: UnitTable): TextRange | null {
  const rows = [
    ...(table.headings.some((cell) => cell.trim() !== "") ? [table.headings] : []),
    ...table.rows,
  ];
  let first: number | null = null;
  let last = -1;
  let from = 0;
  for (const row of rows) {
    const cells = row.map((cell) => cell.trim()).filter((cell) => cell !== "");
    if (cells.length === 0) continue;
    const found = rowSpanIn(text, cells, from);
    if (!found) continue;
    if (first === null) first = found.start;
    last = found.end;
    from = found.end;
  }
  return first !== null && last > first ? { start: first, end: last } : null;
}

/** Whether any table whose stored labels or rows changed covers `found` in `wasUnits`. */
function tablesChangedAt(
  wasUnits: readonly PageText[],
  nowUnits: readonly PageText[],
  found: readonly TextRange[],
): boolean {
  const keys = (units: readonly PageText[]) =>
    units.map((unit) => JSON.stringify(unit.label?.tables ?? null));
  const wasKeys = keys(wasUnits);
  const nowKeys = keys(nowUnits);
  if (wasKeys.length === nowKeys.length && wasKeys.every((key, i) => key === nowKeys[i]))
    return false;
  const { starts } = joinUnits(wasUnits);
  const count = Math.max(wasUnits.length, nowUnits.length);
  for (let i = 0; i < count; i++) {
    if (wasKeys[i] === nowKeys[i]) continue;
    const wasUnit = wasUnits[i];
    if (!wasUnit) continue;
    const offset = starts[i] ?? 0;
    const changed = diffTables(wasUnit.label?.tables ?? [], nowUnits[i]?.label?.tables ?? []);
    for (const table of changed) {
      const span = tableSpanIn(wasUnit.text, table);
      if (!span) continue;
      const start = offset + span.start;
      const end = offset + span.end;
      if (found.some((range) => range.start < end && range.end > start)) return true;
    }
  }
  return false;
}

function restateText(
  { was, now }: Readings,
  units: readonly PageText[],
  found: readonly TextRange[],
  cited: RestatedPlace,
): Restated | null {
  // A PDF's page is the page it was: its words never move to another.
  const paged = units[0]?.kind === "page" || units[0]?.kind === undefined;
  const sameUnits = unitsAt(now, cited);
  const pathOf = (each: readonly PageText[]) =>
    JSON.stringify(each.map(({ label }) => [label?.path ?? null, label?.part ?? null]));
  const stands = placed(sameUnits, cited.quote);
  if (stands && (paged || pathOf(sameUnits) === pathOf(units))) {
    return { now: stands, reworded: tablesChangedAt(units, sameUnits, found), leftOut: false };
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

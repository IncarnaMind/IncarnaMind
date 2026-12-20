/**
 * A quote copied with the values IncarnaMind filled in a sheet's blank formula cells (#3963),
 * found in the text with them filled and read back as the file holds the cells.
 */
import { joinUnits, numbersIn } from "../../shared/locations";
import { findQuote, type MatchOptions, type TextRange } from "../../shared/quoteMatch";
import type { Steps } from "../../shared/quoteWindowScan";
import { findQuoteInWindows, foundOnce } from "../../shared/quoteWindows";
import type { UnitText } from "../../shared/units";
import { fillLine, fillsOf } from "./workedCells";

/** Joined text with cells filled, and where each of its places is in the text as stored. */
export interface FilledText {
  text: string;
  stored: (at: number) => number;
}

/**
 * The text of `units` joined by line breaks (see `joinUnits`) with their blank formula cells
 * filled; null when they fill none.
 */
export function filledJoined(units: readonly UnitText[]): FilledText | null {
  const puts: { at: number; length: number }[] = [];
  let text = "";
  units.forEach((unit, index) => {
    if (index > 0) text += "\n";
    const fills = fillsOf(unit);
    unit.text.split("\n").forEach((line, lineIndex) => {
      if (lineIndex > 0) text += "\n";
      const inserts = fillLine(line, fills?.inLines.get(lineIndex), 0, true);
      let last = 0;
      for (const insert of inserts) {
        text += line.slice(last, insert.at);
        puts.push({ at: text.length, length: insert.text.length });
        text += insert.text;
        last = insert.at;
      }
      text += line.slice(last);
    });
  });
  if (puts.length === 0) return null;
  const stored = (at: number) => {
    let back = 0;
    for (const put of puts) {
      if (put.at >= at) break;
      back += Math.min(put.length, at - put.at);
    }
    return at - back;
  };
  return { text, stored };
}

function trimRange(stored: string, start: number, end: number): TextRange {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(stored[s] ?? "")) s++;
  while (e > s && /\s/.test(stored[e - 1] ?? "")) e--;
  return { start: s, end: e };
}

const sameRanges = (a: readonly TextRange[], b: readonly TextRange[]) =>
  a.length === b.length &&
  a.every((range, index) => range.start === b[index]?.start && range.end === b[index]?.end);

/**
 * Where a quote found in the filled text of `units` (`ranges`, in `filled.text`) is in their text
 * as stored, and that text: a quote copied with the values IncarnaMind filled in read as the file
 * holds it. Null when any part of it is only filled values; multi-part quotes keep their ellipsis.
 */
export function storedReading(
  filled: FilledText,
  stored: string,
  ranges: readonly { start: number; end: number }[],
): { quote: string; ranges: { start: number; end: number }[] } | null {
  const mapped = ranges.map((range) =>
    trimRange(stored, filled.stored(range.start), filled.stored(range.end)),
  );
  const parts = mapped.map((range) => stored.slice(range.start, range.end));
  // Any part made only of filled values holds none of the file's text.
  if (parts.length === 0 || parts.some((part) => part === "")) return null;
  return { quote: parts.join(" … "), ranges: mapped };
}

/** `quote` as `units` hold it when it was copied with the values they fill; null when it wasn't. */
export function quoteWithoutWorkedValues(
  units: readonly UnitText[],
  quote: string,
  options: Pick<MatchOptions, "lostLigatures">,
): string | null {
  const filled = filledJoined(units);
  if (!filled) return null;
  const matchOpts = { ...options, numbers: numbersIn(units) };
  const ranges = findQuote(filled.text, quote, matchOpts);
  if (!ranges) return null;
  const stored = joinUnits(units).text;
  const reading = storedReading(filled, stored, ranges);
  if (!reading) return null;
  // Stripping worked-out values must still resolve to the same place, never an earlier row.
  const resolved = findQuote(stored, reading.quote, matchOpts);
  return resolved && sameRanges(resolved, reading.ranges) ? reading.quote : null;
}

/**
 * The first of `readings` found in `text`, the text of `units` joined, with their blank formula
 * cells filled, a window at a time (`findQuoteInWindows`), and read back as `text` holds it; a
 * place in `rejectedStarts`, of `text`, is passed over, and a reading found `once` is refused
 * when it is in a second place too.
 */
export function* findFilledQuoteInWindows(
  text: string,
  units: readonly UnitText[],
  readings: readonly { quote: string; once?: boolean }[],
  options: Pick<MatchOptions, "lostLigatures" | "numbers">,
  rejectedStarts: readonly number[],
): Steps<{ quote: string; ranges: TextRange[] } | null> {
  const filled = filledJoined(units);
  if (!filled) return null;
  const opts: MatchOptions = {
    ...options,
    ...(rejectedStarts.length > 0 && {
      acceptMatch: (ranges: readonly TextRange[]) =>
        !rejectedStarts.includes(filled.stored(ranges[0]?.start ?? -1)),
    }),
  };
  const storedOpts: MatchOptions = {
    ...options,
    ...(rejectedStarts.length > 0 && {
      acceptMatch: (ranges: readonly TextRange[]) =>
        !rejectedStarts.includes(ranges[0]?.start ?? -1),
    }),
  };
  const tried = new Set<string>();
  for (const { quote, once } of readings) {
    if (quote === "" || tried.has(quote)) continue;
    tried.add(quote);
    const found = yield* findQuoteInWindows(filled.text, quote, opts);
    const stored = found && storedReading(filled, text, found);
    if (!stored) continue;
    // A reading that names no column, found in a second place, may be another row's.
    if (once && !(yield* foundOnce(filled.text, quote, found, options))) return null;
    // Stripping worked-out values must still resolve to the same place, never an earlier row.
    const resolved = yield* findQuoteInWindows(text, stored.quote, storedOpts);
    if (!resolved || !sameRanges(resolved, stored.ranges)) continue;
    return stored;
  }
  return null;
}

/**
 * A sheet's formulas the file saved no result for, as the text an agent reads gives them (#3963).
 * Stored, such a cell is blank, and an agent read the blank as nothing there. Given out, it holds
 * what IncarnaMind worked it out to (`label.worked`), or "[no saved value]" where it couldn't, as
 * the sheet view shows a dash; a line above says once how many were worked out. The values are
 * the reading's, never a quote's: a quote copied with them is found where the file holds the cell
 * blank (`storedReading`).
 */
import { joinUnits, numbersIn } from "../../shared/locations";
import { findQuote, type MatchOptions, type TextRange } from "../../shared/quoteMatch";
import type { Steps } from "../../shared/quoteWindowScan";
import { findQuoteInWindows, foundOnce } from "../../shared/quoteWindows";
import { parseCellRef, type UnitText } from "../../shared/units";
import { laidOut } from "../documents/passages";

/** What a cell IncarnaMind couldn't work out holds as given out. */
export const NO_SAVED_VALUE = "[no saved value]";

interface Fill {
  said: string;
  /** The hidden sheets a worked-out value reads, itself or through the formulas it reads. */
  from: readonly string[];
}

/** The cells of a rows Unit filled as it is given out: by line of its text, then by column. */
function fillsOf(unit: UnitText): Map<number, Map<number, Fill>> | null {
  const label = unit.kind === "rows" ? unit.label : undefined;
  if (!label?.worked && !label?.notWorked) return null;
  const fills = new Map<number, Map<number, Fill>>();
  const first = label.column ?? 0;
  const put = (ref: string, said: string) => {
    const at = parseCellRef(ref);
    if (!at) return;
    const fill = { said: said.replace(/[\t\n\r]+/g, " "), from: label.workedFrom?.[ref] ?? [] };
    (label.rows ?? []).forEach((row, line) => {
      if (row !== at.row) return;
      const ofLine = fills.get(line) ?? new Map<number, Fill>();
      ofLine.set(at.column - first, fill);
      fills.set(line, ofLine);
    });
  };
  for (const [ref, value] of Object.entries(label.worked ?? {})) put(ref, value);
  for (const ref of label.notWorked ?? []) put(ref, NO_SAVED_VALUE);
  return fills;
}

/** How many cells were filled with what. */
interface Tally {
  worked: number;
  notWorked: number;
  /** Of those worked out, how many read a hidden sheet, and which. */
  hidden: number;
  sheets: Set<string>;
}

const noTally = (): Tally => ({ worked: 0, notWorked: 0, hidden: 0, sheets: new Set() });

function count(tally: Tally, fill: Fill) {
  if (fill.said === NO_SAVED_VALUE) {
    tally.notWorked++;
    return;
  }
  tally.worked++;
  if (fill.from.length > 0) tally.hidden++;
  for (const name of fill.from) tally.sheets.add(name);
}

interface Insert {
  /** Where in the line the text goes. */
  at: number;
  text: string;
}

/**
 * What goes in the blank cells of `line`, whose first cell is the column `first`, from `fills`;
 * when the line is `whole`, also past its last cell, where a trimmed line lost its blank ones.
 */
function fillLine(
  line: string,
  fills: ReadonlyMap<number, Fill> | undefined,
  first: number,
  whole: boolean,
  tally: Tally = noTally(),
): Insert[] {
  const inserts: Insert[] = [];
  if (!fills) return inserts;
  const cells = line.split("\t");
  let at = 0;
  cells.forEach((cell, index) => {
    const fill = fills.get(first + index);
    if (fill && cell === "") {
      inserts.push({ at, text: fill.said });
      count(tally, fill);
    }
    at += cell.length + 1;
  });
  if (!whole) return inserts;
  let column = first + cells.length - 1;
  let tail = "";
  for (const past of [...fills.keys()].filter((each) => each > column).sort((a, b) => a - b)) {
    const fill = fills.get(past) as Fill;
    tail += `${"\t".repeat(past - column)}${fill.said}`;
    column = past;
    count(tally, fill);
  }
  if (tail !== "") inserts.push({ at: line.length, text: tail });
  return inserts;
}

const applied = (line: string, inserts: readonly Insert[]) =>
  [...inserts]
    .reverse()
    .reduce((text, { at, text: put }) => text.slice(0, at) + put + text.slice(at), line);

/** A rows Unit with its blank formula cells filled, as a file of its Document gives it. */
export function unitWithWorkedValues(unit: UnitText): UnitText {
  const fills = fillsOf(unit);
  if (!fills) return unit;
  const text = unit.text
    .split("\n")
    .map((line, index) => applied(line, fillLine(line, fills.get(index), 0, true)))
    .join("\n");
  return { ...unit, text };
}

/**
 * The line saying how many formula results IncarnaMind worked out, as the sheet view says it: how
 * many of them read a hidden sheet, named when there is one, and how many couldn't be worked out.
 */
function workedLine({ worked, notWorked, hidden, sheets }: Tally): string | null {
  const results = (n: number) => `${n} formula result${n === 1 ? "" : "s"}`;
  if (worked === 0 && notWorked === 0) return null;
  const unworked = `${notWorked} ${notWorked === 1 ? "has" : "have"} no saved value and couldn't be worked out`;
  if (worked === 0) return `[${results(notWorked)} the file didn't save: ${unworked}]`;
  const sheet = sheets.size === 1 ? `the hidden sheet "${[...sheets][0]}"` : "hidden sheets";
  const from = hidden === 0 ? "" : ` (${hidden === worked ? "" : `${hidden} `}from ${sheet})`;
  const also = notWorked === 0 ? "" : `; ${unworked}`;
  return `[IncarnaMind worked out ${results(worked)} the file didn't save${from}${also}]`;
}

/**
 * Where a sheet's first rows Unit starts among `units`, the line saying what IncarnaMind worked
 * out across the sheet and a line break; "" anywhere else.
 */
export function sheetWorkedAt(units: readonly UnitText[], index: number): string {
  const unit = units[index];
  if (unit?.kind !== "rows") return "";
  const sheet = unit.label?.sheet ?? null;
  const ofSheet = (each: UnitText | undefined) =>
    each?.kind === "rows" && (each.label?.sheet ?? null) === sheet;
  if (index > 0 && ofSheet(units[index - 1])) return "";
  const tally = noTally();
  for (let at = index; ofSheet(units[at]); at++) {
    const label = units[at]?.label;
    for (const ref of Object.keys(label?.worked ?? {}))
      count(tally, { said: "", from: label?.workedFrom?.[ref] ?? [] });
    for (const _ of label?.notWorked ?? []) count(tally, { said: NO_SAVED_VALUE, from: [] });
  }
  const line = workedLine(tally);
  return line ? `${line}\n` : "";
}

interface LaidRow {
  fills: ReadonlyMap<number, Fill> | undefined;
  /** Where the line starts in the laid-out text, and its column there. */
  at: number;
  first: number;
}

/** Each line of the Units' laid-out text (`laidOut`), with the cells it fills. */
function laidRows(units: readonly UnitText[]): LaidRow[] {
  const lines: LaidRow[] = [];
  let at = 0;
  for (const unit of units) {
    const trimmed = unit.text.trim();
    if (trimmed === "") continue;
    if (lines.length > 0) {
      lines.push({ fills: undefined, at, first: 0 });
      at += 1;
    }
    const before = unit.text.slice(0, unit.text.length - unit.text.trimStart().length);
    const skipped = before.split("\n").length - 1;
    const leading = before.slice(before.lastIndexOf("\n") + 1).split("\t").length - 1;
    const fills = fillsOf(unit);
    trimmed.split("\n").forEach((line, index) => {
      lines.push({ fills: fills?.get(skipped + index), at, first: index === 0 ? leading : 0 });
      at += line.length + 1;
    });
  }
  return lines;
}

const MARKS = /^(…?(?:\[[^\]\n]*\] +)*)/;

/**
 * `shown`, a part of a sheet's Passage `text` from `start` on as an agent reads it, line for line,
 * with its blank formula cells filled, and the line to put above it saying how many it fills;
 * null when it fills none. A cell at the end of a part cut short is left as it is.
 */
export function workedValuesIn(
  shown: string,
  text: string,
  units: readonly UnitText[],
  start: number,
): { shown: string; lead: string | null } {
  const none = { shown, lead: null };
  if (!units.some((unit) => unit.label?.worked || unit.label?.notWorked)) return none;
  const laid = laidOut(units);
  const place = laid.indexOf(text);
  if (place < 0) return none;
  const rows = laidRows(units);
  let at = start;
  while (!/^[ \t]*\n/.test(shown) && at < text.length && /\s/.test(text[at] ?? "")) at++;
  const firstLine = laid.slice(0, place + at).split("\n").length - 1;
  const lineStart = laid.lastIndexOf("\n", place + at - 1) + 1;
  const firstColumn = laid.slice(lineStart, place + at).split("\t").length - 1;
  const shownLines = shown.split("\n");
  const textEnd = place + text.length;
  const endsWhole = !shown.endsWith("…") && /^\n?$/.test(laid[textEnd] ?? "");
  const tally = noTally();
  const lines = shownLines.map((line, index) => {
    const row = rows[firstLine + index];
    if (!row?.fills) return line;
    const marks = MARKS.exec(line)?.[1] ?? "";
    const cut = line.endsWith("…") ? "…" : "";
    const cells = line.slice(marks.length, line.length - cut.length);
    const first = row.first + (index === 0 ? firstColumn : 0);
    const whole = index < shownLines.length - 1 || endsWhole;
    const inserts = fillLine(cells, row.fills, first, whole, tally);
    return inserts.length === 0 ? line : `${marks}${applied(cells, inserts)}${cut}`;
  });
  const lead = workedLine(tally);
  return lead ? { shown: lines.join("\n"), lead } : none;
}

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
      const inserts = fillLine(line, fills?.get(lineIndex), 0, true);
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

/**
 * Where a quote found in the filled text of `units` (`ranges`, in `filled.text`) is in their text
 * as stored, and that text: a quote copied with the values IncarnaMind filled in read as the file
 * holds it. Null when what it covers is only filled values.
 */
export function storedReading(
  filled: FilledText,
  stored: string,
  ranges: readonly { start: number; end: number }[],
): { quote: string; ranges: { start: number; end: number }[] } | null {
  const mapped = ranges.map((range) => ({
    start: filled.stored(range.start),
    end: filled.stored(range.end),
  }));
  const start = mapped[0]?.start ?? 0;
  const end = mapped.at(-1)?.end ?? start;
  const quote = stored.slice(start, end).trim();
  return quote === "" ? null : { quote, ranges: mapped };
}

/** `quote` as `units` hold it when it was copied with the values they fill; null when it wasn't. */
export function quoteWithoutWorkedValues(
  units: readonly UnitText[],
  quote: string,
  options: Pick<MatchOptions, "lostLigatures">,
): string | null {
  const filled = filledJoined(units);
  if (!filled) return null;
  const ranges = findQuote(filled.text, quote, { ...options, numbers: numbersIn(units) });
  return ranges ? (storedReading(filled, joinUnits(units).text, ranges)?.quote ?? null) : null;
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
  const tried = new Set<string>();
  for (const { quote, once } of readings) {
    if (quote === "" || tried.has(quote)) continue;
    tried.add(quote);
    const found = yield* findQuoteInWindows(filled.text, quote, opts);
    const stored = found && storedReading(filled, text, found);
    if (!stored) continue;
    // A reading that names no column, found in a second place, may be another row's.
    if (once && !(yield* foundOnce(filled.text, quote, found, options))) return null;
    return stored;
  }
  return null;
}

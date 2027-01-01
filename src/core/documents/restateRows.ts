/** Where a quote of a sheet's rows stands in a new reading of the same file (./restate). */
import { locationOf } from "../../shared/locations";
import type { TextRange } from "../../shared/quoteMatch";
import { readableQuoteText } from "../../shared/readableQuote";
import type { RestatedPlace } from "../../shared/restated";
import { joinUnits } from "../../shared/unitQuotes";
import { type Anchor, anchorsOf, parseCellRef, repeatedLines } from "../../shared/units";
import type { PageText } from "./passages";
import { placed, type Readings, type Restated } from "./restatePlace";

interface QuotedCell {
  key: string;
  row: number;
  column: number;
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
          column: cell.column,
          repeated: !own.has(cell.row),
          start,
          end: (starts[index] ?? 0) + anchor.end,
          text: unit.text.slice(anchor.start, anchor.end),
        },
      ];
    });
  });
}

const stretchOf = (cells: readonly TextRange[]): TextRange | undefined =>
  cells.length === 0
    ? undefined
    : {
        start: Math.min(...cells.map(({ start }) => start)),
        end: Math.max(...cells.map(({ end }) => end)),
      };

/** The rows a Citation names, whose words can stand in others too: a time, a "Yes". */
export function citedStretch(units: readonly PageText[], { location }: RestatedPlace) {
  if (location?.kind !== "rows") return undefined;
  const { from, to, columns } = location;
  return stretchOf(
    cellsOf(units).filter(
      ({ row, column }) =>
        row >= from && row <= to && (!columns || (column >= columns.from && column <= columns.to)),
    ),
  );
}

export function restateCells(
  now: readonly PageText[],
  units: readonly PageText[],
  found: readonly TextRange[],
  cited: RestatedPlace,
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
  const here = cellsOf(at);
  const standing = (cell: QuotedCell | undefined) =>
    cell &&
    (here.find((each) => each.key === cell.key && each.repeated === cell.repeated) ??
      here.find((each) => each.key === cell.key));
  const near = stretchOf(cells.flatMap((cell) => standing(cell) ?? []));
  const kept = placed(at, cited.quote, { near });
  const sameCells =
    kept?.location?.kind === "rows" &&
    before?.kind === "rows" &&
    kept.location.from === before.from &&
    kept.location.to === before.to &&
    kept.location.columns?.from === before.columns?.from &&
    kept.location.columns?.to === before.columns?.to;
  if (sameCells) return { now: kept, reworded: false, leftOut: false };

  const pieces = quoted.flatMap((of, index) => {
    const range = found[index] as TextRange;
    const still = of.filter((cell) => standing(cell));
    const [first, last] = [still[0], still.at(-1)];
    const [from, to] = [standing(first), standing(last)];
    if (!first || !last || !from || !to || to.end < from.start) return [];
    // A quote can start and end inside a cell: it does still where the cell reads as it did.
    const start = from.text === first.text ? Math.max(0, range.start - first.start) : 0;
    const end = to.text === last.text ? Math.max(0, last.end - range.end) : 0;
    return [{ start: from.start + start, end: to.end - end }];
  });
  if (pieces.length < quoted.length) return null;
  const words = pieces.map(({ start, end }) =>
    readableQuoteText(joinUnits(at).text.slice(start, end)),
  );
  const read = placed(at, words.join(" … "), { ranges: pieces });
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
export function restateLines(
  readings: Readings,
  units: readonly PageText[],
  found: readonly TextRange[],
  cited: RestatedPlace,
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
  const near = stretchOf(
    cellsOf(at).filter(({ row, repeated }) => !repeated && row >= first && row <= last),
  );
  if (!near) return null;
  const kept = placed(at, cited.quote, { near });
  if (kept?.location?.kind === "rows" && kept.location.from === first && kept.location.to === last)
    return { now: kept, reworded: false, leftOut: false };
  const text = joinUnits(at).text.slice(near.start, near.end);
  const read = placed(at, readableQuoteText(text), { ranges: [near] });
  return read && { now: read, reworded: true, leftOut: false };
}

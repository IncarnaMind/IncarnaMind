/**
 * A sheet so wide that each row fills a Unit of its own, under its heading rows repeated
 * (../documents/formats/grid), as it is given out (#3963). Cut into Passages, such a row lost its
 * labels: a part read gave the header again above every row, and a Passage or a search result cut
 * from inside a row gave its figures under no label, or under another column's. Given out, each
 * cell of a wide row follows its column's label, "[Item] Line 120 [Month 37] 1704.06", blank
 * cells left out, and the repeated header goes: about what repeating it cost. The labels are
 * marks, never a quote's: a quote copied with them is found without them (`withoutCellLabels`).
 */
import { cleanQuote } from "../../shared/quotedSpans";
import { repeatedLines, repeatsMerged, type UnitText } from "../../shared/units";
import { laidOut } from "../documents/passages";
import { withSheetRowMarks } from "./sheetRows";
import { workedValuesIn } from "./workedCells";

/** A label as a mark gives it: its brackets made round, so the mark ends where it should. */
const asMark = (cell: string) => cell.replace(/\[/g, "(").replace(/\]/g, ")").trim();

/** The lines a Unit repeats above its own rows, those of heading rows or those of merged cells. */
const repeatedCells = (unit: UnitText, merged: boolean): string[][] =>
  unit.text
    .split("\n")
    .slice(0, repeatedLines(unit.label))
    .filter((_, line) => repeatsMerged(unit.label, line) === merged)
    .map((line) => line.split("\t"));

/** The labels of a Unit that holds one row under its heading rows repeated; null for any other. */
export function wideRowLabels(unit: UnitText): string[] | null {
  const label = unit.kind === "rows" ? unit.label : undefined;
  if (!label?.header || label.from !== label.to) return null;
  const headings = repeatedCells(unit, false);
  return Array.from({ length: Math.max(...headings.map((cells) => cells.length)) }, (_, column) =>
    [...new Set(headings.map((cells) => asMark(cells[column] ?? "")))]
      .filter((name) => name !== "")
      .join(" · "),
  );
}

/** A wide row's cells from its cell `first` on, a merged cell of a row above in its own column. */
function withMerged(unit: UnitText, cells: readonly string[], first: number): string[] {
  const merged = repeatedCells(unit, true);
  return cells.map((cell, index) =>
    cell.trim() === ""
      ? (merged.map((each) => each[first + index] ?? "").find((each) => each.trim() !== "") ?? cell)
      : cell,
  );
}

/**
 * Cells of a wide row, from its cell `first` on, each after its column's label; blank ones left
 * out. A first or last cell the part `cut` inside keeps its piece, "…" where the cell goes on.
 */
function labelled(
  cells: readonly string[],
  labels: readonly string[],
  first: number,
  cut = { start: false, end: false },
) {
  return cells.flatMap((cell, index) => {
    if (cell.trim() === "") return [];
    const opens = cut.start && index === 0 ? "…" : "";
    const ends = cut.end && index === cells.length - 1 ? "…" : "";
    const value = `${opens}${cell.trim()}${ends}`;
    const name = labels[first + index] ?? "";
    return [{ column: first + index, said: name === "" ? value : `[${name}] ${value}` }];
  });
}

/** How the file sets a wide row aside, marked as ./sheetRows marks such a row; "" for a row it doesn't. */
function setAsideMark(unit: UnitText): string {
  const label = unit.kind === "rows" ? unit.label : undefined;
  const row = label?.to ?? 0;
  const ways = [
    ...(label?.struckRows?.includes(row) ? ["struck through"] : []),
    ...(label?.hiddenRows?.includes(row) ? ["hidden"] : []),
  ];
  return ways.length > 0 ? `[row ${[row, ...ways].join(", ")}] ` : "";
}

/** A rows Unit's text as a file of its Document gives it: a wide row labelled, its header not repeated. */
export function wideUnitText(unit: UnitText): string | null {
  const labels = wideRowLabels(unit);
  if (!labels) return null;
  const cells = (unit.text.split("\n").at(-1) ?? "").split("\t");
  return `${setAsideMark(unit)}${labelled(withMerged(unit, cells, 0), labels, 0)
    .map((cell) => cell.said)
    .join(" ")}`;
}

/**
 * The run of `cells` no longer than `room` characters around the column `focus`, or their middle:
 * an excerpt around what a search found, labelled, keeps to the size the excerpt had.
 */
function around(
  cells: readonly { column: number; said: string }[],
  room: number,
  focus: number | null,
): { from: number; to: number } {
  const at = focus === null ? -1 : cells.findIndex((cell) => cell.column >= focus);
  let from = at < 0 ? Math.floor(cells.length / 2) : at;
  let to = from + 1;
  let length = cells[from]?.said.length ?? 0;
  for (let side = 0; from > 0 || to < cells.length; side++) {
    const next = side % 2 === 0 ? cells[to] : cells[from - 1];
    if (!next) continue;
    if (length + next.said.length + 1 > room) break;
    length += next.said.length + 1;
    if (side % 2 === 0) to++;
    else from--;
  }
  return { from, to };
}

interface WideLine {
  unit: UnitText;
  /** Where the line starts in the laid-out text. */
  at: number;
  part: "header" | "row";
}

/** The lines of wide rows in the Units' laid-out text, by line number. */
function wideLines(units: readonly UnitText[]): Map<number, WideLine> {
  const lines = new Map<number, WideLine>();
  let line = 0;
  let at = 0;
  for (const unit of units) {
    const trimmed = unit.text.trim();
    if (trimmed === "") continue;
    if (at > 0) {
      line += 2;
      at += 2;
    }
    const own = trimmed.split("\n");
    if (wideRowLabels(unit) && own.length === repeatedLines(unit.label) + 1) {
      let start = at;
      own.forEach((text, index) => {
        const part = index === own.length - 1 ? "row" : "header";
        lines.set(line + index, { unit, at: start, part });
        start += text.length + 1;
      });
    }
    line += own.length - 1;
    at += trimmed.length;
  }
  return lines;
}

/** Stands in for a repeated header's line until the rows' other marks are placed, then goes. */
const DROPPED = "\u0000";
const PREFIX = /^(…?)((?:\[[^\]\n\t]*\] +)*)/;

/**
 * `shown`, a part of a sheet's Passage `text` from `start` on as an agent reads it, with each of
 * its wide rows given out labelled; a cell the part cuts keeps its piece, "…" where it goes on, so
 * a figure cut short doesn't read as whole and a cell longer than a Passage is read in pieces.
 * Then each row the file sets aside or keeps out of view is marked (`withSheetRowMarks`).
 * Before all that, its blank formula cells are filled (`workedValuesIn`).
 */
export function sheetRowsGivenOut(
  shown: string,
  text: string,
  units: readonly UnitText[],
  start: number,
  focus?: number,
): string {
  const firstShown = shown.replace(PREFIX, "")[0] ?? "";
  const trimmed = firstShown !== "" && !/\s/.test(firstShown);
  const worked = workedValuesIn(shown, text, units, start);
  const given = labelledAndMarked(worked.shown, text, units, start, focus, trimmed);
  return worked.lead ? `${worked.lead}\n${given}` : given;
}

function labelledAndMarked(
  shown: string,
  text: string,
  units: readonly UnitText[],
  start: number,
  focus: number | undefined,
  trimmed: boolean,
): string {
  const wide = wideLines(units);
  const laid = wide.size > 0 ? laidOut(units) : "";
  const place = wide.size > 0 ? laid.indexOf(text) : -1;
  if (place < 0) return withSheetRowMarks(shown, text, units, start);
  let at = start;
  if (trimmed) {
    while (at < text.length && /\s/.test(text[at] ?? "")) at++;
  }
  const firstLine = laid.slice(0, place + at).split("\n").length - 1;
  const shownLines = shown.split("\n");
  const cutAtEnd = shown.endsWith("…");
  const excerpt = cutAtEnd || shown.startsWith("…");
  const focusAt = focus === undefined ? -1 : place + focus;
  const focusLine = focusAt < 0 ? -1 : laid.slice(0, focusAt).split("\n").length - 1;
  const textEnd = place + text.length;
  /** Whether the part ends inside the last of `cells`, a line's from its cell `first` on. */
  const endsInCell = (cells: readonly string[], first: number, start: boolean, lineAt: number) => {
    if (!cutAtEnd) return !/^[\t\n]?$/.test(laid[textEnd] ?? "");
    // Cut short where it is shown, the part's end is known only by its last cell's text.
    const lineEnd = laid.indexOf("\n", lineAt);
    const whole = laid.slice(lineAt, lineEnd < 0 ? undefined : lineEnd).split("\t");
    const cell = whole[first + cells.length - 1] ?? "";
    const piece = (cells.at(-1) ?? "").replace(/^(?:\[[^\]\n]*\] +)+/, "");
    return start && cells.length === 1 ? !cell.endsWith(piece) : piece !== cell;
  };
  const lines = shownLines.map((line, index) => {
    const wideLine = wide.get(firstLine + index);
    if (!wideLine) return line;
    if (wideLine.part === "header") return DROPPED;
    const [prefix = "", ellipsis = "", marks = ""] = PREFIX.exec(line) ?? [];
    const cells = line.slice(prefix.length).replace(/…$/, "").split("\t");
    let first = 0;
    let start = false;
    if (index === 0 && place + at > wideLine.at) {
      const before = laid.slice(wideLine.at, place + at);
      first = before.split("\t").length - 1;
      start = !before.endsWith("\t");
    }
    const last = index === shownLines.length - 1;
    const end = last && endsInCell(cells, first, start, wideLine.at);
    const labels = wideRowLabels(wideLine.unit) ?? [];
    const given = labelled(withMerged(wideLine.unit, cells, first), labels, first, { start, end });
    const focusColumn =
      firstLine + index === focusLine
        ? laid.slice(wideLine.at, focusAt).split("\t").length - 1
        : null;
    const { from, to } = excerpt
      ? around(given, line.length, focusColumn)
      : { from: 0, to: given.length };
    const opens = ellipsis !== "" || from > 0 ? "…" : "";
    const ends = (last && cutAtEnd && !end) || to < given.length ? "…" : "";
    const said = given.slice(from, to).map((cell) => cell.said);
    return `${opens}${marks}${said.join(" ")}${ends}`;
  });
  return withSheetRowMarks(lines.join("\n"), text, units, start)
    .split("\n")
    .filter((line) => !line.includes(DROPPED))
    .join("\n");
}

/**
 * `quote` without the labels its sheet's wide rows were given out with, cleaned as a quote without
 * labels is (an ellipsis a label stood before is the quote's); the quote itself when it has none.
 */
export function withoutCellLabels(quote: string, units: readonly UnitText[]): string {
  const labels = new Set(units.flatMap((unit) => wideRowLabels(unit) ?? []));
  labels.delete("");
  if (labels.size === 0) return quote;
  return cleanQuote(
    quote.replace(/\[([^[\]\n]+)\] ?/g, (mark: string, name: string) =>
      labels.has(name) ? "" : mark,
    ),
  );
}

/**
 * A sheet's formulas the file saved no result for, as the text an agent reads gives them (#3963).
 * Stored, such a cell is blank, and an agent read the blank as nothing there. Given out, it holds
 * what IncarnaMind worked it out to (`label.worked`), or "[no saved value]" where it couldn't, as
 * the sheet view shows a dash; a line above says once how many were worked out, and gives those no
 * line shows. The values are the reading's, never a quote's: a quote copied with them is found
 * where the file holds the cell blank (see `workedQuotes.ts`).
 */
import { columnName, parseCellRef, type UnitText } from "../../shared/units";
import { laidOut } from "../documents/passages";

/** What a cell IncarnaMind couldn't work out holds as given out. */
export const NO_SAVED_VALUE = "[no saved value]";

interface Fill {
  said: string;
  /** The hidden sheets a worked-out value reads, itself or through the formulas it reads. */
  from: readonly string[];
}

/** A cell no line of its Unit shows: its row has nothing stored, or it is left of the first column. */
interface Outside {
  ref: string;
  fill: Fill;
}

interface Fills {
  /** By line of the Unit's text, then by column. */
  inLines: Map<number, Map<number, Fill>>;
  /** By the line they go under: the line of their row, or of the nearest row above. */
  outside: Map<number, Outside[]>;
}

/** The cells of a rows Unit filled as it is given out. */
export function fillsOf(unit: UnitText): Fills | null {
  const label = unit.kind === "rows" ? unit.label : undefined;
  if (!label?.worked && !label?.notWorked) return null;
  const inLines = new Map<number, Map<number, Fill>>();
  const outside = new Map<number, Outside[]>();
  const first = label.column ?? 0;
  const rows = label.rows ?? [];
  const put = (ref: string, said: string) => {
    const at = parseCellRef(ref);
    if (!at) return;
    const fill = { said: said.replace(/[\t\n\r]+/g, " "), from: label.workedFrom?.[ref] ?? [] };
    const lines = rows.flatMap((row, line) => (row === at.row ? [line] : []));
    if (lines.length === 0 || at.column < first) {
      const above = rows.reduce((best, row, line) => (row <= at.row ? line : best), 0);
      const under = lines[0] ?? above;
      outside.set(under, [...(outside.get(under) ?? []), { ref, fill }]);
      return;
    }
    for (const line of lines) {
      const ofLine = inLines.get(line) ?? new Map<number, Fill>();
      ofLine.set(at.column - first, fill);
      inLines.set(line, ofLine);
    }
  };
  for (const [ref, value] of Object.entries(label.worked ?? {})) put(ref, value);
  for (const ref of label.notWorked ?? []) put(ref, NO_SAVED_VALUE);
  return { inLines, outside };
}

/** How many cells were filled with what. */
interface Tally {
  worked: number;
  notWorked: number;
  /** Of those worked out, how many read a hidden sheet, and which. */
  hidden: number;
  sheets: Set<string>;
  /** The cells counted that no line shows, given in the line itself. */
  outside: Outside[];
}

const noTally = (): Tally => ({
  worked: 0,
  notWorked: 0,
  hidden: 0,
  sheets: new Set(),
  outside: [],
});

function countOutside(tally: Tally, cells: readonly Outside[] | undefined) {
  for (const cell of cells ?? []) {
    count(tally, cell.fill);
    tally.outside.push(cell);
  }
}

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
export function fillLine(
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
    .map((line, index) => applied(line, fillLine(line, fills.inLines.get(index), 0, true)))
    .join("\n");
  return { ...unit, text };
}

/**
 * The line saying how many formula results IncarnaMind worked out, as the sheet view says it: how
 * many of them read a hidden sheet, named when there is one, and how many couldn't be worked out.
 */
function workedLine({ worked, notWorked, hidden, sheets, outside }: Tally): string | null {
  const results = (n: number) => `${n} formula result${n === 1 ? "" : "s"}`;
  if (worked === 0 && notWorked === 0) return null;
  const unworked = `${notWorked} ${notWorked === 1 ? "has" : "have"} no saved value and couldn't be worked out`;
  const listed = outsideList(outside);
  if (worked === 0) return `[${results(notWorked)} the file didn't save: ${unworked}${listed}]`;
  const sheet = sheets.size === 1 ? `the hidden sheet "${[...sheets][0]}"` : "hidden sheets";
  const from = hidden === 0 ? "" : ` (${hidden === worked ? "" : `${hidden} `}from ${sheet})`;
  const also = notWorked === 0 ? "" : `; ${unworked}`;
  return `[IncarnaMind worked out ${results(worked)} the file didn't save${from}${also}${listed}]`;
}

/** The cells no line shows, by row then column, each with its value or that it has none. */
function outsideList(outside: readonly Outside[]): string {
  if (outside.length === 0) return "";
  const place = (ref: string) => parseCellRef(ref) ?? { row: 0, column: 0 };
  const cells = [...outside]
    .sort(
      (a, b) => place(a.ref).row - place(b.ref).row || place(a.ref).column - place(b.ref).column,
    )
    .map(({ ref, fill }) =>
      fill.said === NO_SAVED_VALUE ? `${ref} has no saved value` : `${ref} = ${fill.said}`,
    );
  return `; in cells the rows below don't show: ${cells.join("; ")}`;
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
    for (const cells of fillsOf(units[at] as UnitText)?.outside.values() ?? [])
      tally.outside.push(...cells);
  }
  const line = workedLine(tally);
  return line ? `${line}\n` : "";
}

interface LaidRow {
  fills: ReadonlyMap<number, Fill> | undefined;
  outside?: readonly Outside[];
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
      const lineFills = fills?.inLines.get(skipped + index);
      const first = index === 0 ? leading : 0;
      const hiddenLead: Outside[] = [];
      if (first > 0 && lineFills) {
        const base = unit.label?.column ?? 0;
        const row = unit.label?.rows?.[skipped + index];
        if (row !== undefined) {
          for (const [col, fill] of lineFills) {
            if (col < first) hiddenLead.push({ ref: `${columnName(base + col)}${row}`, fill });
          }
        }
      }
      const lineOutside = fills?.outside.get(skipped + index);
      lines.push({
        fills: lineFills,
        outside: hiddenLead.length > 0 ? [...hiddenLead, ...(lineOutside ?? [])] : lineOutside,
        at,
        first,
      });
      at += line.length + 1;
    });
  }
  return lines;
}

const MARKS = /^(…?(?:\[[^\]\n\t]*\] +)*)/;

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
  const firstShown = shown.replace(MARKS, "")[0] ?? "";
  if (firstShown !== "" && !/\s/.test(firstShown)) {
    while (at < text.length && /\s/.test(text[at] ?? "")) at++;
  }
  const firstLine = laid.slice(0, place + at).split("\n").length - 1;
  const lineStart = laid.lastIndexOf("\n", place + at - 1) + 1;
  const firstColumn = laid.slice(lineStart, place + at).split("\t").length - 1;
  const shownLines = shown.split("\n");
  const textEnd = place + text.length;
  const endsWhole = !shown.endsWith("…") && /^\n?$/.test(laid[textEnd] ?? "");
  const tally = noTally();
  const lines = shownLines.map((line, index) => {
    const row = rows[firstLine + index];
    countOutside(tally, row?.outside);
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

const OUTSIDE_MARKER = "; in cells the rows below don't show: ";

/**
 * `shown`, a part of a sheet's Passage `text` from `start` on, with its worked-out formula values
 * filled for keyword indexing (`passages_fts`); unworked placeholders and the reader's header line
 * are left out, and worked-out cells whose rows had no stored text are appended.
 */
export function workedIndexText(
  shown: string,
  text: string,
  units: readonly UnitText[],
  start: number,
): string {
  if (!units.some((unit) => unit.label?.worked)) return shown;
  const workedOnly = units.map((unit) =>
    unit.label?.notWorked ? { ...unit, label: { ...unit.label, notWorked: undefined } } : unit,
  );
  const filled = workedValuesIn(shown, text, workedOnly, start);
  if (!filled.lead) return filled.shown;
  const at = filled.lead.indexOf(OUTSIDE_MARKER);
  if (at < 0) return filled.shown;
  const extra = filled.lead
    .slice(at + OUTSIDE_MARKER.length, -1)
    .split("; ")
    .map((entry) => entry.replace(/^[A-Z]{1,3}\d+\s*=\s*/, ""))
    .filter(Boolean)
    .join("\t");
  return extra ? `${filled.shown}\n${extra}` : filled.shown;
}

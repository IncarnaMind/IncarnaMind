/**
 * The rows a sheet's file sets aside, marked where the model reads them (#1979). A row the file
 * strikes through or hides, often an earlier version of a row shown beside it, is an ordinary
 * line of cells in the text, and Claude Haiku 5.5 took such rows for current ones, guessing from
 * their order. Each such line of a Passage starts with its row and how the file sets it aside,
 * "[row 4, struck through]": on the line itself, since a Passage can start partway through a
 * Unit, or a row, and its text numbers no rows. The marks are the Passage's, never a quote's.
 */
import type { UnitText } from "../../shared/units";
import { rowRuns, rowsText } from "../analysis/figureRows";
import { laidOut } from "../documents/passages";

const LINE_MARK = /\[row \d+(?:, (?:struck through|hidden))+\]/;
/** How a Passage starts whose set-aside rows couldn't be marked line by line. */
export const UNPLACED_MARK = "[rows the file sets aside, not marked line by line:";
/** How a read starts when some of its rows are current rows the file keeps out of view (#3963). */
const OUT_OF_VIEW = "[rows out of view in the file but current:";

/** A mark this module puts in a Passage, as the model reads it. */
export const SET_ASIDE_MARK = new RegExp(
  `${LINE_MARK.source}|${UNPLACED_MARK.replace(/[[\]]/g, "\\$&")}`,
);

/** A line of a Passage that is a row the file sets aside, after any mark where its Unit starts. */
export const SET_ASIDE_LINE = new RegExp(`^(?:\\[[^\\]\\n]*\\] )?(${LINE_MARK.source}) `);

/**
 * `excerpt`, a part of a Passage's `text` that starts at `start`, with the mark of the set-aside
 * row it starts inside of, when it starts partway through one: cut there, the row's figures
 * would read as current. A Passage whose set-aside rows aren't marked line by line keeps saying so.
 */
export function withLineMark(text: string, start: number, excerpt: string): string {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const mark =
    lineStart < start ? SET_ASIDE_LINE.exec(text.slice(lineStart, start))?.[1] : undefined;
  const marked = mark ? `${mark} ${excerpt}` : excerpt;
  // Cut below them, a Passage's lines naming rows out of view or not marked line by line would go.
  const leads: string[] = [];
  let at = 0;
  for (const lead of [OUT_OF_VIEW, UNPLACED_MARK]) {
    const end = text.indexOf("\n", at);
    if (!text.startsWith(lead, at) || end < 0) continue;
    if (start > at && !marked.startsWith(lead)) leads.push(text.slice(at, end));
    at = end + 1;
  }
  return [...leads, marked].join("\n");
}

interface LaidLine {
  row: number | null;
  marks: readonly string[];
  /** Why a current row is out of view in the file (#3963). */
  out?: "filter" | "group";
}

/** Each line of the Units' text as Passages are built from it (`laidOut`), with its row. */
function laidLines(units: readonly UnitText[]): LaidLine[] {
  const lines: LaidLine[] = [];
  for (const unit of units) {
    const trimmed = unit.text.trim();
    if (trimmed === "") continue;
    if (lines.length > 0) lines.push({ row: null, marks: [] });
    const label = unit.kind === "rows" ? unit.label : undefined;
    const struck = new Set(label?.struckRows ?? []);
    const hidden = new Set(label?.hiddenRows ?? []);
    const filtered = new Set(label?.filteredRows ?? []);
    const collapsed = new Set(label?.collapsedRows ?? []);
    const before = unit.text.slice(0, unit.text.length - unit.text.trimStart().length);
    const skipped = before.split("\n").length - 1;
    trimmed.split("\n").forEach((_, index) => {
      const row = label?.rows?.[skipped + index] ?? null;
      lines.push({
        row,
        marks:
          row === null
            ? []
            : [
                ...(struck.has(row) ? ["struck through"] : []),
                ...(hidden.has(row) ? ["hidden"] : []),
              ],
        ...(row !== null && filtered.has(row) && { out: "filter" as const }),
        ...(row !== null && collapsed.has(row) && { out: "group" as const }),
      });
    });
  }
  return lines;
}

const markOf = (line: LaidLine | undefined): string =>
  line && line.row !== null && line.marks.length > 0
    ? `[row ${line.row}, ${line.marks.join(", ")}]`
    : "";

/** The mark a Passage starts with when its set-aside rows can't be told line by line. */
function unplacedMark(lines: readonly LaidLine[]): string {
  const rowsMarked = (how: string) =>
    lines.flatMap((line) => (line.row !== null && line.marks.includes(how) ? [line.row] : []));
  const struck = rowsMarked("struck through");
  const hidden = rowsMarked("hidden");
  const said = [
    ...(struck.length > 0 ? [`${rowsText(rowRuns(struck))} struck through`] : []),
    ...(hidden.length > 0 ? [`${rowsText(rowRuns(hidden))} hidden`] : []),
  ];
  return `${UNPLACED_MARK} ${said.join("; ")}]`;
}

/**
 * `shown`, a Passage's text as the model reads it so far (its Units' marks added where each
 * starts), with each line of a row the file sets aside marked. `text` is the Passage's own text,
 * line for line, and `units` the Units it is in: it is found in their laid-out text, as it was
 * cut from it. When it is found more than once with other marks, or not at all, its lines aren't
 * marked, and it starts with the rows the file sets aside instead. Above them goes the line naming
 * its current rows a filter or a collapsed group keeps out of view (#3963).
 */
export function withSetAsideMarks(shown: string, text: string, units: readonly UnitText[]): string {
  const lines = laidLines(units);
  if (!lines.some((line) => line.marks.length > 0 || line.out)) return shown;
  const own = text.split("\n");
  const shownLines = shown.split("\n");
  const placedLaid = own.length === shownLines.length ? placedLines(text, units, lines) : null;
  const out = outOfViewLine(placedLaid ?? lines);
  const lead = out ? `${out}\n` : "";
  const placed = placedLaid?.map(markOf);
  if (!lines.some((line) => line.marks.length > 0)) return `${lead}${shown}`;
  if (!placed) return `${lead}${unplacedMark(lines)}\n${shown}`;
  return `${lead}${shownLines
    .map((line, index) => {
      const mark = placed[index];
      if (!mark) return line;
      const plain = own[index] ?? "";
      // A mark the Passage already gives at the line's start, such as its Unit's, stays first.
      const leadingUnit = /^(?:\[[^\]\n\t]*\] )+/.exec(line)?.[0] ?? "";
      if (leadingUnit && !plain.startsWith(leadingUnit))
        return `${leadingUnit}${mark} ${line.slice(leadingUnit.length)}`;
      return `${mark} ${line}`;
    })
    .join("\n")}`;
}

/**
 * The laid-out line of the Units each line of `text` is, as it was cut from their laid-out text;
 * null when it is found nowhere, or in places that would mark it differently.
 */
function placedLines(
  text: string,
  units: readonly UnitText[],
  lines: readonly LaidLine[],
): LaidLine[] | null {
  if (text === "") return null;
  const laid = laidOut(units);
  const own = text.split("\n");
  let placed: LaidLine[] | null = null;
  for (let at = laid.indexOf(text); at >= 0; at = laid.indexOf(text, at + 1)) {
    const first = laid.slice(0, at).split("\n").length - 1;
    const here = own.map((_, index) => lines[first + index] ?? { row: null, marks: [] });
    const same = (a: LaidLine, b: LaidLine) => markOf(a) === markOf(b) && a.out === b.out;
    if (placed && !here.every((line, index) => same(line, placed?.[index] ?? line))) return null;
    placed ??= here;
  }
  return placed;
}

function outOfViewLine(lines: readonly LaidLine[]): string | null {
  const rowsOut = (why: LaidLine["out"]) =>
    lines.flatMap((line) => (line.row !== null && line.out === why ? [line.row] : []));
  const said = [
    ...(rowsOut("filter").length > 0
      ? [`${rowsText(rowRuns(rowsOut("filter")))} filtered out`]
      : []),
    ...(rowsOut("group").length > 0
      ? [`${rowsText(rowRuns(rowsOut("group")))} in a collapsed group`]
      : []),
  ];
  return said.length > 0 ? `${OUT_OF_VIEW} ${said.join("; ")}]` : null;
}

/**
 * `shown`, a part of a Passage's `text` as an agent reads it, from `start` on, with
 * each line of a row the file strikes through or hides by hand marked as the assistant marks it,
 * and above them a line naming those of its rows a filter or a collapsed group keeps out of view:
 * current rows, which the agent reads as data (#3963). Marks it can't place line by line it says
 * at the start instead.
 */
export function withSheetRowMarks(
  shown: string,
  text: string,
  units: readonly UnitText[],
  start: number,
): string {
  const lines = laidLines(units);
  if (!lines.some((line) => line.marks.length > 0 || line.out)) return shown;
  const shownLines = shown.split("\n");
  // A part cut from inside the text is shown trimmed, so it starts at the next line with words.
  let at = start;
  while (!/^[ \t]*\n/.test(shown) && at < text.length && /\s/.test(text[at] ?? "")) at++;
  const firstLine = text.slice(0, at).split("\n").length - 1;
  const placed = placedLines(text, units, lines)?.slice(firstLine, firstLine + shownLines.length);
  const out = outOfViewLine(placed ?? lines);
  const marked = placed
    ? shownLines.map((line, index) => {
        const mark = markOf(placed[index]);
        return mark ? `${mark} ${line}` : line;
      })
    : lines.some((line) => line.marks.length > 0)
      ? [unplacedMark(lines), ...shownLines]
      : shownLines;
  return [...(out ? [out] : []), ...marked].join("\n");
}

/** A rows Unit's text as a file of its Document gives it: each row it sets aside marked. */
export function unitWithSheetRowMarks(unit: UnitText): string {
  const label = unit.kind === "rows" ? unit.label : undefined;
  if (!label?.struckRows && !label?.hiddenRows) return unit.text;
  return unit.text
    .split("\n")
    .map((line, index) => {
      const row = label.rows?.[index] ?? null;
      const marks = [
        ...(row !== null && label.struckRows?.includes(row) ? ["struck through"] : []),
        ...(row !== null && label.hiddenRows?.includes(row) ? ["hidden"] : []),
      ];
      const mark = markOf({ row, marks });
      return mark ? `${mark} ${line}` : line;
    })
    .join("\n");
}

/**
 * Where a sheet's first rows Unit starts among `units`, the line naming the current rows the whole
 * sheet keeps out of view and a line break; "" anywhere else (#3963).
 */
export function sheetOutOfViewAt(units: readonly UnitText[], index: number): string {
  const unit = units[index];
  if (unit?.kind !== "rows") return "";
  const sheet = unit.label?.sheet ?? null;
  const ofSheet = (each: UnitText | undefined) =>
    each?.kind === "rows" && (each.label?.sheet ?? null) === sheet;
  if (index > 0 && ofSheet(units[index - 1])) return "";
  const end = units.findIndex((each, at) => at > index && !ofSheet(each));
  const line = outOfViewLine(laidLines(units.slice(index, end < 0 ? undefined : end)));
  return line ? `${line}\n` : "";
}

/**
 * How the file sets a row of a sheet aside, from its rows Units: "strikes through", "hides", both,
 * or null for a row it doesn't. For a Tool that names a sheet's cells rather than its lines.
 */
export function setAsideRowsOf(
  units: readonly UnitText[],
): (sheet: string | null, row: number) => string | null {
  const ways = new Map<string, string[]>();
  const add = (sheet: string | null, row: number, way: string) => {
    const key = `${sheet ?? ""}\n${row}`;
    const known = ways.get(key) ?? [];
    if (!known.includes(way)) ways.set(key, [...known, way]);
  };
  for (const unit of units) {
    if (unit.kind !== "rows") continue;
    const sheet = unit.label?.sheet ?? null;
    for (const row of unit.label?.struckRows ?? []) add(sheet, row, "strikes through");
    for (const row of unit.label?.hiddenRows ?? []) add(sheet, row, "hides");
  }
  return (sheet, row) => ways.get(`${sheet ?? ""}\n${row}`)?.join(" and ") ?? null;
}

/** `markdown` with each mark of a set-aside row a model copied into it said in words instead. */
export function setAsideMarksInWords(
  markdown: string,
  words: { struck: string; hidden: string },
): string {
  return markdown.replace(
    new RegExp(`( ?)${LINE_MARK.source}( ?)`, "g"),
    (mark: string, before: string, after: string) => {
      const ways = [
        ...(mark.includes("struck through") ? [words.struck] : []),
        ...(mark.includes("hidden") ? [words.hidden] : []),
      ];
      // No space beside full-width words: "（文件中已加删除线）" (docs/agents/zh-CN.md, rule 2).
      const latin = /^[\x20-\x7e]/.test(words.struck);
      return latin ? `${before}${ways.join(" ")}${after}` : ways.join("");
    },
  );
}

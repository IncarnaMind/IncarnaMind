/**
 * GitHub's pipe tables, read the same way wherever IncarnaMind reads Markdown:
 * the Document viewer, and the core reading what a chat model writes. A row
 * is split at each "|" that isn't escaped or inside code; the row under the
 * heading row ("| --- | :-: |") gives each column's alignment.
 */

/** How a column's text is aligned; null: as the text flows. */
export type TableAlign = "left" | "center" | "right" | null;

/** A cell's place in a row's text: from `start` to `end`, its surrounding spaces left out. */
export interface CellRange {
  start: number;
  end: number;
}

/** A table ends once its rows leave out more cells than this: each is made, so a small file could ask for billions. */
export const MOST_MISSING_CELLS = 10_000;

const DELIMITER_CELL = /^:?-+:?$/;

/** Whether `char` is a table pipe: ASCII "|" or full-width "｜" used in Chinese text (#4033). */
export const isTablePipe = (char: string | undefined): boolean => char === "|" || char === "｜";

/** Whether `line` holds a table pipe ("|" or full-width "｜"). */
export const hasTablePipe = (line: string): boolean => line.includes("|") || line.includes("｜");

/** The cells of a table row, as ranges of `text`, split at "|" (or "｜") outside code and escapes. */
export function tableCellRanges(text: string): CellRange[] {
  const cells: CellRange[] = [];
  let at = 0;
  let cellStart = 0;
  let inCode = false;
  // A leading pipe opens the first cell.
  const lead = text.search(/\S/);
  if (lead >= 0 && isTablePipe(text[lead])) {
    at = lead + 1;
    cellStart = at;
  }
  for (; at < text.length; at++) {
    const char = text[at];
    if (char === "\\") at++;
    else if (char === "`") inCode = !inCode;
    else if (isTablePipe(char) && !inCode) {
      cells.push({ start: cellStart, end: at });
      cellStart = at + 1;
    }
  }
  if (text.slice(cellStart).trim() !== "") cells.push({ start: cellStart, end: text.length });
  return cells.map(({ start, end }) => {
    let from = start;
    let to = end;
    while (from < to && /\s/.test(text[from] as string)) from++;
    while (to > from && /\s/.test(text[to - 1] as string)) to--;
    return { start: from, end: to };
  });
}

/**
 * Each column's alignment, when a table starts at `lines[i]`: a row with a
 * pipe, then a delimiter row with as many cells.
 */
export function tableStart(lines: readonly string[], i: number): TableAlign[] | null {
  const head = lines[i];
  const below = lines[i + 1];
  if (head === undefined || below === undefined || !hasTablePipe(head)) return null;
  const align = delimiterRow(below);
  return align && tableCellRanges(head).length === align.length ? align : null;
}

/** A line that reads as a table's row, its delimiter row or HTML table markup: what is left of a table that couldn't be made. */
export const looksLikeTable = (line: string): boolean =>
  /^\s*[|｜].*[|｜]\s*$/.test(line) ||
  /[|｜]\s*:?-{3,}:?\s*[|｜]/.test(line) ||
  /<\/?(?:table|thead|tbody|tr|td|th)\b[^>]*>/i.test(line);

/**
 * A row's cells' text, as many as its table has columns: a missing one is
 * empty, and the text of extra ones (`extra`) is kept in the last, after " | ".
 */
export function rowCells(line: string, columns: number): { cells: string[]; extra: number } {
  const texts = tableCellRanges(line).map(({ start, end }) => line.slice(start, end));
  const extras = texts.slice(columns).filter((text) => text !== "");
  const cells = Array.from({ length: columns }, (_, column) => texts[column] ?? "");
  if (extras.length > 0) cells[columns - 1] = [cells[columns - 1], ...extras].join(" | ");
  return { cells, extra: extras.length };
}

/** Each column's alignment, when `text` is a table's delimiter row ("|:--|--:|"); otherwise null. */
export function delimiterRow(text: string): TableAlign[] | null {
  if (!text.includes("-") || text.trim() === "") return null;
  const cells = tableCellRanges(text).map(({ start, end }) => text.slice(start, end));
  if (cells.length === 0 || !cells.every((cell) => DELIMITER_CELL.test(cell))) return null;
  return cells.map((cell) =>
    cell.startsWith(":") && cell.endsWith(":")
      ? "center"
      : cell.endsWith(":")
        ? "right"
        : cell.startsWith(":")
          ? "left"
          : null,
  );
}

const CELL_BREAK = /<br[ \t]*\/?>/gi;

/** Escapes pipe separators and line breaks for one Markdown pipe-table cell (#3918). */
export const escapeTableCell = (text: string): string =>
  text.replace(/\r?\n/g, "<br>").replace(/\|/g, "\\|");

/**
 * Unescapes table-cell `<br>` breaks and `\|` pipe escapes left-to-right before `rewriteText`
 * (#3918): keeps `\\` pairs intact so downstream `emphasisOf`/`withoutEmphasisEscapes` turns
 * `\\|` into a single literal `\|` without gaining a backslash, while turning `\|` into `|` even
 * beside code spans or links where `emphasisOf` falls back to `withoutEmphasisEscapes`.
 */
export function unescapeTableCell(text: string): string {
  const withBreaks = text.replace(CELL_BREAK, "\n");
  let out = "";
  for (let i = 0; i < withBreaks.length; i++) {
    if (withBreaks[i] === "\\" && i + 1 < withBreaks.length) {
      const next = withBreaks[i + 1];
      if (next === "\\") {
        out += "\\\\";
        i++;
        continue;
      }
      if (next === "|") {
        out += "|";
        i++;
        continue;
      }
    }
    out += withBreaks[i];
  }
  return out;
}

/** Reads a pipe table starting at `start` (head + delimiter + body rows) as raw cell ranges. */
export function readTableBlock(
  lines: readonly { start: number; text: string }[],
  start: number,
  isBlank: (text: string) => boolean,
  interrupts: (text: string) => boolean,
): {
  align: TableAlign[];
  head: CellRange[];
  rows: (CellRange | undefined)[][];
  next: number;
} | null {
  const line = lines[start];
  const below = lines[start + 1];
  if (!line || !below || !hasTablePipe(line.text)) return null;
  const align = delimiterRow(below.text);
  if (!align) return null;
  const cellsOf = (row: { start: number; text: string }) =>
    tableCellRanges(row.text).map(({ start: s, end: e }) => ({
      start: row.start + s,
      end: row.start + e,
    }));
  const head = cellsOf(line);
  if (head.length !== align.length) return null;
  const rows: (CellRange | undefined)[][] = [];
  let index = start + 2;
  let missing = 0;
  while (index < lines.length) {
    const row = lines[index] as { start: number; text: string };
    if (isBlank(row.text) || !hasTablePipe(row.text) || interrupts(row.text)) break;
    const cells = cellsOf(row);
    missing += Math.max(0, align.length - cells.length);
    if (missing > MOST_MISSING_CELLS) break;
    rows.push(align.map((_, col) => cells[col]));
    index++;
  }
  return { align, head, rows, next: index };
}

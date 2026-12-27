/**
 * CSV → one sheet of cells, and Units of blocks of rows (see ./grid).
 * RFC 4180: quoted fields, doubled quotes, CRLF or LF line ends; the
 * delimiter is a comma, tab, semicolon or bar, whichever parts its first rows alike.
 * Values stay as written. Past `MAX_ROWS` rows or `MAX_CELLS` cells, reading
 * stops and the sheet says it was cut short. Ported from the office-formats spike.
 */
import type { TextUnit } from "../../../shared/units";
import { decodeDocumentText, readText } from "../decode";
import { ExtractionError } from "./errors";
import { type Cell, gridUnits, MAX_CELLS, MAX_ROWS, type Workbook } from "./grid";

const NUMBER = /^[-+]?[£$€¥]?\(?\d[\d,]*(?:\.\d+)?\)?%?$/;

const DELIMITERS = ["\t", ";", "|", ","];
/** How much of a file its delimiter is read from. */
const SAMPLE_ROWS = 20;
const SAMPLE_CHARACTERS = 65_536;

const DECIMAL_LEFT = /[;\t|][-+]?(?:\d{1,3}(?:\.\d{3})*|\d+)$/;
const NUM_LEFT = /(?:^|[;\t|])[-+]?(?:\d{1,3}(?:\.\d{3})*|\d+)$/;
const DATA_DIGIT = /(?<![A-Za-z])(?!(?:19|20)\d\d(?![\d.,]))\d/;

function headerIndexOf(text: string): number {
  const lines = text.split(/\r\n|\n|\r/).filter((line) => line.trim() !== "");
  let header = -1;
  for (let at = 0; at < Math.min(4, lines.length - 1); at++)
    if (!DATA_DIGIT.test(lines[at] ?? "") && DATA_DIGIT.test(lines[at + 1] ?? "")) header = at;
  return header >= 0 ? header : 0;
}

function splitInsideParens(row: readonly string[]): boolean {
  let [round, full, crossed] = [0, 0, false];
  row.forEach((cell, at) => {
    for (const ch of cell) {
      if (ch === "(") round++;
      else if (ch === ")") round--;
      else if (ch === "（") full++;
      else if (ch === "）") full--;
    }
    if (at < row.length - 1 && (round > 0 || full > 0)) crossed = true;
  });
  return crossed && round === 0 && full === 0;
}

const splitDecimalComma = (row: readonly string[]): boolean =>
  row.some(
    (cell, at) =>
      at < row.length - 1 &&
      ((DECIMAL_LEFT.test(cell.trim()) && /^\d+(?:%|[;\t|]|$)/.test(row[at + 1] ?? "")) ||
        (NUM_LEFT.test(cell.trim()) && /^\d+%?[;\t|]/.test(row[at + 1] ?? ""))),
  );

/**
 * The delimiter that parts the header row and the most of the first rows into the same number of
 * cells: a title above the header has one, and a cell may hold another's character (#5198).
 * Balanced parentheses and European decimal commas only decide between delimiters that both part
 * the header row.
 */
function delimiterOf(text: string): string {
  const sample = text.slice(0, SAMPLE_CHARACTERS);
  const headerAt = headerIndexOf(sample);
  let best = { delimiter: ",", loose: Infinity, headed: 0, broken: Infinity, rows: 0, cells: 1 };
  for (const delimiter of DELIMITERS) {
    if (!sample.includes(delimiter)) continue;
    const read = splitRows(sample, delimiter, SAMPLE_ROWS, SAMPLE_CHARACTERS);
    const nonEmpty = read.rows.filter((row) => row.some((cell) => cell !== ""));
    const rowsOf = new Map<number, number>();
    for (const row of nonEmpty) rowsOf.set(row.length, (rowsOf.get(row.length) ?? 0) + 1);
    const [cells = 1, rows = 0] =
      [...rowsOf].sort((one, other) => other[1] - one[1] || other[0] - one[0])[0] ?? [];
    if (cells < 2) continue;
    const headed = (nonEmpty[headerAt]?.length ?? 0) >= 2 ? 1 : 0;
    const modal = nonEmpty.filter((row) => row.length === cells);
    const broken = modal.filter(
      (row) => splitInsideParens(row) || (delimiter === "," && splitDecimalComma(row)),
    ).length;
    const prose =
      delimiter === "," && modal.every((row) => row.slice(1).some((cell) => cell.startsWith(" ")));
    if (
      prose &&
      best.delimiter !== "," &&
      best.cells >= 2 &&
      read.loose === best.loose &&
      headed === best.headed &&
      broken === best.broken &&
      rows * (cells - 1) <= best.rows * (best.cells - 1)
    )
      continue;
    if (
      (best.loose - read.loose ||
        headed - best.headed ||
        best.broken - broken ||
        rows - best.rows ||
        cells - best.cells) > 0
    )
      best = { delimiter, loose: read.loose, headed, broken, rows, cells };
  }
  return best.delimiter;
}

/** The rows of a CSV text, at most `maxRows` (and about `maxCells` cells), and whether there were more. */
export function parseCsv(
  text: string,
  maxRows = MAX_ROWS,
  maxCells = MAX_CELLS,
): { rows: string[][]; truncated: boolean } {
  // Excel reads the delimiter from such a first line, and doesn't show it.
  const said = /^"?sep=([^"\r\n])"?(?:\r\n?|\n)/i.exec(text);
  const body = said ? text.slice(said[0].length) : text;
  return splitRows(body, said?.[1] ?? delimiterOf(body), maxRows, maxCells);
}

function splitRows(
  text: string,
  delimiter: string,
  maxRows: number,
  maxCells: number,
): { rows: string[][]; truncated: boolean; loose: number } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  /** Whether a quote stands open in an unquoted field after another's delimiter: `a;"b` cut at `;`. */
  let cutOpen = false;
  let cells = 0;
  let loose = 0;
  const endField = () => {
    if (cutOpen) loose++;
    cutOpen = false;
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    cells += row.length;
    row = [];
  };
  for (let at = 0; at < text.length; at++) {
    const char = text[at] as string;
    if (quoted) {
      if (char === '"' && text[at + 1] === '"') {
        field += '"';
        at++;
      } else if (char === '"') {
        quoted = false;
        const next = text[at + 1] ?? "\n";
        if (next !== delimiter && next !== "\n" && next !== "\r") loose++;
      } else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === delimiter) endField();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at++;
      endRow();
      if ((rows.length >= maxRows || cells >= maxCells) && at + 1 < text.length) {
        return { rows, truncated: true, loose };
      }
    } else {
      if (char === '"') cutOpen = !cutOpen && DELIMITERS.includes(field.at(-1) ?? "");
      field += char;
    }
  }
  if (field !== "" || row.length) endRow();
  return { rows, truncated: false, loose };
}

export interface CsvResult {
  units: TextUnit[];
  /** The one sheet, as a workbook for the grid. */
  workbook: Workbook;
  /** Some of its characters may not have been read right (#4032). */
  unsure: boolean;
  /** True when `unsure` and the decoded text holds the replacement character (U+FFFD). */
  damaged: boolean;
  /** The encoding label used to decode the CSV bytes (#4032). */
  encoding: string;
}

/**
 * `limits`: how much is read, the index's by default; `run_code` reads more (ADR-0025).
 * `textEncoding`: when given from a stored Document, decodes with that recorded reading (`null`
 * means read before `text_encoding`, decode as before) so the viewer matches Passages (#4032).
 */
export function extractCsv(
  bytes: Uint8Array,
  limits = { rows: MAX_ROWS, cells: MAX_CELLS },
  textEncoding?: string | null,
  documentId?: string,
): CsvResult {
  const read =
    textEncoding === undefined
      ? readText(bytes)
      : (() => {
          const text = decodeDocumentText(bytes, textEncoding, documentId);
          return text === null ? null : { text, unsure: false, encoding: textEncoding ?? "utf-8" };
        })();
  if (read === null) throw new ExtractionError("binary", "The file holds binary data, not text.");
  const { rows, truncated } = parseCsv(read.text.replace(/^\uFEFF/, ""), limits.rows, limits.cells);
  const cells: Cell[] = [];
  let columnCount = 0;
  rows.forEach((values, index) => {
    values.forEach((raw, column) => {
      const value = raw.trim();
      if (value === "") return;
      cells.push({ row: index + 1, column, value, numeric: NUMBER.test(value) });
      columnCount = Math.max(columnCount, column + 1);
    });
  });
  const sheet = {
    name: "",
    cells,
    merges: [],
    rowCount: rows.length,
    columnCount,
    columnWidths: [],
  };
  return {
    units: gridUnits([sheet], false),
    workbook: {
      sheets: [sheet],
      truncated,
      hiddenSheets: [],
      rowsCut: truncated ? [{ sheet: "", from: rows.length + 1 }] : [],
      sheetsNotRead: [],
      unreadable: [],
    },
    unsure: read.unsure,
    damaged: read.unsure && read.text.includes("\ufffd"),
    encoding: read.encoding,
  };
}

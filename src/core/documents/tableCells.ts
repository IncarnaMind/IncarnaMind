/**
 * A table's cells as text (#448): which hold figures, the footnote mark after one, and a table
 * read from a file that gives its cells (a Word file's, a deck's), headed as a page's table is
 * (./tables). Apart from ./tables, which the renderer can't import: its viewers read Word files
 * and decks with the readers that use this.
 */
import type { UnitTable } from "../../shared/units";

export const MAX_HEADING_ROWS = 3;

const FIGURE =
  /^[<>≈~≤≥]?\s?[-+−–(（]?[$€£¥]?\s?\d[\d,.\s]*(?:%|\s?(?:[kmb]n?|bn|pp|x|×|万|亿|元))?[)）]?$/iu;
export const CJK_EDGE = /[\u2e80-\u2fdf\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/u;

const RAISED_DIGITS = "\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079";
const LOWERED_DIGITS = "\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u2089";

/**
 * A run's digits set raised or lowered, written as Unicode's superscript or subscript digits:
 * read as plain digits, a footnote mark "²" after "1,240.50" would make it 1,240.502 (#448).
 */
export const shiftedDigits = (text: string, raised: boolean) =>
  text.replace(/\d/g, (digit) => (raised ? RAISED_DIGITS : LOWERED_DIGITS)[Number(digit)] ?? digit);

/** A footnote's mark set after a figure: "17,347.75²", "4,812*", "(55.8)†". */
const FOOTNOTE_MARK =
  /(?<=[\p{Nd})）%])(?:[\u00b9\u00b2\u00b3\u2070\u2074-\u2079]+|[*†‡§¶]{1,3})$/u;

/** A cell's text without the footnote mark after its figure, and the mark ("" when it has none). */
export function withoutFootnoteMark(text: string): { text: string; mark: string } {
  const trimmed = text.trim();
  const mark = FOOTNOTE_MARK.exec(trimmed)?.[0] ?? "";
  return { text: mark ? trimmed.slice(0, -mark.length) : trimmed, mark };
}

// Full-width digits are a figure's in a Chinese table; a footnote mark after one doesn't make it words.
export const isFigure = (text: string) =>
  FIGURE.test(withoutFootnoteMark(text).text.normalize("NFKC").trim());
const YEAR = /^(?:FY\s?)?(?:19|20)\d{2}$/i;
const isYear = (text: string) => YEAR.test(text.normalize("NFKC").trim());
const DATE = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}(?:[ T].*)?$/;
/** A date names a column or fills one; it isn't a figure a table's body is found by. */
export const isDate = (text: string) => DATE.test(text.normalize("NFKC").trim());
/** A figure in the body of a table: a year or a date names a column more often than it fills one. */
export const isDatum = (text: string) => isFigure(text) && !isYear(text) && !isDate(text);

const WIDE_FIGURE =
  /^[<>≈~≤≥▲▼]?\s?[$€£¥]?\s?[-+−–(（]?[$€£¥]?\s?\d[\d,.\s]*(?:\s?%|\s?(?:[$€£¥]|(?:[kmb]n?|bn|pp|bps?|x|×|kt|mt|gt|kg|mg|km|cm|mm|ml|kw|mw|gw|kwh|mwh|gwh|ha|t|g|l|usd|eur|gbp|cny|rmb|jpy|hkd|chf|aud|cad|万元|亿元|千元|万|亿|千|元|吨)))?[)）]?$/iu;
const WIDE_FOOTNOTE = /(?:[\u00b9\u00b2\u00b3\u2070\u2074-\u2079]+|[*†‡§¶]{1,3})$/u;
const WIDE_FOOTNOTE_BASE = /[\p{Nd})）%$€£¥万亿元吨]$/u;
const AREA_OR_VOLUME_UNIT = /(?:[ckm]?m|ft|in)$/iu;

function stripWideFootnote(text: string): string {
  const trimmed = text.trim();
  const mark = WIDE_FOOTNOTE.exec(trimmed)?.[0] ?? "";
  if (!mark) return trimmed;
  const base = trimmed.slice(0, -mark.length);
  if (WIDE_FOOTNOTE_BASE.test(base)) return base;
  if (
    WIDE_FIGURE.test(base.normalize("NFKC").trim()) &&
    !((mark === "\u00b2" || mark === "\u00b3") && AREA_OR_VOLUME_UNIT.test(base))
  ) {
    return base;
  }
  return trimmed;
}

const isWideSingleFigure = (text: string) =>
  WIDE_FIGURE.test(stripWideFootnote(text).normalize("NFKC").trim());

/** A figure cell with trailing units, footnote marks after units, or two figures together. */
function isWideFigure(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return false;
  if (isWideSingleFigure(trimmed)) return true;
  const cleaned = stripWideFootnote(trimmed).normalize("NFKC").trim();
  const pattern = /\s*\/\s*|\s+/g;
  for (let match = pattern.exec(cleaned); match !== null; match = pattern.exec(cleaned)) {
    const left = cleaned.slice(0, match.index).trim();
    const right = cleaned.slice(match.index + match[0].length).trim();
    if (left !== "" && right !== "" && isWideSingleFigure(left) && isWideSingleFigure(right)) {
      return true;
    }
  }
  return false;
}

export const join = (a: string, b: string) =>
  !a
    ? b
    : !b
      ? a
      : CJK_EDGE.test(a.at(-1) ?? "") && CJK_EDGE.test(b[0] ?? "")
        ? a + b
        : `${a} ${b}`;

/** Which of a table's `width` columns hold figures: most of their cells, in most of its rows. */
export function figureColumns(rows: readonly (readonly string[])[], width: number): boolean[] {
  return Array.from({ length: width }, (_, column) => {
    const filled = rows.map((row) => row[column] ?? "").filter((text) => text !== "");
    const figures = filled.filter(isFigure).length;
    return figures >= 2 && figures >= filled.length / 2 && filled.length >= rows.length / 2;
  });
}

/** Which cells a reader's rows continue from a cell on their left, as a horizontal merge leaves them. */
export interface TableSpans {
  /** Each row's cells, true where a cell continues a horizontal merge from the cell on its left. */
  covered?: readonly (readonly boolean[])[];
}

/** A cell that says the value isn't there, rather than naming a column: a body row, not a heading. */
const PLACEHOLDER = /^(?:[—–‒-]{1,3}|n\/?a|tbc)$/iu;
export const placeholder = (text: string) => PLACEHOLDER.test(text.trim());

/** A word that states a column's unit, not a row's label: "(GBP m)", "£k", "t", "万元", "%". */
export const unitWord = (text: string) => {
  const value = text.trim();
  return /^(?:\(.*\)|[\p{Sc}%])/u.test(value) || value.replace(/\s+/gu, "").length <= 2;
};

/** A figure beside a word in a column the body fills with words, not figures: a body row's label. */
export const figureBesideLabel = (
  row: readonly string[],
  body: readonly (readonly string[])[],
): boolean =>
  row.some((text) => isFigure(text)) &&
  row.some((text, column) => {
    const value = (text ?? "").trim();
    if (value === "" || isFigure(value) || unitWord(value)) return false;
    return body.some((each) => {
      const cell = (each[column] ?? "").trim();
      return cell !== "" && !isFigure(cell) && !placeholder(cell);
    });
  });

/** A heading cell under a figure of the row above: the row is the body's, not the headings'. */
const underFigure = (row: readonly string[], above: readonly string[]) =>
  row.some((text, column) => {
    const value = (text ?? "").trim();
    return placeholder(value) || (isFigure(value) && isFigure(above[column] ?? ""));
  });

/**
 * A blank cell under a heading of the row above: a gap in the row. A heading above a span covers
 * only the columns the span covers, so only a blank there is the body's.
 */
const blankUnderHeading = (
  row: readonly string[],
  above: readonly string[],
  coveredAbove: readonly boolean[] | undefined,
  covered: readonly boolean[] | undefined,
) => {
  if (!coveredAbove?.some(Boolean))
    return row.some(
      (text, column) => (text ?? "").trim() === "" && (above[column] ?? "").trim() !== "",
    );
  return row.some((text, column) => {
    if ((text ?? "").trim() !== "") return false;
    const inSpan = coveredAbove[column] === true || coveredAbove[column + 1] === true;
    if (!inSpan) return false;
    return covered?.[column] !== true && covered?.[column + 1] !== true;
  });
};

function columnIsFigures(
  rows: readonly (readonly string[])[],
  headingCount: number,
  column: number,
  check: (text: string) => boolean,
): boolean {
  const below = rows
    .slice(headingCount)
    .map((row) => (row[column] ?? "").trim())
    .filter((cell) => cell !== "" && !placeholder(cell));
  return below.length > 0 && below.filter(check).length * 2 > below.length;
}

/**
 * A year or a date in a table's first row beside a label is a value of that row, not a column's
 * name, when each column under one is mostly words (#3318): a table of labels and values has no
 * heading row. A year over a column of figures names it, whatever stray word the column holds.
 */
export function firstRowHoldsValues(
  rows: readonly (readonly string[])[],
  headingCount: number,
): boolean {
  const first = rows[0] ?? [];
  const dated = first.flatMap((text, column) => (isYear(text) || isDate(text) ? [column] : []));
  if (dated.length === 0) return false;
  const besideFigures = dated.some((column) =>
    [column - 1, column + 1].some(
      (neighbour) =>
        neighbour >= 0 &&
        neighbour < first.length &&
        rows.slice(0, headingCount).some((row) => (row[neighbour] ?? "").trim() !== "") &&
        columnIsFigures(rows, headingCount, neighbour, isWideFigure),
    ),
  );
  const check = besideFigures ? isWideFigure : isFigure;
  return dated.every((column) => {
    const below = rows
      .slice(headingCount)
      .map((row) => (row[column] ?? "").trim())
      .filter((cell) => cell !== "" && !placeholder(cell));
    return below.length > 0 && below.filter(check).length * 2 <= below.length;
  });
}

/**
 * How many of a file's rows head its columns (#448): the first, and a row below it with an empty
 * label cell (a units row or a merged heading), unless it says a value beside a label of its own.
 * A row with a label of its own heads only while no heading above it has a label and its cells are
 * neither placeholders, figures under figures, nor blanks under a heading no span covers. None
 * head a table whose first row holds a value of its own (`firstRowHoldsValues`).
 */
export function headingRowsOf(
  rows: readonly (readonly string[])[],
  spans: TableSpans = {},
): number {
  const firstData = rows.findIndex((row) => row.some(isDatum));
  if (firstData <= 0) return 0;
  let headingCount = 1;
  while (headingCount < firstData && headingCount < MAX_HEADING_ROWS) {
    const row = rows[headingCount] ?? [];
    const above = rows[headingCount - 1] ?? [];
    if ((row[0] ?? "").trim() === "") {
      const figures = row.filter((text) => isFigure(text)).length;
      const coveredAbove = spans.covered?.[headingCount - 1];
      const underSpan = row.some(
        (text, column) =>
          isFigure(text) &&
          (coveredAbove?.[column] === true || coveredAbove?.[column + 1] === true),
      );
      if (figures >= 2 || underSpan || !figureBesideLabel(row, rows.slice(headingCount + 1))) {
        headingCount++;
        continue;
      }
      break;
    }
    const labelled = rows.slice(0, headingCount).some((each) => (each[0] ?? "").trim() !== "");
    if (
      labelled ||
      underFigure(row, above) ||
      blankUnderHeading(
        row,
        above,
        spans.covered?.[headingCount - 1],
        spans.covered?.[headingCount],
      )
    )
      break;
    headingCount++;
  }
  return firstRowHoldsValues(rows, headingCount) ? 0 : headingCount;
}

/**
 * A table whose file gives its cells, a Word file's or a deck's (#448): the rows above the first
 * that holds a figure, other than a year or a date, head its columns, as on a page. A heading
 * covers only the cells its span covers ("Cost (EUR)" over Internal and External). Null for a
 * table with no column of figures.
 */
export function cellTable(
  rows: readonly (readonly string[])[],
  spans: TableSpans = {},
): UnitTable | null {
  let width = 0;
  for (const row of rows) width = Math.max(width, row.length);
  if (width < 2) return null;
  if (!rows.some((row) => row.some(isDatum))) return null;
  const headingCount = headingRowsOf(rows, spans);
  const body = rows
    .slice(headingCount)
    .map((row) => Array.from({ length: width }, (_, column) => row[column] ?? ""));
  if (!figureColumns(body, width).some(Boolean)) return null;
  const headings = Array.from({ length: width }, () => "");
  rows.slice(0, headingCount).forEach((row, at) => {
    const coveredRow = spans.covered?.[at];
    for (let column = 0; column < width; column++) {
      const text = (row[column] ?? "").trim();
      const named =
        text || (coveredRow?.[column] === true ? leftHeading(row, coveredRow, column) : "");
      headings[column] = join(headings[column] ?? "", named);
    }
  });
  return { headings, rows: body };
}

function leftHeading(row: readonly string[], covered: readonly boolean[], column: number): string {
  let at = column - 1;
  while (at >= 0 && covered[at] === true) at--;
  return at >= 0 ? (row[at] ?? "").trim() : "";
}

/** Whether a line names a table or a picture by its number, as "Table 2" and "表2" do. */
export const isCaption = (text: string): boolean =>
  /^(?:table|figure|fig\.|表|图)\s*\d/i.test(text);

export const median = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

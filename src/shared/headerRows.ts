import {
  distinctStatements,
  type FigureContext,
  type HeaderRead,
  lineStart,
  type Prepared,
  prepare,
  readHeader,
  type Statement,
  settle,
  statementsIn,
} from "./figures";

/** A table row's words, read once for the headings of all its columns to stand over. */
export interface HeaderRow {
  readonly text: string;
  readonly alone: HeaderRead;
  /** Its words up to the end of its first cell; null when it has one cell only. */
  readonly start: string | null;
  /** What it states after its first cell. */
  readonly later: readonly Statement[];
  /** Whether a bracket closes after its first cell. */
  readonly closesLater: boolean;
  /** Whether a bracket that opens above the row could close around what it states later. */
  readonly openToAbove: boolean;
}

const bracketAt = (s: string, brackets: string, last = false): number => {
  const found = [...brackets].map((each) => (last ? s.lastIndexOf(each) : s.indexOf(each)));
  if (last) return Math.max(...found);
  return Math.min(...found.map((at) => (at < 0 ? Number.POSITIVE_INFINITY : at)));
};

const own = (context: FigureContext): FigureContext => ({
  ...context,
  header: null,
  headerRead: null,
});

/** `text`: the row's cells joined with " | ", under the group's name if it has one. */
export function readHeaderRow(text: string, context: FigureContext = {}): HeaderRow {
  const alone = readHeader(text, context);
  const prepared = prepare(text);
  const { s } = prepared;
  const end = s.indexOf("|");
  if (end < 0)
    return { text, alone, start: null, later: [], closesLater: false, openToAbove: false };
  const later = statementsIn(prepared, text, settle(own(context))).filter(({ from }) => from > end);
  const first = later[0]?.from ?? Number.POSITIVE_INFINITY;
  const lastClose = bracketAt(s, ")）", true);
  return {
    text,
    alone,
    start: text.slice(0, prepared.to[end]),
    later: distinctStatements(later),
    closesLater: lastClose > end,
    openToAbove: first < bracketAt(s, "(（") && lastClose > first,
  };
}

/** Whether a bracket in the heading or the first cell may reach into the row's later cells. */
function reachesOn(
  { s }: Prepared,
  from: number,
  stated: readonly Statement[],
  row: HeaderRow,
): boolean {
  const line = s.slice(from);
  const open = bracketAt(line, "(（", true);
  if (open < 0) return false;
  const close = bracketAt(line, ")）", true);
  return (
    open > close ||
    row.openToAbove ||
    (row.closesLater && stated.some((each) => each.from > from + close))
  );
}

/**
 * What `heading` over `row` states: as `readHeader` of the two together, without reading the whole
 * row again for each column. A heading's words meet the first cell's at most, as nothing the reader
 * knows goes on over a "|" but a bracket, and one that may is read with the whole row.
 */
export function readHeaderOver(
  heading: string,
  row: HeaderRow,
  context: FigureContext = {},
): HeaderRead {
  if (!heading) return row.alone;
  const whole = () => readHeader(row.text ? `${heading}\n${row.text}` : heading, context);
  if (row.start === null) return whole();
  const text = `${heading}\n${row.start}`;
  const prepared = prepare(text);
  const settled = settle({ ...own(context), header: heading });
  const stated = statementsIn(prepared, text, settled);
  if (reachesOn(prepared, lineStart(prepared, prepared.s.length), stated, row)) return whole();
  return {
    statements: distinctStatements([...stated, ...row.later]),
    periodColumns: settled.periodColumns || row.alone.periodColumns,
  };
}

/** What a table's cell reads from its own headings and then from the table's caption. */
export const withCaption = (own: HeaderRead, caption: HeaderRead | null): HeaderRead =>
  caption
    ? {
        statements: [...own.statements, ...caption.statements],
        periodColumns: own.periodColumns || caption.periodColumns,
      }
    : own;

/**
 * A form written as a table: its questions down one column, the answers beside them (#5137). A
 * question and its number state nothing. One rule for the window and the core, as `dashCells` is.
 */
import type { SourceCell, SourceGrid } from "./charts";
import { sentenceSpans } from "./sentences";

const HINT = /\s*(?:\([^()]*\)|（[^（）]*）)$/u;
const ENDS_ASKING = /[?？]["”’」』]?$/u;
const ITEM_NUMBER = /^[QＱ]?\s?(\d{1,3}(?:\.\d{1,3}){0,3})[.、)）]?$/iu;

/** Whether all a cell says is a question, with a hint in brackets after it or not. */
export function isQuestion(text: string): boolean {
  const words = text.trim().replace(HINT, "");
  return (
    ENDS_ASKING.test(words) &&
    sentenceSpans(words).every(({ from, to }) => ENDS_ASKING.test(words.slice(from, to).trim()))
  );
}

/** What each column of a form holds; the columns of a table that is none are in neither. */
interface FormColumns {
  questions: ReadonlySet<number>;
  numbers: ReadonlySet<number>;
}

const read = new WeakMap<SourceGrid, FormColumns>();

const filled = (slot: SourceCell | null | undefined): slot is SourceCell =>
  Boolean(slot && !slot.header && !slot.continued && slot.text.trim() !== "");

/** Whether the row has a cell of its own for the answer to the question in `column`, blank or not. */
function hasAnswerCell(row: SourceGrid[number], column: number): boolean {
  const beside = row[column + 1];
  return Boolean(beside && !beside.header && !beside.continued && !isQuestion(beside.text));
}

const asksAt = (row: SourceGrid[number], column: number): boolean => {
  const slot = row[column];
  return filled(slot) && isQuestion(slot.text) && hasAnswerCell(row, column);
};

/** Whether the numbers down a column only count its rows: 1, 2, 3 or 1.1, 1.2, 2.1, and nothing else. */
function onlyCounts(grid: SourceGrid, column: number, firstQuestion: number): boolean {
  let last: number[] = [0];
  for (const [at, row] of grid.entries()) {
    const slot = row[column];
    if (!filled(slot)) continue;
    const number = ITEM_NUMBER.exec(slot.text.trim())?.[1];
    if (number === undefined) {
      if (at < firstQuestion) continue;
      return false;
    }
    const parts = number.split(".").map(Number);
    const [lead = 0] = parts;
    const [lastLead = 0] = last;
    if (lead > lastLead + 1 || !isAfter(parts, last)) return false;
    last = parts;
  }
  return last[0] !== 0;
}

function isAfter(parts: readonly number[], last: readonly number[]): boolean {
  const differs = parts.findIndex((part, at) => part !== last[at]);
  return differs >= 0 && (parts[differs] ?? 0) > (last[differs] ?? -1);
}

export function formColumns(grid: SourceGrid): FormColumns {
  const known = read.get(grid);
  if (known) return known;
  const questions = new Set<number>();
  const numbers = new Set<number>();
  const width = grid[0]?.length ?? 0;
  for (let column = 0; column < width - 1; column++) {
    const cells = grid.filter((row) => filled(row[column])).length;
    const asking = grid.filter((row) => asksAt(row, column)).length;
    if (asking > 1 && asking * 2 > cells) questions.add(column);
  }
  const first = Math.min(...questions);
  if (questions.size > 0) {
    const firstQuestion = grid.findIndex((row) => asksAt(row, first));
    for (let column = 0; column < first; column++)
      if (onlyCounts(grid, column, firstQuestion)) numbers.add(column);
  }
  const columns = { questions, numbers };
  read.set(grid, columns);
  return columns;
}

/** Whether the `cell`th cell of a form's `row` is only a question beside its answer, or a row's number. */
export function isFormLabel(grid: SourceGrid, row: number, cell: number): boolean {
  const slots = grid[row] ?? [];
  const column = slots.flatMap((slot, at) => (slot && !slot.continued ? [at] : []))[cell];
  if (column === undefined || !filled(slots[column])) return false;
  const { questions, numbers } = formColumns(grid);
  return questions.has(column)
    ? asksAt(slots, column)
    : numbers.has(column) && ITEM_NUMBER.test(slots[column]?.text.trim() ?? "");
}

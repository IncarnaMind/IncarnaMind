import type { Sheet } from "../../../core/documents/formats/grid";
import { cellIndex } from "../../../core/documents/formats/sheetLayout";
import type { WorkedCellMap } from "../../../core/documents/formats/xlsxChartSource";
import { BLOCK_BREAK, findNeedle, foldText, spansOf } from "./findText";

const COLUMNS = 16_384;

/** One place a query is in a cell's shown value: the `nth` in that cell. */
export interface SheetMatch {
  sheet: number;
  row: number;
  column: number;
  nth: number;
}

/** A sheet's shown values folded for Find, one after another, in row and column order. */
interface FoldedSheet {
  text: string;
  cells: { row: number; column: number; start: number }[];
}

function foldSheet(sheet: Sheet, workedCells?: ReadonlyMap<number, string>): FoldedSheet {
  const ordered = [...sheet.cells].sort((a, b) => a.row - b.row || a.column - b.column);
  const shown = sheet.layout?.shown;
  const cells: FoldedSheet["cells"] = [];
  let text = "";
  const append = (row: number, column: number, displayed: string) => {
    if (displayed === "") return;
    if (text !== "") text += BLOCK_BREAK;
    cells.push({ row, column, start: text.length });
    text += foldText(displayed);
  };
  if (!workedCells?.size) {
    for (const cell of ordered) {
      append(
        cell.row,
        cell.column,
        shown?.get(cellIndex(cell.row, cell.column))?.text ?? cell.value,
      );
    }
    return { text, cells };
  }
  const noValue = sheet.layout?.noValue;
  const worked: [number, string][] = [];
  for (const [index, value] of workedCells) {
    if (value !== "" && (!noValue || noValue.has(index))) worked.push([index, value]);
  }
  worked.sort((a, b) => a[0] - b[0]);
  let c = 0;
  let w = 0;
  while (c < ordered.length || w < worked.length) {
    const cell = ordered[c];
    const nextWorked = worked[w];
    const cellAt = cell ? cellIndex(cell.row, cell.column) : Infinity;
    const workedAt = nextWorked ? nextWorked[0] : Infinity;
    if (cell && cellAt <= workedAt) {
      append(cell.row, cell.column, shown?.get(cellAt)?.text ?? cell.value);
      c++;
      if (cellAt === workedAt) w++;
    } else if (nextWorked) {
      const column = workedAt % COLUMNS;
      append((workedAt - column) / COLUMNS, column, nextWorked[1]);
      w++;
    }
  }
  return { text, cells };
}

/** Every place `query` is in the workbook's shown values, sheet by sheet, row by row. */
export function sheetMatches(folded: readonly FoldedSheet[], query: string): SheetMatch[] {
  const needle = findNeedle(query);
  const matches: SheetMatch[] = [];
  folded.forEach(({ text, cells }, sheet) => {
    let at = 0;
    let previous: SheetMatch | null = null;
    for (const span of spansOf(text, needle)) {
      while (at + 1 < cells.length && (cells[at + 1]?.start ?? 0) <= span.start) at++;
      const cell = cells[at];
      if (!cell) continue;
      const nth =
        previous && previous.row === cell.row && previous.column === cell.column
          ? previous.nth + 1
          : 0;
      const match: SheetMatch = { sheet, row: cell.row, column: cell.column, nth };
      matches.push(match);
      previous = match;
    }
  });
  return matches;
}

export function foldWorkbook(
  sheets: readonly Sheet[],
  worked?: WorkedCellMap | null,
): FoldedSheet[] {
  return sheets.map((sheet) => foldSheet(sheet, worked?.get(sheet.name)?.cells));
}

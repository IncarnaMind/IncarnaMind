import type { Sheet } from "../../../core/documents/formats/grid";
import { cellIndex } from "../../../core/documents/formats/sheetLayout";
import { BLOCK_BREAK, findNeedle, foldText, spansOf } from "./findText";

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

function foldSheet(sheet: Sheet): FoldedSheet {
  const ordered = [...sheet.cells].sort((a, b) => a.row - b.row || a.column - b.column);
  const shown = sheet.layout?.shown;
  const cells: FoldedSheet["cells"] = [];
  let text = "";
  for (const cell of ordered) {
    const displayed = shown?.get(cellIndex(cell.row, cell.column))?.text ?? cell.value;
    if (displayed === "") continue;
    if (text !== "") text += BLOCK_BREAK;
    cells.push({ row: cell.row, column: cell.column, start: text.length });
    text += foldText(displayed);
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

export function foldWorkbook(sheets: readonly Sheet[]): FoldedSheet[] {
  return sheets.map(foldSheet);
}

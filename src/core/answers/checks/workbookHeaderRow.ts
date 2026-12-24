/**
 * Which row of a workbook's sheet heads its columns (#3278): its first row when that holds only
 * words, or one under a few rows of title and units, with figures below it in its columns.
 */
import { UNIT_LABEL_WORDS } from "../../../shared/unitLines";
import { isWorkbookTextFigure } from "../../../shared/workbookTable";
import type { WorkbookCell } from "../../workbooks/model";

const NUMBER_SHOWN = /^[\s(-]*[£$€¥]?\s*-?[\d,]*\.?\d+\s*[%)]?\s*[kKmMbB]?$/;

/**
 * Whether a formula names no cell, name or function: "=7000+2" is a number someone typed, and
 * ="Dues rose" a sentence (#5099). A colon or a bracket is a row's or another workbook's reference.
 */
export const isConstantFormula = (formula: string): boolean =>
  !/[\p{L}_\\$!:#[]/u.test(
    formula.replace(/"(?:[^"]|"")*"/gu, "").replace(/(?<=[\d.])E[+-]?(?=\d)/gu, ""),
  );

/** Whether the workbook works the cell out; one that saved no result shows what we work out. */
export const isWorkedOut = (cell: WorkbookCell): boolean =>
  cell.formula !== null && (cell.unsaved === true || !isConstantFormula(cell.formula));

/** A cell holding a number someone typed, not one a formula worked out. */
export const isTyped = (cell: WorkbookCell): boolean =>
  !isWorkedOut(cell) && typeof cell.saved === "number" && NUMBER_SHOWN.test(cell.shown);

const isHeaderRow = (cells: readonly WorkbookCell[]): boolean =>
  cells.length > 0 &&
  cells.every((cell) => !isWorkedOut(cell) && !isTyped(cell) && !isWorkbookTextFigure(cell.shown));

const MAX_PREAMBLE_ROWS = 10;

const PREAMBLE_MULTIPLIER = new RegExp(`×|x\\s*1[,0]+|${UNIT_LABEL_WORDS}`, "iu");

function isPreambleRow(cells: readonly WorkbookCell[]): boolean {
  if (cells.length <= 1) return true;
  const hasNumeric = cells.some(
    (cell) => isWorkedOut(cell) || isTyped(cell) || isWorkbookTextFigure(cell.shown),
  );
  if (!hasNumeric) return true;
  const firstText = cells[0]?.shown.trim() ?? "";
  return PREAMBLE_MULTIPLIER.test(firstText);
}

export function findHeaderRowIndex(
  rowNumbers: readonly number[],
  cellsOfRow: (row: number) => Iterable<WorkbookCell> | undefined,
): number {
  const first = rowNumbers[0];
  if (first === undefined) return -1;
  const firstCells = [...(cellsOfRow(first) ?? [])];
  // One cell of words over a row of headings is the sheet's title.
  const otherwise = isHeaderRow(firstCells) ? 0 : -1;
  if (otherwise === 0 && firstCells.length > 1) return 0;
  const limit = Math.min(rowNumbers.length - 1, MAX_PREAMBLE_ROWS);
  for (let idx = 1; idx < limit; idx++) {
    const prevRow = rowNumbers[idx - 1];
    if (prevRow === undefined || !isPreambleRow([...(cellsOfRow(prevRow) ?? [])])) return otherwise;
    const rowNum = rowNumbers[idx];
    if (rowNum === undefined) continue;
    const cells = [...(cellsOfRow(rowNum) ?? [])];
    if (cells.length < 2 || !isHeaderRow(cells)) continue;
    const headerCols = new Set(cells.map((cell) => cell.column));
    const hasDataBelow = rowNumbers.slice(idx + 1).some((below) => {
      const belowCells = cellsOfRow(below);
      if (!belowCells) return false;
      for (const cell of belowCells) {
        if (
          headerCols.has(cell.column) &&
          (isWorkedOut(cell) || isTyped(cell) || isWorkbookTextFigure(cell.shown))
        ) {
          return true;
        }
      }
      return false;
    });
    if (hasDataBelow) return idx;
  }
  return otherwise;
}

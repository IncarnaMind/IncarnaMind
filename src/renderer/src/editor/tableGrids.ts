import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { WORD_CHANGE_ID } from "../../../core/api";
import { givesValue, gridOfTable, type SourceGrid } from "../../../shared/charts";
import { dashGivesNoFigure, isDash } from "../../../shared/dashCells";
import { isFormLabel } from "../../../shared/formTable";
import { isShortRowName } from "../../../shared/rowNames";

/** Each table's reads, made once while the table stays the same. */
const grids = new WeakMap<ProseMirrorNode, SourceGrid>();
const noFigures = new WeakMap<ProseMirrorNode, ReadonlySet<number>>();
const formLabels = new WeakMap<ProseMirrorNode, ReadonlySet<number>>();
const rowNames = new WeakMap<ProseMirrorNode, ReadonlySet<number>>();

export function gridOf(table: ProseMirrorNode): SourceGrid {
  const grid = grids.get(table) ?? gridOfTable(table.toJSON(), WORD_CHANGE_ID);
  grids.set(table, grid);
  return grid;
}

/** Whether the paragraph at `pos` is in a table's value cell (`givesValue`), as the core reads it. */
export function inValueCell(doc: ProseMirrorNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth - 2; depth > 0; depth--) {
    const table = $pos.node(depth);
    if (table.type.name === "table")
      return givesValue(gridOf(table), $pos.index(depth), $pos.index(depth + 1));
  }
  return false;
}

/** The cells that `counts`, each by its place from the table's, read once for each table. */
function cellsWhere(
  table: ProseMirrorNode,
  read: WeakMap<ProseMirrorNode, ReadonlySet<number>>,
  counts: (cell: ProseMirrorNode, grid: SourceGrid, row: number, at: number) => boolean,
): ReadonlySet<number> {
  const known = read.get(table);
  if (known) return known;
  const grid = gridOf(table);
  const cells = new Set<number>();
  table.forEach((row, rowOffset, rowIndex) => {
    row.forEach((cell, cellOffset, cellIndex) => {
      if (counts(cell, grid, rowIndex, cellIndex)) cells.add(rowOffset + cellOffset + 2);
    });
  });
  read.set(table, cells);
  return cells;
}

/** The table's cells whose dash only says there is no figure. */
export const noFigureCells = (table: ProseMirrorNode): ReadonlySet<number> =>
  cellsWhere(
    table,
    noFigures,
    (cell, grid, row, at) => isDash(cell.textContent) && dashGivesNoFigure(grid, row, at),
  );

/** The cells of a form that only ask, or number a row (`isFormLabel`). */
export const formLabelCells = (table: ProseMirrorNode): ReadonlySet<number> =>
  cellsWhere(table, formLabels, (_, grid, row, at) => isFormLabel(grid, row, at));

export const rowNameCells = (table: ProseMirrorNode): ReadonlySet<number> =>
  cellsWhere(table, rowNames, (_, grid, row, at) => isShortRowName(grid, row, at));

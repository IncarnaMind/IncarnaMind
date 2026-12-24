import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { WORD_CHANGE_ID } from "../../../core/api";
import { givesValue, gridOfTable, type SourceGrid } from "../../../shared/charts";
import { dashGivesNoFigure, isDash } from "../../../shared/dashCells";

/** Each table's reads, made once while the table stays the same. */
const grids = new WeakMap<ProseMirrorNode, SourceGrid>();
const noFigures = new WeakMap<ProseMirrorNode, ReadonlySet<number>>();

function gridOf(table: ProseMirrorNode): SourceGrid {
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

/** The table's cells whose dash only says there is no figure, each by its place from the table's. */
export function noFigureCells(table: ProseMirrorNode): ReadonlySet<number> {
  const known = noFigures.get(table);
  if (known) return known;
  const grid = gridOf(table);
  const cells = new Set<number>();
  table.forEach((row, rowOffset, rowIndex) => {
    row.forEach((cell, cellOffset, cellIndex) => {
      if (isDash(cell.textContent) && dashGivesNoFigure(grid, rowIndex, cellIndex))
        cells.add(rowOffset + cellOffset + 2);
    });
  });
  noFigures.set(table, cells);
  return cells;
}

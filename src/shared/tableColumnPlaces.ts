import type { ProposalAttribute } from "../core/api";

/**
 * A table as its changes' decisions meet it: each row's own change, and each cell's, whether it
 * holds anything, how many columns it spans, and optionally how many rows it spans.
 */
export type TableGrid = readonly {
  ref: ProposalAttribute | null;
  cells: readonly {
    ref: ProposalAttribute | null;
    filled: boolean;
    span: number;
    rowspan?: number;
  }[];
}[];

/** A cell of a row the User added or pasted, in the place of a column a change takes out or puts in. */
export interface ColumnPlace {
  ref: ProposalAttribute;
  row: number;
  cell: number;
  /** What takes it out with the column's own cells: an Accept of a column taken out, a Reject of one put in. */
  on: "accept" | "reject";
  filled: boolean;
  /**
   * For a merged cell, which of its columns is the place: the decision narrows it by that one,
   * as deleting a column in the editor does, and it stays with its words. Null for a cell of its own.
   */
  within: number | null;
  /**
   * True when the cell itself carries `ref` (e.g. a `[suggested, normal]` horizontal merge) while
   * `ref` only owns a strict subset of its columns: deciding or omitting `ref` narrows this cell
   * and clears `ref` rather than dropping the whole cell.
   */
  ownMerged?: boolean;
  /** True when an `ownMerged` cell also covers a column not owned by any proposal of the same decision. */
  keepsNormal?: boolean;
}

/** Computes 2D visual column starts and effective width of each row, respecting `rowspan`. */
export function layoutGrid(grid: TableGrid): { starts: number[][]; widths: number[] } {
  const taken = grid.map(() => new Set<number>());
  const starts: number[][] = [];
  const widths: number[] = [];
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r] as TableGrid[number];
    const rowStarts: number[] = [];
    let col = 0;
    for (const cell of row.cells) {
      while (taken[r]?.has(col)) col++;
      rowStarts.push(col);
      const across = cell.span;
      const down = Math.min(cell.rowspan ?? 1, grid.length - r);
      for (let rr = r; rr < r + down; rr++) {
        for (let cc = col; cc < col + across; cc++) taken[rr]?.add(cc);
      }
      col += across;
    }
    while (taken[r]?.has(col)) col++;
    starts.push(rowStarts);
    widths.push(col);
  }
  return { starts, widths };
}

/**
 * The cells of rows the User added or pasted while a column's change waited that lie in the
 * place of that column's cells in the rows the change was made for, counted in visual columns
 * (respecting `colspan` and `rowspan`). The decision that takes the column's cells out takes these
 * out too, or narrows a merged cell there, or the row is left a column wider with its values under
 * other headings (#3958, #5192). One the User filled makes the change out of date when an Accept
 * would take it out; one a Reject would take out is drawn with the column it goes with. Rows of
 * another width than the change's are left as they are.
 */
export function cellsInColumnsOf(grid: TableGrid): {
  places: ColumnPlace[];
  outOfDate: Set<string>;
} {
  const { starts, widths } = layoutGrid(grid);
  const columns = new Map<
    string,
    {
      ref: ProposalAttribute;
      width: number;
      unit: Map<number, "accept" | "reject">;
      wide: Map<number, "accept" | "reject">;
    }
  >();
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r] as TableGrid[number];
    const rowStarts = starts[r] as number[];
    const width = widths[r] ?? 0;
    for (let c = 0; c < row.cells.length; c++) {
      const cell = row.cells[c] as TableGrid[number]["cells"][number];
      if (!cell.ref) continue;
      if (row.ref && row.ref.id === cell.ref.id && row.ref.kind === cell.ref.kind) continue;
      const on = cell.ref.kind === "delete" ? "accept" : "reject";
      const known = columns.get(cell.ref.id) ?? {
        ref: cell.ref,
        width,
        unit: new Map<number, "accept" | "reject">(),
        wide: new Map<number, "accept" | "reject">(),
      };
      if (known.width === width) {
        const at = rowStarts[c] ?? 0;
        if (cell.span === 1) known.unit.set(at, on);
        else {
          for (let offset = 0; offset < cell.span; offset++) known.wide.set(at + offset, on);
        }
      }
      columns.set(cell.ref.id, known);
    }
  }
  const allCols = new Map<"accept" | "reject", Set<number>>();
  for (const { unit, wide } of columns.values()) {
    const at = unit.size > 0 ? unit : wide;
    for (const [col, on] of at) {
      const set = allCols.get(on) ?? new Set<number>();
      set.add(col);
      allCols.set(on, set);
    }
  }
  const places: ColumnPlace[] = [];
  const outOfDate = new Set<string>();
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r] as TableGrid[number];
    const rowStarts = starts[r] as number[];
    const width = widths[r] ?? 0;
    for (const [id, { ref, width: expected, unit, wide }] of columns) {
      if (expected !== width) continue;
      const at = unit.size > 0 ? unit : wide;
      for (const [place, on] of at) {
        if (
          row.ref?.id === id &&
          ((on === "accept" && row.ref.kind === "delete") ||
            (on === "reject" && row.ref.kind === "insert"))
        )
          continue;
        const cellAt = rowStarts.findLastIndex((start) => start <= place);
        const cell = row.cells[cellAt];
        const cellStart = rowStarts[cellAt] ?? 0;
        if (!cell || place >= cellStart + cell.span) continue;
        const placeRef = {
          ...ref,
          kind: on === "accept" ? ("delete" as const) : ("insert" as const),
        };
        if (cell.ref?.id === id) {
          if (cell.span === 1) continue;
          let allOwned = true;
          let keepsNormal = false;
          const ownedAny = allCols.get(on);
          for (let offset = 0; offset < cell.span; offset++) {
            const col = cellStart + offset;
            if (!at.has(col)) allOwned = false;
            if (!ownedAny?.has(col)) keepsNormal = true;
          }
          if (allOwned) continue;
          places.push({
            ref: placeRef,
            row: r,
            cell: cellAt,
            on,
            filled: cell.filled,
            within: place - cellStart,
            ownMerged: true,
            ...(keepsNormal && { keepsNormal: true }),
          });
          continue;
        }
        const within = cell.span > 1 ? place - cellStart : null;
        places.push({ ref: placeRef, row: r, cell: cellAt, on, filled: cell.filled, within });
        if (on === "accept" && cell.filled && within === null) outOfDate.add(id);
      }
    }
  }
  return { places, outOfDate };
}

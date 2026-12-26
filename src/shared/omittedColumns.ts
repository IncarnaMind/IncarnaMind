import * as Y from "yjs";
import type { ProposalAttribute } from "../core/api";
import { cellsInColumnsOf, gridOf } from "./proposals";
import { spanOf } from "./tableRows";

export interface OmittedColumnCells {
  dropped: ReadonlySet<Y.XmlElement>;
  narrowed: ReadonlyMap<Y.XmlElement, number>;
}

const elementsOf = (parent: Y.XmlElement) =>
  parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

/**
 * Cells of rows the User added or pasted that sit in a suggested column being left out
 * (`isOmitted`), so those rows keep the cells of the other rows (#5192): unmerged cells are in
 * `dropped`; merged ones that span across a left-out column are in `narrowed` with how many
 * columns to take off their `colspan`.
 */
export function omittedColumnCells(
  table: Y.XmlElement,
  isOmitted: (ref: ProposalAttribute) => boolean,
): OmittedColumnCells {
  const dropped = new Set<Y.XmlElement>();
  const narrowed = new Map<Y.XmlElement, number>();
  const rows = elementsOf(table);
  // Rows being replaced as a whole (`ref.kind === "delete"`) still stay in a clean copy and carry
  // the added column's padding cells; include them when finding columns left out.
  const grid = gridOf(table).map((row) =>
    row.ref?.kind === "delete" ? { ...row, ref: null } : row,
  );
  const { places } = cellsInColumnsOf(grid);
  for (const place of places) {
    if (place.on !== "reject" || !isOmitted(place.ref)) continue;
    const row = rows[place.row];
    const cell = row ? elementsOf(row)[place.cell] : undefined;
    if (!cell) continue;
    if (place.within === null) {
      dropped.add(cell);
    } else {
      const cut = (narrowed.get(cell) ?? 0) + 1;
      if (cut >= spanOf(cell.getAttribute("colspan"))) {
        narrowed.delete(cell);
        dropped.add(cell);
      } else {
        narrowed.set(cell, cut);
      }
    }
  }
  return { dropped, narrowed };
}

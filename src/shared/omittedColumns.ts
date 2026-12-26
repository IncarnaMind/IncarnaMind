import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE, type ProposalAttribute } from "../core/api";
import { cellsInColumnsOf, gridOf, readProposalAttribute } from "./proposals";
import { spanOf } from "./tableRows";

export interface OmittedColumnCells {
  dropped: ReadonlySet<Y.XmlElement>;
  narrowed: ReadonlyMap<Y.XmlElement, number>;
}

const NONE: OmittedColumnCells = { dropped: new Set(), narrowed: new Map() };

const elementsOf = (parent: Y.XmlElement) =>
  parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

function hasOmittedCellProposal(
  table: Y.XmlElement,
  isOmitted: (ref: ProposalAttribute) => boolean,
): boolean {
  for (let row = table.firstChild; row; row = row.nextSibling) {
    if (!(row instanceof Y.XmlElement)) continue;
    for (let cell = row.firstChild; cell; cell = cell.nextSibling) {
      if (!(cell instanceof Y.XmlElement)) continue;
      const raw: unknown = cell.getAttribute(PROPOSAL_ATTRIBUTE);
      if (raw === undefined) continue;
      const ref = readProposalAttribute(raw);
      if (ref?.kind === "insert" && isOmitted(ref)) return true;
    }
  }
  return false;
}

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
  if (!hasOmittedCellProposal(table, isOmitted)) return NONE;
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

import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE, type ProposalAttribute } from "../core/api";
import { holdsContent, readProposalAttribute } from "./proposalChanges";
import {
  type ColumnPlace,
  cellsInColumnsOf,
  layoutGrid,
  type TableGrid,
} from "./tableColumnPlaces";
import { spanOf } from "./tableRows";

export { type ColumnPlace, cellsInColumnsOf, type TableGrid };

export interface CellSpanChange {
  ref: ProposalAttribute;
  cut: number;
  direction: "insert" | "delete";
}

export interface RowPlaceholder {
  column: number;
  colspan: number;
  rowspan: number;
  header: boolean;
}

export interface TableColumnState {
  dropped: ReadonlySet<Y.XmlElement>;
  narrowed: ReadonlyMap<Y.XmlElement, number>;
  keptMerged: ReadonlySet<Y.XmlElement>;
  inherited: ReadonlyMap<Y.XmlElement, ProposalAttribute>;
  spanChanges: ReadonlyMap<Y.XmlElement, CellSpanChange>;
  adjustedRowspan: ReadonlyMap<Y.XmlElement, number>;
  rowPlaceholders: ReadonlyMap<Y.XmlElement, readonly RowPlaceholder[]>;
  cellColumn: ReadonlyMap<Y.XmlElement, number>;
}

export interface OmittedColumnCells {
  dropped: ReadonlySet<Y.XmlElement>;
  narrowed: ReadonlyMap<Y.XmlElement, number>;
}

const EMPTY_STATE: TableColumnState = {
  dropped: new Set(),
  narrowed: new Map(),
  keptMerged: new Set(),
  inherited: new Map(),
  spanChanges: new Map(),
  adjustedRowspan: new Map(),
  rowPlaceholders: new Map(),
  cellColumn: new Map(),
};

const elementsOf = (parent: Y.XmlElement) =>
  parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

function hasTableProposal(table: Y.XmlElement): boolean {
  for (let row = table.firstChild; row; row = row.nextSibling) {
    if (!(row instanceof Y.XmlElement)) continue;
    if (row.getAttribute(PROPOSAL_ATTRIBUTE) !== undefined) return true;
    for (let cell = row.firstChild; cell; cell = cell.nextSibling) {
      if (cell instanceof Y.XmlElement && cell.getAttribute(PROPOSAL_ATTRIBUTE) !== undefined)
        return true;
    }
  }
  return false;
}

/**
 * Full column & row suggestion state for a table being exported or rendered (#5192):
 * - omitted columns (`isOmitted`): cells dropped, merged cells narrowed, `[suggested, normal]`
 *   merges kept narrowed without their proposal attribute;
 * - shown columns (`isShown`): User-added/pasted rows' cells inherit the column's proposal, and
 *   merged cells spanning a shown column record `spanChanges` for `<w:tcPrChange>`;
 * - omitted rows (`isOmitted`): `adjustedRowspan` and `rowPlaceholders` keep vertical spans whole.
 */
export function tableColumnState(
  table: Y.XmlElement,
  isOmitted: (ref: ProposalAttribute) => boolean,
  isShown: (ref: ProposalAttribute) => boolean = () => false,
): TableColumnState {
  if (!hasTableProposal(table)) return EMPTY_STATE;
  const rows = elementsOf(table);
  const rowCells = rows.map(elementsOf);
  const refOf = (el: Y.XmlElement) => readProposalAttribute(el.getAttribute(PROPOSAL_ATTRIBUTE));
  const grid: TableGrid = rows.map((row, r) => ({
    ref: refOf(row),
    cells: (rowCells[r] ?? []).map((cell) => ({
      ref: refOf(cell),
      filled: holdsContent(cell),
      span: spanOf(cell.getAttribute("colspan")),
      rowspan: spanOf(cell.getAttribute("rowspan")),
    })),
  }));
  const { starts } = layoutGrid(grid);
  const cellColumn = new Map<Y.XmlElement, number>();
  for (let r = 0; r < rows.length; r++) {
    const cells = rowCells[r] ?? [];
    const rowStarts = starts[r] ?? [];
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];
      if (cell) cellColumn.set(cell, rowStarts[c] ?? 0);
    }
  }

  const dropped = new Set<Y.XmlElement>();
  const narrowed = new Map<Y.XmlElement, number>();
  const keptMerged = new Set<Y.XmlElement>();
  const inherited = new Map<Y.XmlElement, ProposalAttribute>();
  const spanChanges = new Map<Y.XmlElement, CellSpanChange>();
  const { places } = cellsInColumnsOf(grid);

  for (const place of places) {
    const cell = rowCells[place.row]?.[place.cell];
    if (!cell) continue;
    if (place.on === "reject" && isOmitted(place.ref)) {
      if (place.within === null) {
        dropped.add(cell);
      } else {
        const cut = (narrowed.get(cell) ?? 0) + 1;
        if (cut >= spanOf(cell.getAttribute("colspan"))) {
          narrowed.delete(cell);
          keptMerged.delete(cell);
          dropped.add(cell);
        } else {
          narrowed.set(cell, cut);
          if (place.ownMerged) keptMerged.add(cell);
        }
      }
      continue;
    }
    if (!isShown(place.ref)) continue;
    const direction = place.on === "reject" ? "insert" : "delete";
    if (place.ownMerged) {
      keptMerged.add(cell);
      const prev = spanChanges.get(cell);
      if (!prev || prev.ref.id === place.ref.id) {
        spanChanges.set(cell, { ref: place.ref, cut: (prev?.cut ?? 0) + 1, direction });
      }
    } else if (place.within !== null) {
      const prev = spanChanges.get(cell);
      if (!prev || prev.ref.id === place.ref.id) {
        spanChanges.set(cell, { ref: place.ref, cut: (prev?.cut ?? 0) + 1, direction });
      }
    } else if (place.on === "reject" || (place.on === "accept" && !place.filled)) {
      if (!refOf(cell) && !inherited.has(cell)) inherited.set(cell, place.ref);
    }
  }

  const omittedRows = new Set<number>();
  for (let r = 0; r < rows.length; r++) {
    const rowRef = grid[r]?.ref;
    if (rowRef?.kind === "insert" && isOmitted(rowRef)) omittedRows.add(r);
  }
  const adjustedRowspan = new Map<Y.XmlElement, number>();
  const rowPlaceholders = new Map<Y.XmlElement, RowPlaceholder[]>();
  if (omittedRows.size > 0) {
    for (let r = 0; r < rows.length; r++) {
      const cells = rowCells[r] ?? [];
      for (const cell of cells) {
        if (dropped.has(cell)) continue;
        const ownRef = refOf(cell);
        if (ownRef?.kind === "insert" && isOmitted(ownRef) && !keptMerged.has(cell)) continue;
        const down = Math.min(spanOf(cell.getAttribute("rowspan")), rows.length - r);
        const staying: number[] = [];
        for (let rr = r; rr < r + down; rr++) if (!omittedRows.has(rr)) staying.push(rr);
        if (!omittedRows.has(r)) {
          if (staying.length !== spanOf(cell.getAttribute("rowspan"))) {
            adjustedRowspan.set(cell, Math.max(1, staying.length));
          }
          continue;
        }
        const first = staying[0];
        const targetRow = first === undefined ? undefined : rows[first];
        if (!targetRow) continue;
        const across = spanOf(cell.getAttribute("colspan")) - (narrowed.get(cell) ?? 0);
        if (across < 1) continue;
        const list = rowPlaceholders.get(targetRow) ?? [];
        list.push({
          column: cellColumn.get(cell) ?? 0,
          colspan: across,
          rowspan: staying.length,
          header: cell.nodeName === "tableHeader",
        });
        rowPlaceholders.set(targetRow, list);
      }
    }
  }

  return {
    dropped,
    narrowed,
    keptMerged,
    inherited,
    spanChanges,
    adjustedRowspan,
    rowPlaceholders,
    cellColumn,
  };
}

/** Convenience wrapper returning only dropped and narrowed cells for left-out columns. */
export function omittedColumnCells(
  table: Y.XmlElement,
  isOmitted: (ref: ProposalAttribute) => boolean,
): OmittedColumnCells {
  const { dropped, narrowed } = tableColumnState(table, isOmitted);
  return { dropped, narrowed };
}

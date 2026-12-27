import * as Y from "yjs";
import { GENERATED_MARK, PROPOSAL_ATTRIBUTE, type ProposalAttribute } from "../core/api";
import { cellsInColumnsOf, gridOf, layoutGrid, readProposalAttribute } from "./proposals";
import { spanOf } from "./tableRows";

export interface TableColumnState {
  dropped: ReadonlySet<Y.XmlElement>;
  narrowed: ReadonlyMap<Y.XmlElement, number>;
  /** Omitted AI-inserted cells that also hold non-generated User content (an older mixed merge). */
  keptUserCells: ReadonlySet<Y.XmlElement>;
  inherited: ReadonlyMap<Y.XmlElement, ProposalAttribute>;
}

export interface OmittedColumnCells {
  dropped: ReadonlySet<Y.XmlElement>;
  narrowed: ReadonlyMap<Y.XmlElement, number>;
}

const EMPTY_STATE: TableColumnState = {
  dropped: new Set(),
  narrowed: new Map(),
  keptUserCells: new Set(),
  inherited: new Map(),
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

/** Whether `node` holds any User content (text without `GENERATED_MARK`, or an inline node). */
export function hasUserCellContent(node: Y.XmlElement): boolean {
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as {
        insert: unknown;
        attributes?: Record<string, unknown>;
      }[]) {
        if (
          typeof run.insert === "string" &&
          run.insert !== "" &&
          !(run.attributes && GENERATED_MARK in run.attributes)
        )
          return true;
      }
    } else if (child instanceof Y.XmlElement) {
      if (child.nodeName !== "paragraph" && child.nodeName !== "heading") return true;
      if (hasUserCellContent(child)) return true;
    }
  }
  return false;
}

/**
 * Column suggestion state for a table being exported or rendered (#5192):
 * - omitted columns (`isOmitted`): cells in User-added rows dropped, ordinary merged cells narrowed;
 * - existing omitted inserted cells holding User content: kept in `keptUserCells` (narrowed, with
 *   AI `GENERATED_MARK` text stripped by readers);
 * - shown columns (`isShown`): User-added/pasted rows' cells inherit the column's proposal.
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
  const grid = gridOf(table);

  const dropped = new Set<Y.XmlElement>();
  const narrowed = new Map<Y.XmlElement, number>();
  const keptUserCells = new Set<Y.XmlElement>();
  const inherited = new Map<Y.XmlElement, ProposalAttribute>();

  for (const place of cellsInColumnsOf(grid).places) {
    const cell = rowCells[place.row]?.[place.cell];
    if (!cell) continue;
    if (place.on === "reject" && isOmitted(place.ref)) {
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
    } else if (
      isShown(place.ref) &&
      place.within === null &&
      (place.on === "reject" || (place.on === "accept" && !place.filled)) &&
      !refOf(cell) &&
      !inherited.has(cell)
    ) {
      inherited.set(cell, place.ref);
    }
  }

  // Older Notes that already hold a merged `[suggested, normal]` cell keep their User words in
  // clean copies while omitting unaccepted AI text and narrowing the omitted column(s).
  const { starts } = layoutGrid(grid);
  const ownedCols = new Map<string, Set<number>>();
  const mergedOmitted: {
    cell: Y.XmlElement;
    ref: ProposalAttribute;
    start: number;
    span: number;
  }[] = [];
  for (let r = 0; r < rows.length; r++) {
    for (const [c, cell] of (rowCells[r] ?? []).entries()) {
      const ref = refOf(cell);
      if (!ref || ref.kind !== "insert" || !isOmitted(ref)) continue;
      const start = starts[r]?.[c] ?? 0;
      const span = spanOf(cell.getAttribute("colspan"));
      if (span === 1) {
        const cols = ownedCols.get(ref.id) ?? new Set<number>();
        cols.add(start);
        ownedCols.set(ref.id, cols);
      } else if (hasUserCellContent(cell)) {
        mergedOmitted.push({ cell, ref, start, span });
      }
    }
  }
  for (const { cell, ref, start, span } of mergedOmitted) {
    keptUserCells.add(cell);
    const cols = ownedCols.get(ref.id);
    let cut = 0;
    for (let offset = 0; offset < span; offset++) if (cols?.has(start + offset)) cut++;
    if (cut > 0 && cut < span) narrowed.set(cell, (narrowed.get(cell) ?? 0) + cut);
  }

  return { dropped, narrowed, keptUserCells, inherited };
}

/** Convenience wrapper returning only dropped and narrowed cells for left-out columns. */
export function omittedColumnCells(
  table: Y.XmlElement,
  isOmitted: (ref: ProposalAttribute) => boolean,
): OmittedColumnCells {
  const { dropped, narrowed } = tableColumnState(table, isOmitted);
  return { dropped, narrowed };
}

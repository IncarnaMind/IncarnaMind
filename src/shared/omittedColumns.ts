import * as Y from "yjs";
import {
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  type ProposalAttribute,
  WORD_CHANGE_ID,
} from "../core/api";
import {
  addOnlyTargets,
  cellsInColumnsOf,
  gridOf,
  layoutGrid,
  readProposalAttribute,
} from "./proposals";
import { byColumns, spanOf } from "./tableRows";
import { holdsAiWords, keepsTypedWords } from "./typedWords";

export interface TableColumnState {
  dropped: ReadonlySet<Y.XmlElement>;
  narrowed: ReadonlyMap<Y.XmlElement, number>;
  /** Omitted AI-inserted cells/rows that stay for User content (with AI `GENERATED_MARK` text stripped). */
  keptUserCells: ReadonlySet<Y.XmlElement>;
  /** Moved-column cells kept empty so a User-typed cell in an added row keeps its column without duplicating moved words. */
  emptiedCells: ReadonlySet<Y.XmlElement>;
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
  emptiedCells: new Set(),
  inherited: new Map(),
};

const elementsOf = (parent: Y.XmlElement) =>
  parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

const plainText = (el: Y.XmlElement): string =>
  el
    .toArray()
    .map((c) =>
      c instanceof Y.XmlText ? c.toString() : c instanceof Y.XmlElement ? plainText(c) : "",
    )
    .join("\n");

/**
 * Finds inserted table rows and columns whose User-typed words must stay when omitted or rejected:
 * marked cells, unmarked cells in User-added rows under an inserted/moved column, and rows of a
 * combined (`together`) change.
 */
export function keptTableParts(
  table: Y.XmlElement,
  isTarget: (ref: ProposalAttribute) => boolean,
  hasTyped: (cell: Y.XmlElement) => boolean,
  addOnly: ReadonlySet<string> = addOnlyTargets(),
  forceKeepAll = false,
  narrowMerged = false,
): {
  keptColIds: Set<string>;
  keptRows: Set<Y.XmlElement>;
  keptCells: Set<Y.XmlElement>;
  emptiedCells: Set<Y.XmlElement>;
} {
  const stayingRequests = new Set<string>();
  const keptColIds = new Set<string>();
  const keptRows = new Set<Y.XmlElement>();
  const keptCells = new Set<Y.XmlElement>();
  const emptiedCells = new Set<Y.XmlElement>();
  const rows = elementsOf(table);
  const rowCells = rows.map(elementsOf);
  const refOf = (el: Y.XmlElement) => readProposalAttribute(el.getAttribute(PROPOSAL_ATTRIBUTE));

  const typedUnmarkedCols = new Set<string>();
  for (const place of cellsInColumnsOf(gridOf(table)).places) {
    if (place.on !== "reject" || place.within !== null || !isTarget(place.ref)) continue;
    const rowEl = rows[place.row];
    if (rowEl && refOf(rowEl)?.kind === "insert") continue;
    const cell = rowCells[place.row]?.[place.cell];
    if (cell && hasTyped(cell)) typedUnmarkedCols.add(place.ref.id);
  }

  const delCells = new Map<string, Set<string>>();
  const addDel = (id: string, cell: Y.XmlElement) => {
    const set = delCells.get(id) ?? new Set<string>();
    set.add(plainText(cell));
    delCells.set(id, set);
  };
  for (const [r, row] of rows.entries()) {
    const rowRef = refOf(row);
    for (const cell of rowCells[r] ?? []) {
      if (rowRef?.kind === "delete" && isTarget(rowRef)) addDel(rowRef.id, cell);
      const cellRef = refOf(cell);
      if (cellRef?.kind === "delete" && isTarget(cellRef)) addDel(cellRef.id, cell);
    }
  }

  const colCellsByReq = new Map<string, Y.XmlElement[]>();
  for (const [r, row] of rows.entries()) {
    const rowRef = refOf(row);
    const cells = rowCells[r] ?? [];
    if (rowRef?.kind === "insert" && isTarget(rowRef)) {
      const addOnlyRow = keepsTypedWords(rowRef, addOnly, () => holdsAiWords(row));
      const delSet = delCells.get(rowRef.id);
      const canKeep =
        forceKeepAll ||
        (!rowRef.id.startsWith(WORD_CHANGE_ID) && (addOnlyRow || holdsAiWords(row) || !!delSet));
      const isUserCell = (c: Y.XmlElement) =>
        hasTyped(c) &&
        (forceKeepAll || addOnlyRow || holdsAiWords(c) || !delSet?.has(plainText(c)));
      if (canKeep && cells.some(isUserCell)) {
        stayingRequests.add(rowRef.request);
        keptRows.add(row);
        if (!forceKeepAll && !addOnlyRow && delSet) {
          for (const c of cells)
            if (!holdsAiWords(c) && delSet.has(plainText(c))) emptiedCells.add(c);
        }
      }
      continue;
    }
    for (const cell of cells) {
      const ref = refOf(cell);
      if (ref?.kind !== "insert" || !isTarget(ref)) continue;
      const list = colCellsByReq.get(ref.request) ?? [];
      list.push(cell);
      colCellsByReq.set(ref.request, list);
    }
  }

  const cellTyped = (c: Y.XmlElement) =>
    (!narrowMerged || spanOf(c.getAttribute("colspan")) === 1) && hasTyped(c);
  const editedMovedCell = (c: Y.XmlElement) => {
    const ref = refOf(c);
    const delSet = ref && !ref.id.startsWith(WORD_CHANGE_ID) ? delCells.get(ref.id) : undefined;
    return Boolean(delSet && cellTyped(c) && !delSet.has(plainText(c)));
  };
  for (const [request, colCells] of colCellsByReq) {
    for (const group of byColumns(table, colCells)) {
      const refs = group.flatMap((c) => refOf(c) ?? []);
      const keeps = (ref: ProposalAttribute) =>
        forceKeepAll || keepsTypedWords(ref, addOnly, () => group.some(holdsAiWords));
      const keepGroup =
        (refs.every(keeps) && group.some(cellTyped)) ||
        refs.some((ref) => typedUnmarkedCols.has(ref.id)) ||
        group.some(editedMovedCell);
      if (!keepGroup) continue;
      stayingRequests.add(request);
      for (const ref of refs) keptColIds.add(ref.id);
      for (const cell of group) {
        const ref = refOf(cell);
        if (
          (ref && (keeps(ref) || (!ref.id.startsWith(WORD_CHANGE_ID) && !delCells.has(ref.id)))) ||
          editedMovedCell(cell)
        )
          keptCells.add(cell);
        else emptiedCells.add(cell);
      }
    }
    if (!stayingRequests.has(request)) continue;
    for (const cell of colCells) {
      if (keptCells.has(cell) || emptiedCells.has(cell)) continue;
      const ref = refOf(cell);
      if (
        ref &&
        (forceKeepAll || keepsTypedWords(ref, addOnly, () => colCells.some(holdsAiWords)))
      ) {
        keptColIds.add(ref.id);
        keptCells.add(cell);
      }
    }
  }
  return { keptColIds, keptRows, keptCells, emptiedCells };
}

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
  const kept = keptTableParts(table, isOmitted, hasUserCellContent, undefined, false, true);
  const keptUserCells = new Set<Y.XmlElement>([...kept.keptRows, ...kept.keptCells]);
  const emptiedCells = new Set<Y.XmlElement>(kept.emptiedCells);
  const inherited = new Map<Y.XmlElement, ProposalAttribute>();

  for (const place of cellsInColumnsOf(grid).places) {
    const cell = rowCells[place.row]?.[place.cell];
    if (!cell) continue;
    if (place.on === "reject" && isOmitted(place.ref)) {
      if (kept.keptColIds.has(place.ref.id)) continue;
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
      if (ref?.kind !== "insert" || !isOmitted(ref) || kept.keptColIds.has(ref.id)) continue;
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

  return { dropped, narrowed, keptUserCells, emptiedCells, inherited };
}

/** Convenience wrapper returning only dropped and narrowed cells for left-out columns. */
export function omittedColumnCells(
  table: Y.XmlElement,
  isOmitted: (ref: ProposalAttribute) => boolean,
): OmittedColumnCells {
  const { dropped, narrowed } = tableColumnState(table, isOmitted);
  return { dropped, narrowed };
}

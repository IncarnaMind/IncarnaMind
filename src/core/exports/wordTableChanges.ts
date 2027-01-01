import type * as Y from "yjs";
import { type TableColumnState, tableColumnState } from "../../shared/omittedColumns";
import { readProposalAttribute } from "../../shared/proposals";
import { spanOf } from "../../shared/tableRows";
import { PROPOSAL_ATTRIBUTE, WORD_CHANGE_ID } from "../api";
import { type Pendings, pendingOf, type ReviewReading, type TableCell } from "../mindText";
import type { DocxCellSpanChange } from "../tableDimensions";
import type { WordIds } from "./wordml";
import { changedBy, type Review, type Tracking } from "./wordReview";

/** Table column suggestion state for `mindJson` when entering a `table` or `tableRow`. */
export function childTableState(
  element: Y.XmlElement,
  review: ReviewReading | undefined,
  state: TableColumnState | undefined,
): TableColumnState | undefined {
  if (element.nodeName === "table") {
    return tableColumnState(
      element,
      (ref) => !pendingOf(ref, review),
      (ref) => pendingOf(ref, review) !== undefined && !review?.applies(ref.request),
    );
  }
  return element.nodeName === "tableRow" ? state : undefined;
}

/** Finalizes a `mindJson` node's attributes for table column suggestion state. */
export function tableNodeAttrs(
  element: Y.XmlElement,
  hasOwnAttribute: boolean,
  rowChange: unknown,
  state: TableColumnState | undefined,
): Record<string, unknown> {
  const kept = state?.keptUserCells.has(element) === true;
  const inherited = state?.inherited.get(element);
  const attrs: Record<string, unknown> = { ...element.getAttributes() };
  if (kept) delete attrs[PROPOSAL_ATTRIBUTE];
  const cut = state?.narrowed.get(element);
  const inheritedRow = readProposalAttribute(rowChange)?.id.startsWith(WORD_CHANGE_ID)
    ? null
    : rowChange;
  return {
    ...attrs,
    ...(cut ? { colspan: spanOf(attrs.colspan) - cut } : {}),
    ...(inherited
      ? { [PROPOSAL_ATTRIBUTE]: inherited }
      : !hasOwnAttribute && !kept && inheritedRow
        ? { [PROPOSAL_ATTRIBUTE]: inheritedRow }
        : {}),
  };
}

/** Returns only the cell's own pending changes (not already carried by its row). */
export function cellOnlyPending(cell: Pendings, row: Pendings): Pendings {
  const inserted =
    cell.inserted && cell.inserted.id !== row.inserted?.id ? cell.inserted : undefined;
  const deleted = cell.deleted && cell.deleted.id !== row.deleted?.id ? cell.deleted : undefined;
  return { ...(inserted && { inserted }), ...(deleted && { deleted }) };
}

/** `<w:cellIns/>` / `<w:cellDel/>` elements for `<w:tcPr>` in ECMA-376 order. */
export function cellChangeXml(review: Review, ids: WordIds, pending: Pendings | undefined): string {
  if (!pending) return "";
  if (pending.inserted) {
    const tracking = review.pending("insert", pending.inserted);
    return `<w:cellIns w:id="${ids.take("annotation")}"${changedBy(tracking)}/>`;
  }
  if (pending.deleted) {
    const tracking = review.pending("delete", pending.deleted);
    return `<w:cellDel w:id="${ids.take("annotation")}"${changedBy(tracking)}/>`;
  }
  return "";
}

/** Visual columns whose live single-span cells are all deleted by one author in native Word export. */
export function nativeDeletedColumns(
  layoutRows: readonly (readonly { cell: TableCell | null; continued: boolean }[])[],
  rows: readonly TableCell[][],
  rowDeleted: (row: TableCell[]) => boolean,
  review: Review | null | undefined,
): Map<number, Tracking> {
  const deletedCols = new Map<number, Tracking>();
  if (!review) return deletedCols;
  const byCol = new Map<number, Tracking | null>();
  layoutRows.forEach((slots, r) => {
    if (rowDeleted(rows[r] as TableCell[])) return;
    let col = 0;
    for (const { cell: each, continued } of slots) {
      const span = each?.colspan ?? 1;
      if (each && !continued && span === 1) {
        const del =
          each.cellChange?.deleted && !each.cellChange.inserted
            ? review.pending("delete", each.cellChange.deleted)
            : null;
        const prev = byCol.get(col);
        if (prev === undefined) byCol.set(col, del);
        else if (prev !== null && (!del || prev.author !== del.author)) byCol.set(col, null);
      }
      col += span;
    }
  });
  for (const [col, track] of byCol) if (track !== null) deletedCols.set(col, track);
  return deletedCols;
}

/** `<w:tcPrChange>` narrowing for a cell spanning pending deleted columns in native Word export. */
export function nativeSpanChangeAt(
  at: number,
  colspan: number,
  cellChange: TableCell["cellChange"],
  sizes: readonly number[],
  deletedCols: ReadonlyMap<number, Tracking>,
  ids: WordIds,
): DocxCellSpanChange | undefined {
  if (colspan <= 1 || deletedCols.size === 0 || cellChange?.deleted || cellChange?.inserted)
    return undefined;
  const hit: { c: number; track: Tracking }[] = [];
  for (let c = at; c < at + colspan; c++) {
    const track = deletedCols.get(c);
    if (track) hit.push({ c, track });
  }
  if (hit.length === 0 || hit.length >= colspan) return undefined;
  const first = hit[0] as { c: number; track: Tracking };
  if (hit.some((each) => each.track.author !== first.track.author)) return undefined;
  const delSet = new Set(hit.map((each) => each.c));
  let keptWidth = 0;
  for (let c = at; c < at + colspan; c++) if (!delSet.has(c)) keptWidth += sizes[c] ?? 0;
  return {
    keptSpan: colspan - hit.length,
    keptWidth: Math.max(1, keptWidth),
    attr: ` w:id="${ids.take("annotation")}"${changedBy(first.track)}`,
  };
}

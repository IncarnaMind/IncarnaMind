import type * as Y from "yjs";
import { type TableColumnState, tableColumnState } from "../../shared/omittedColumns";
import { spanOf } from "../../shared/tableRows";
import { PROPOSAL_ATTRIBUTE } from "../api";
import { type Pendings, pendingOf, type ReviewReading } from "../mindText";
import type { WordIds } from "./wordml";
import { changedBy, type Review } from "./wordReview";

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
  const kept =
    state?.keptUserCells.has(element) === true || state?.emptiedCells.has(element) === true;
  const inherited = state?.inherited.get(element);
  const attrs: Record<string, unknown> = { ...element.getAttributes() };
  if (kept) delete attrs[PROPOSAL_ATTRIBUTE];
  const cut = state?.narrowed.get(element);
  return {
    ...attrs,
    ...(cut ? { colspan: spanOf(attrs.colspan) - cut } : {}),
    ...(inherited
      ? { [PROPOSAL_ATTRIBUTE]: inherited }
      : !hasOwnAttribute && !kept && rowChange
        ? { [PROPOSAL_ATTRIBUTE]: rowChange }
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

import type * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import {
  type CellSpanChange,
  type TableColumnState,
  tableColumnState,
} from "../../shared/omittedColumns";
import { spanOf } from "../../shared/tableRows";
import { PROPOSAL_ATTRIBUTE } from "../api";
import { type Pendings, pendingOf, type ReviewReading } from "../mindText";
import type { WordIds } from "./wordml";
import { changedBy, type Review, type Tracking } from "./wordReview";

/** Merged cells spanning a shown suggested column, for `<w:tcPrChange>` in `document.ts` (#5192). */
export const tableSpanChanges = new WeakMap<NodeJSON, CellSpanChange>();

/** Synthetic placeholder cell nodes for staying rows beneath an omitted vertically-merged row. */
export function placeholderCellNodes(
  row: Y.XmlElement,
  state: TableColumnState | undefined,
): { col: number; node: NodeJSON }[] | null {
  const list = state?.rowPlaceholders.get(row);
  if (!list) return null;
  return list.map((ph) => ({
    col: ph.column,
    node: {
      type: ph.header ? "tableHeader" : "tableCell",
      attrs: { colspan: ph.colspan, rowspan: ph.rowspan },
      content: [{ type: "paragraph", attrs: {}, content: [] }],
    },
  }));
}

/** Table column/row state for `mindJson` when entering a `table` or `tableRow`. */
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

/** Finalizes a `mindJson` node's attributes for table column/row suggestion state. */
export function tableNodeAttrs(
  element: Y.XmlElement,
  node: NodeJSON,
  hasOwnAttribute: boolean,
  rowChange: unknown,
  state: TableColumnState | undefined,
): Record<string, unknown> {
  const spanChange = state?.spanChanges.get(element);
  if (spanChange) tableSpanChanges.set(node, spanChange);
  const kept = state?.keptMerged.has(element) === true;
  const inherited = state?.inherited.get(element);
  const attrs: Record<string, unknown> = { ...element.getAttributes() };
  if (kept) delete attrs[PROPOSAL_ATTRIBUTE];
  const cut = state?.narrowed.get(element);
  const adjRowspan = state?.adjustedRowspan.get(element);
  return {
    ...attrs,
    ...(cut ? { colspan: spanOf(attrs.colspan) - cut } : {}),
    ...(adjRowspan ? { rowspan: adjRowspan } : {}),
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
  let xml = "";
  if (pending.inserted) {
    const tracking = review.pending("insert", pending.inserted);
    xml += `<w:cellIns w:id="${ids.take("annotation")}"${changedBy(tracking)}/>`;
  }
  if (pending.deleted) {
    const tracking = review.pending("delete", pending.deleted);
    xml += `<w:cellDel w:id="${ids.take("annotation")}"${changedBy(tracking)}/>`;
  }
  return xml;
}

/** `<w:tcPrChange>` recording a cell's earlier width and `gridSpan` before a merge or split. */
export function cellPrChangeXml(
  tracking: Tracking,
  ids: WordIds,
  oldWidth: number,
  oldColspan: number,
  extraTcPr = "",
): string {
  const span = oldColspan > 1 ? `<w:gridSpan w:val="${oldColspan}"/>` : "";
  return `<w:tcPrChange w:id="${ids.take("annotation")}"${changedBy(tracking)}><w:tcPr><w:tcW w:w="${Math.max(1, oldWidth)}" w:type="dxa"/>${span}${extraTcPr}</w:tcPr></w:tcPrChange>`;
}

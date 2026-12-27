import type * as Y from "yjs";
import type { NodeJSON } from "../../shared/blockJson";
import { pxToTwips } from "../../shared/lengthUnits";
import {
  type CellSpanChange,
  type TableColumnState,
  tableColumnState,
} from "../../shared/omittedColumns";
import { spanOf } from "../../shared/tableRows";
import { PROPOSAL_ATTRIBUTE } from "../api";
import { child, elements, type XmlElement } from "../documents/formats/xml";
import {
  type Pendings,
  pendingOf,
  type ReviewReading,
  type TableCell,
  tableLayout,
} from "../mindText";
import { sliceOf } from "./packagePatch/text";
import type { WordIds } from "./wordml";
import { counterpartsOf, nodePendings } from "./wordPatch/mind";
import { Properties } from "./wordPatch/properties";
import { CELL_ORDER, extractNodeColumnWidths } from "./wordPatch/tableSize";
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
      (ref) => pendingOf(ref, review) !== undefined,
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

/** Computes rebuilt table layout, column widths, and `<w:tblGrid>` XML for `document.ts`. */
export function rebuiltTableGrid(text: string, element: XmlElement, rows: readonly NodeJSON[]) {
  const grid = child(element, "w:tblGrid");
  const widths = grid
    ? elements(grid)
        .filter((each) => each.name === "w:gridCol")
        .map((each) => Number(each.attrs["w:w"]) || 0)
    : [];
  const shapes: TableCell[][] = rows.map((row) =>
    (row.content ?? []).map((cell) => ({
      header: cell.type === "tableHeader",
      colspan: Math.max(Math.trunc(Number(cell.attrs?.colspan)) || 1, 1),
      rowspan: Math.max(Math.trunc(Number(cell.attrs?.rowspan)) || 1, 1),
      align: null,
      content: [],
    })),
  );
  const nodeOf = new Map<TableCell, NodeJSON>();
  for (const [r, cells] of shapes.entries()) {
    for (const [c, cell] of cells.entries())
      nodeOf.set(cell, (rows[r]?.content ?? [])[c] as NodeJSON);
  }
  const layout = tableLayout(shapes);
  const explicitWidths = extractNodeColumnWidths(rows);
  const total = widths.reduce((sum, width) => sum + width, 0) || 9000;
  const columnWidths =
    explicitWidths && explicitWidths.length === layout.columns
      ? explicitWidths.map((w) => Math.max(1, pxToTwips(w)))
      : widths.length === layout.columns && widths.every((width) => width > 0)
        ? widths
        : Array.from({ length: layout.columns }, () => Math.floor(total / layout.columns));
  const gridXml =
    !explicitWidths && grid && widths.length === layout.columns
      ? sliceOf(text, grid)
      : `<w:tblGrid>${columnWidths.map((width) => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>`;
  return { layout, nodeOf, columnWidths, gridXml, explicitWidths: explicitWidths !== null };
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

/** Whether any cell in `rows` has a cell-level tracked change or span change needing table rebuild. */
export function hasCellLevelTableChanges(
  rows: readonly NodeJSON[],
  reading: ReviewReading | undefined,
): boolean {
  for (const row of rows) {
    const rowPending = nodePendings(row, reading);
    for (const cell of row.content ?? []) {
      if (tableSpanChanges.has(cell)) return true;
      const own = cellOnlyPending(nodePendings(cell, reading), rowPending);
      if (own.inserted || own.deleted) return true;
    }
  }
  return false;
}

/**
 * Visual column indices added by the User across every existing row of a patched table,
 * so a new AI-inserted row's cells in those columns also carry the User's `<w:cellIns/>`.
 */
export function userAddedColumns(
  layoutRows: readonly (readonly { cell: TableCell | null; continued: boolean }[])[],
  rowOrigins: readonly { tr: XmlElement | null }[],
  nodeOf: ReadonlyMap<TableCell, NodeJSON>,
  hasOrigin: (node: NodeJSON) => boolean,
): Set<number> {
  if (!rowOrigins.some((each) => each.tr !== null)) return new Set();
  const originCols = new Set<number>();
  const newCols = new Set<number>();
  layoutRows.forEach((slots, r) => {
    if (!rowOrigins[r]?.tr) return;
    let col = 0;
    for (const slot of slots) {
      const span = slot.cell?.colspan ?? 1;
      if (slot.cell && !slot.continued) {
        const node = nodeOf.get(slot.cell);
        const target = node && hasOrigin(node) ? originCols : newCols;
        for (let c = col; c < col + span; c++) target.add(c);
      }
      col += span;
    }
  });
  for (const col of originCols) newCols.delete(col);
  return newCols;
}

export interface CellTrackingContext {
  review: Review;
  ids: WordIds;
  reading: ReviewReading | undefined;
  rowPending: Pendings;
  col: number;
  columnWidths: readonly number[];
  isNewRow: boolean;
  userAddedCol: boolean;
}

/** Builds an empty or `<w:vMerge/>`-continued `<w:tc>` slot for `rebuiltTable`. */
export function continuedSlotXml(
  slot: { cell: TableCell | null; continued: boolean },
  nodeOf: ReadonlyMap<TableCell, NodeJSON>,
  width: number,
  colspan: number,
  review: Review,
  ids: WordIds,
  reading: ReviewReading | undefined,
  rowPending: Pendings,
): string {
  const contNode = slot.cell ? nodeOf.get(slot.cell) : undefined;
  const contChange = contNode
    ? cellChangeXml(review, ids, cellOnlyPending(nodePendings(contNode, reading), rowPending))
    : "";
  const span = colspan > 1 ? `<w:gridSpan w:val="${colspan}"/>` : "";
  const merge = slot.continued ? "<w:vMerge/>" : "";
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${span}${merge}${contChange}</w:tcPr><w:p/></w:tc>`;
}

/** Maps each paragraph key in `baseRows` back to its originating `<w:tc>`, `<w:tr>`, and cell node. */
export function baseCellOrigins(
  baseRows: readonly NodeJSON[],
  origins: ReadonlyMap<NodeJSON, XmlElement>,
  baseKey: (node: NodeJSON) => string | null,
): Map<string, { tc: XmlElement; tr: XmlElement; node: NodeJSON }> {
  const baseCells = new Map<string, { tc: XmlElement; tr: XmlElement; node: NodeJSON }>();
  for (const baseRow of baseRows) {
    const tr = origins.get(baseRow);
    for (const baseCell of baseRow.content ?? []) {
      const tc = origins.get(baseCell);
      if (!tr || !tc) continue;
      for (const inner of counterpartsOf(baseCell.content ?? [], baseKey)) {
        if (inner.key) baseCells.set(inner.key, { tc, tr, node: baseCell });
      }
    }
  }
  return baseCells;
}

/** Builds `<w:tcPr>` XML for a rebuilt cell and reports whether its body needs `userInsert` wrapping. */
export function rebuiltCellProperties(
  text: string,
  node: NodeJSON,
  origin: { tc: XmlElement; node: NodeJSON } | null,
  shape: TableCell,
  width: number,
  ctx: CellTrackingContext,
): { tcPrXml: string; wrapUserBody: boolean } {
  const tcPr = origin ? child(origin.tc, "w:tcPr") : undefined;
  const properties = Properties.ofOrder("w:tcPr", tcPr ? sliceOf(text, tcPr) : "", CELL_ORDER);
  properties.set("w:tcW", `<w:tcW w:w="${width}" w:type="dxa"/>`);
  properties.remove("w:hMerge", "w:vMerge", "w:gridSpan", "w:cellIns", "w:cellDel", "w:tcPrChange");
  if (shape.colspan > 1) properties.set("w:gridSpan", `<w:gridSpan w:val="${shape.colspan}"/>`);
  if (shape.rowspan > 1) properties.set("w:vMerge", '<w:vMerge w:val="restart"/>');
  const cellPending = cellOnlyPending(nodePendings(node, ctx.reading), ctx.rowPending);
  const userInsert = ctx.review.user("insert");
  const trackNewUserCell =
    !origin &&
    userInsert !== null &&
    !cellPending.inserted &&
    !cellPending.deleted &&
    (!ctx.isNewRow || ctx.userAddedCol);
  if (cellPending.inserted) {
    properties.set(
      "w:cellIns",
      cellChangeXml(ctx.review, ctx.ids, { inserted: cellPending.inserted }),
    );
  } else if (trackNewUserCell && userInsert) {
    properties.set(
      "w:cellIns",
      `<w:cellIns w:id="${ctx.ids.take("annotation")}"${changedBy(userInsert)}/>`,
    );
  }
  if (cellPending.deleted) {
    properties.set(
      "w:cellDel",
      cellChangeXml(ctx.review, ctx.ids, { deleted: cellPending.deleted }),
    );
  }
  const spanChange = tableSpanChanges.get(node);
  const spanPending = spanChange ? pendingOf(spanChange.ref, ctx.reading) : undefined;
  if (spanChange && spanPending) {
    const oldSpan = Math.max(1, shape.colspan - spanChange.cut);
    const oldWidth = ctx.columnWidths
      .slice(ctx.col, ctx.col + oldSpan)
      .reduce((sum, each) => sum + each, 0);
    properties.set(
      "w:tcPrChange",
      cellPrChangeXml(ctx.review.pending("insert", spanPending), ctx.ids, oldWidth, oldSpan),
    );
  } else if (origin && userInsert) {
    const baseSpan = spanOf(origin.node.attrs?.colspan);
    if (shape.colspan < baseSpan) {
      const oldWidth = Number(tcPr && child(tcPr, "w:tcW")?.attrs["w:w"]) || width;
      properties.set("w:tcPrChange", cellPrChangeXml(userInsert, ctx.ids, oldWidth, baseSpan));
    }
  }
  return {
    tcPrXml: properties.toXml() || "<w:tcPr/>",
    wrapUserBody: trackNewUserCell && !ctx.isNewRow,
  };
}

import type { NodeJSON } from "../../../shared/blockJson";
import { pxToTwips } from "../../../shared/lengthUnits";
import { spanOf } from "../../../shared/tableRows";
import { child, elements, type XmlElement } from "../../documents/formats/xml";
import {
  type Pendings,
  pendingOf,
  type ReviewReading,
  type TableCell,
  tableLayout,
} from "../../mindText";
import { sliceOf } from "../packagePatch/text";
import type { WordIds } from "../wordml";
import { changedBy, type Review } from "../wordReview";
import {
  cellChangeXml,
  cellOnlyPending,
  cellPrChangeXml,
  tableSpanChanges,
} from "../wordTableChanges";
import { counterpartsOf, nodePendings } from "./mind";
import { Properties } from "./properties";
import { CELL_ORDER, extractNodeColumnWidths } from "./tableSize";

export interface CellOrigin {
  tc: XmlElement;
  tr: XmlElement;
  node: NodeJSON;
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

/** Maps each paragraph key in `baseRows` back to its originating `<w:tc>`, `<w:tr>`, and cell node. */
export function baseCellOrigins(
  baseRows: readonly NodeJSON[],
  origins: ReadonlyMap<NodeJSON, XmlElement>,
  baseKey: (node: NodeJSON) => string | null,
): Map<string, CellOrigin> {
  const baseCells = new Map<string, CellOrigin>();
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

/** Splits a merged cell's blocks by their originating base `<w:tc>` so absorbed paragraphs stay tracked against their own cell. */
export function mergedCellGroups(
  items: readonly NodeJSON[],
  origin: { tc: XmlElement; node: NodeJSON },
  keyOfItem: (item: NodeJSON) => string | null,
  baseCells: ReadonlyMap<string, CellOrigin>,
  used: Set<XmlElement>,
): { source: { tc: XmlElement; node: NodeJSON }; items: NodeJSON[] }[] {
  const groups: { source: { tc: XmlElement; node: NodeJSON }; items: NodeJSON[] }[] = [
    { source: origin, items: [] },
  ];
  for (const item of items) {
    const key = keyOfItem(item);
    const found = key ? baseCells.get(key) : undefined;
    const last = groups.at(-1) as { source: { tc: XmlElement; node: NodeJSON }; items: NodeJSON[] };
    if (found && found.tc !== last.source.tc && !used.has(found.tc)) {
      used.add(found.tc);
      groups.push({ source: found, items: [item] });
    } else last.items.push(item);
  }
  return groups.filter((group) => group.items.length > 0 || group.source === origin);
}

/** Builds an empty or `<w:vMerge/>`-continued `<w:tc>` slot for `rebuiltTable`. */
export function continuedSlotXml(
  slot: { cell: TableCell | null; continued: boolean },
  nodeOf: ReadonlyMap<TableCell, NodeJSON>,
  width: number,
  colspan: number,
  ctx: CellTrackingContext,
  hasOrigin: boolean,
): string {
  const contNode = slot.cell ? nodeOf.get(slot.cell) : undefined;
  const contPending = contNode
    ? cellOnlyPending(nodePendings(contNode, ctx.reading), ctx.rowPending)
    : undefined;
  let tracking = cellChangeXml(ctx.review, ctx.ids, contPending);
  const userInsert = ctx.review.user("insert");
  if (
    slot.continued &&
    !hasOrigin &&
    userInsert &&
    !contPending?.inserted &&
    !contPending?.deleted &&
    (!ctx.isNewRow || ctx.userAddedCol)
  ) {
    tracking += `<w:cellIns w:id="${ctx.ids.take("annotation")}"${changedBy(userInsert)}/>`;
  }
  const merge = slot.continued ? "<w:vMerge/>" : "";
  let writtenSpan = colspan;
  let writtenWidth = width;
  const spanChange = contNode ? tableSpanChanges.get(contNode) : undefined;
  const spanPending = spanChange ? pendingOf(spanChange.ref, ctx.reading) : undefined;
  if (slot.continued && spanChange && spanPending) {
    const narrow = Math.max(1, colspan - spanChange.cut);
    const oldSpan = spanChange.direction === "insert" ? narrow : colspan;
    if (spanChange.direction === "delete") {
      writtenSpan = narrow;
      writtenWidth = ctx.columnWidths.slice(ctx.col, ctx.col + narrow).reduce((s, w) => s + w, 0);
    }
    const oldWidth = ctx.columnWidths.slice(ctx.col, ctx.col + oldSpan).reduce((s, w) => s + w, 0);
    tracking += cellPrChangeXml(
      ctx.review.pending(spanChange.direction, spanPending),
      ctx.ids,
      oldWidth,
      oldSpan,
      merge,
    );
  }
  const span = writtenSpan > 1 ? `<w:gridSpan w:val="${writtenSpan}"/>` : "";
  return `<w:tc><w:tcPr><w:tcW w:w="${Math.max(1, writtenWidth)}" w:type="dxa"/>${span}${merge}${tracking}</w:tcPr><w:p/></w:tc>`;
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
  properties.remove("w:hMerge", "w:vMerge", "w:gridSpan");
  const mergeXml = shape.rowspan > 1 ? '<w:vMerge w:val="restart"/>' : "";
  if (shape.colspan > 1) properties.set("w:gridSpan", `<w:gridSpan w:val="${shape.colspan}"/>`);
  if (mergeXml) properties.set("w:vMerge", mergeXml);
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
    const narrow = Math.max(1, shape.colspan - spanChange.cut);
    const oldSpan = spanChange.direction === "insert" ? narrow : shape.colspan;
    if (spanChange.direction === "delete") {
      const narrowWidth = ctx.columnWidths
        .slice(ctx.col, ctx.col + narrow)
        .reduce((sum, each) => sum + each, 0);
      properties.set("w:tcW", `<w:tcW w:w="${Math.max(1, narrowWidth)}" w:type="dxa"/>`);
      if (narrow > 1) properties.set("w:gridSpan", `<w:gridSpan w:val="${narrow}"/>`);
      else properties.remove("w:gridSpan");
    }
    const oldWidth = ctx.columnWidths
      .slice(ctx.col, ctx.col + oldSpan)
      .reduce((sum, each) => sum + each, 0);
    properties.set(
      "w:tcPrChange",
      cellPrChangeXml(
        ctx.review.pending(spanChange.direction, spanPending),
        ctx.ids,
        oldWidth,
        oldSpan,
        mergeXml,
      ),
    );
  } else if (origin && userInsert) {
    const baseSpan = spanOf(origin.node.attrs?.colspan);
    if (shape.colspan < baseSpan) {
      const oldWidth = Number(tcPr && child(tcPr, "w:tcW")?.attrs["w:w"]) || width;
      properties.set(
        "w:tcPrChange",
        cellPrChangeXml(userInsert, ctx.ids, oldWidth, baseSpan, mergeXml),
      );
    }
  }
  return {
    tcPrXml: properties.toXml() || "<w:tcPr/>",
    wrapUserBody: trackNewUserCell && !ctx.isNewRow,
  };
}

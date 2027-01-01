import type { NodeJSON } from "../../../shared/blockJson";
import { pxToTwips } from "../../../shared/lengthUnits";
import { child, elements, type XmlElement } from "../../documents/formats/xml";
import { type Pendings, type ReviewReading, type TableCell, tableLayout } from "../../mindText";
import { sliceOf } from "../packagePatch/text";
import type { WordIds } from "../wordml";
import { changedBy, type Review, type Tracking } from "../wordReview";
import { cellChangeXml, cellOnlyPending } from "../wordTableChanges";
import { counterpartsOf, nodePendings } from "./mind";
import { Properties } from "./properties";
import {
  type CellTrackTag,
  type ResolvedTableMarks,
  rebuiltResolvedMarks,
} from "./tableResolvedMarks";
import { CELL_ORDER, extractNodeColumnWidths } from "./tableSize";

export { deletedColumnsAt, gridXmlWithDeleted, removedBaseColumns } from "./tableDeletedColumns";
export { rebuiltTableTracking, removedRowAlignment, removedRowSplices } from "./tableRemovedRows";
export { sameShapeTableSplices } from "./tableResolvedMarks";

export interface CellOrigin {
  tc: XmlElement;
  tr: XmlElement;
  node: NodeJSON;
}

export interface BaseColumnTrack {
  tag: "w:cellIns" | "w:cellDel";
  tracking: Tracking;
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
  baseCol: BaseColumnTrack | undefined;
  resolvedCells?: ReadonlyMap<XmlElement, ReadonlySet<CellTrackTag>>;
  resolvedCols?: ReadonlyMap<number, CellTrackTag>;
}

/** Whether any cell in `rows` has a cell-level tracked change needing table rebuild. */
export function hasCellLevelTableChanges(
  rows: readonly NodeJSON[],
  reading: ReviewReading | undefined,
): boolean {
  for (const row of rows) {
    const rowPending = nodePendings(row, reading);
    for (const cell of row.content ?? []) {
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
  const nodeOf = new Map<TableCell, NodeJSON>();
  const shapes: TableCell[][] = rows.map((row) =>
    (row.content ?? []).map((node) => {
      const cell: TableCell = {
        header: node.type === "tableHeader",
        colspan: Math.max(Math.trunc(Number(node.attrs?.colspan)) || 1, 1),
        rowspan: Math.max(Math.trunc(Number(node.attrs?.rowspan)) || 1, 1),
        align: null,
        content: [],
      };
      nodeOf.set(cell, node);
      return cell;
    }),
  );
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
  return {
    layout,
    nodeOf,
    columnWidths,
    baseWidths: widths,
    gridXml,
    explicitWidths: explicitWidths !== null,
  };
}

function tcBaseTrack(tc: XmlElement, stripped?: ReadonlySet<CellTrackTag>): BaseColumnTrack | null {
  const tcPr = child(tc, "w:tcPr");
  const ins = tcPr && !stripped?.has("w:cellIns") ? child(tcPr, "w:cellIns") : undefined;
  const del = tcPr && !stripped?.has("w:cellDel") ? child(tcPr, "w:cellDel") : undefined;
  const mark = ins ?? del;
  if (!mark) return null;
  const tag = ins ? "w:cellIns" : "w:cellDel";
  return {
    tag,
    tracking: {
      kind: ins ? "insert" : "delete",
      author: mark.attrs["w:author"] ?? "",
      date: mark.attrs["w:date"] ?? "",
    },
  };
}

/**
 * Column-level tracking inferred from surviving non-deleted base rows:
 * - `added`: columns added by the User across every base row (so new AI rows carry `<w:cellIns>`).
 * - `base`: columns where every base row already carries an imported `<w:cellIns>` or `<w:cellDel>`
 *   (so newly added or padded rows inherit it and stay uniform when Word accepts or rejects).
 */
export function baseColumnTracking(
  layoutRows: readonly (readonly { cell: TableCell | null; continued: boolean }[])[],
  rowOrigins: readonly { tr: XmlElement | null }[],
  nodeOf: ReadonlyMap<TableCell, NodeJSON>,
  originOf: (node: NodeJSON) => CellOrigin | null,
  resolved?: ResolvedTableMarks,
): { added: Set<number>; base: Map<number, BaseColumnTrack> } {
  const originCols = new Set<number>();
  const newCols = new Set<number>();
  const base = new Map<number, BaseColumnTrack | null>();
  let liveBaseRows = 0;
  layoutRows.forEach((slots, r) => {
    const tr = rowOrigins[r]?.tr;
    if (!tr) return;
    const trPr = child(tr, "w:trPr");
    if (trPr && child(trPr, "w:del") && !resolved?.rows.get(tr)?.has("w:del")) return;
    liveBaseRows++;
    let col = 0;
    for (const slot of slots) {
      const span = slot.cell?.colspan ?? 1;
      if (slot.cell && !slot.continued) {
        const node = nodeOf.get(slot.cell);
        const origin = node ? originOf(node) : null;
        const target = origin ? originCols : newCols;
        for (let c = col; c < col + span; c++) target.add(c);
        if (origin) {
          const track = span === 1 ? tcBaseTrack(origin.tc, resolved?.cells.get(origin.tc)) : null;
          for (let c = col; c < col + span; c++) {
            const prev = base.get(c);
            if (prev === undefined) base.set(c, track);
            else if (
              prev !== null &&
              (!track || prev.tag !== track.tag || prev.tracking.author !== track.tracking.author)
            )
              base.set(c, null);
          }
        }
      }
      col += span;
    }
  });
  if (liveBaseRows === 0) return { added: new Set(), base: new Map() };
  for (const col of originCols) newCols.delete(col);
  const kept = new Map<number, BaseColumnTrack>();
  for (const [col, track] of base) if (track !== null) kept.set(col, track);
  return { added: newCols, base: kept };
}

export function rebuiltColumnTracking(
  layoutRows: readonly (readonly { cell: TableCell | null; continued: boolean }[])[],
  rowOrigins: readonly { tr: XmlElement | null }[],
  baseRows: readonly { tr: XmlElement; node: NodeJSON }[],
  rows: readonly NodeJSON[],
  nodeOf: ReadonlyMap<TableCell, NodeJSON>,
  originOf: (node: NodeJSON) => CellOrigin | null,
) {
  const resolved = rebuiltResolvedMarks(layoutRows, rowOrigins, baseRows, rows, nodeOf, originOf);
  return {
    resolved,
    ...baseColumnTracking(layoutRows, rowOrigins, nodeOf, originOf, resolved),
  };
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
  if (!hasOrigin && !contPending?.inserted && !contPending?.deleted) {
    if (ctx.baseCol)
      tracking += `<${ctx.baseCol.tag} w:id="${ctx.ids.take("annotation")}"${changedBy(ctx.baseCol.tracking)}/>`;
    else if (slot.continued && userInsert && (!ctx.isNewRow || ctx.userAddedCol))
      tracking += `<w:cellIns w:id="${ctx.ids.take("annotation")}"${changedBy(userInsert)}/>`;
  }
  const merge = slot.continued ? "<w:vMerge/>" : "";
  const span = colspan > 1 ? `<w:gridSpan w:val="${colspan}"/>` : "";
  return `<w:tc><w:tcPr><w:tcW w:w="${Math.max(1, width)}" w:type="dxa"/>${span}${merge}${tracking}</w:tcPr><w:p/></w:tc>`;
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
  if (origin) {
    const stripped = ctx.resolvedCells?.get(origin.tc);
    if (stripped && stripped.size > 0) properties.remove(...stripped);
    const baseRowspan = Math.max(Math.trunc(Number(origin.node.attrs?.rowspan)) || 1, 1);
    if (shape.rowspan !== baseRowspan) properties.remove("w:cellMerge");
  }
  if (shape.colspan > 1) properties.set("w:gridSpan", `<w:gridSpan w:val="${shape.colspan}"/>`);
  if (shape.rowspan > 1) properties.set("w:vMerge", '<w:vMerge w:val="restart"/>');
  const cellPending = cellOnlyPending(nodePendings(node, ctx.reading), ctx.rowPending);
  const userInsert = ctx.review.user("insert");
  const trackNewUserCell =
    !origin &&
    !ctx.baseCol &&
    !ctx.resolvedCols?.has(ctx.col) &&
    userInsert !== null &&
    !cellPending.inserted &&
    !cellPending.deleted &&
    (!ctx.isNewRow || ctx.userAddedCol);
  const setCellTrack = (tag: "w:cellIns" | "w:cellDel", xml: string) => {
    properties.remove("w:cellIns", "w:cellDel", "w:cellMerge");
    properties.set(tag, xml);
  };
  if (cellPending.inserted)
    setCellTrack(
      "w:cellIns",
      cellChangeXml(ctx.review, ctx.ids, { inserted: cellPending.inserted }),
    );
  else if (!origin && !cellPending.deleted && ctx.baseCol?.tag === "w:cellIns")
    setCellTrack(
      "w:cellIns",
      `<w:cellIns w:id="${ctx.ids.take("annotation")}"${changedBy(ctx.baseCol.tracking)}/>`,
    );
  else if (trackNewUserCell && userInsert)
    setCellTrack(
      "w:cellIns",
      `<w:cellIns w:id="${ctx.ids.take("annotation")}"${changedBy(userInsert)}/>`,
    );
  else if (cellPending.deleted)
    setCellTrack("w:cellDel", cellChangeXml(ctx.review, ctx.ids, { deleted: cellPending.deleted }));
  else if (!origin && !cellPending.inserted && ctx.baseCol?.tag === "w:cellDel")
    setCellTrack(
      "w:cellDel",
      `<w:cellDel w:id="${ctx.ids.take("annotation")}"${changedBy(ctx.baseCol.tracking)}/>`,
    );
  return {
    tcPrXml: properties.toXml() || "<w:tcPr/>",
    wrapUserBody: trackNewUserCell && !ctx.isNewRow,
  };
}

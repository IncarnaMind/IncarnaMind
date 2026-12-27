import type { NodeJSON } from "../../../shared/blockJson";
import { pxToTwips } from "../../../shared/lengthUnits";
import { spanOf } from "../../../shared/tableRows";
import { child, elements, type XmlElement } from "../../documents/formats/xml";
import { type Pendings, type ReviewReading, type TableCell, tableLayout } from "../../mindText";
import { sliceOf } from "../packagePatch/text";
import type { WordIds } from "../wordml";
import { changedBy, type Review, type Tracking } from "../wordReview";
import { cellChangeXml, cellOnlyPending } from "../wordTableChanges";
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

export interface RemovedBaseColumn {
  at: number;
  width: number;
  byRow: Map<XmlElement, { tc: XmlElement; node: NodeJSON }>;
}

/** Finds base columns deleted across every surviving row so `trackChanges` can emit `<w:cellDel>`. */
export function removedBaseColumns(
  baseRows: readonly { tr: XmlElement; node: NodeJSON }[],
  rows: readonly NodeJSON[],
  rowOrigins: readonly { tr: XmlElement | null }[],
  originOf: (cell: NodeJSON) => CellOrigin | null,
  origins: ReadonlyMap<NodeJSON, XmlElement>,
  baseWidths: readonly number[],
  fallbackWidth: number,
  currentColumns: number,
): RemovedBaseColumn[] {
  const surviving = rowOrigins.flatMap((each) =>
    each.tr ? baseRows.filter((b) => b.tr === each.tr) : [],
  );
  if (surviving.length === 0) return [];
  const usedTcs = new Set<XmlElement>();
  for (const row of rows) {
    for (const cell of row.content ?? []) {
      const origin = originOf(cell);
      if (!origin) continue;
      if (spanOf(cell.attrs?.colspan) > spanOf(origin.node.attrs?.colspan)) return [];
      usedTcs.add(origin.tc);
    }
  }
  const baseByRow = new Map<XmlElement, Map<number, { tc: XmlElement; node: NodeJSON }>>();
  let maxCols = 0;
  for (const baseRow of surviving) {
    const map = new Map<number, { tc: XmlElement; node: NodeJSON }>();
    let col = 0;
    for (const cell of baseRow.node.content ?? []) {
      const tc = origins.get(cell);
      const across = spanOf(cell.attrs?.colspan);
      if (tc && across === 1 && spanOf(cell.attrs?.rowspan) === 1) map.set(col, { tc, node: cell });
      col += across;
    }
    maxCols = Math.max(maxCols, col);
    baseByRow.set(baseRow.tr, map);
  }
  const removed: RemovedBaseColumn[] = [];
  let keptSoFar = 0;
  for (let c = 0; c < maxCols; c++) {
    const byRow = new Map<XmlElement, { tc: XmlElement; node: NodeJSON }>();
    if (
      surviving.every((baseRow) => {
        const entry = baseByRow.get(baseRow.tr)?.get(c);
        if (!entry || usedTcs.has(entry.tc)) return false;
        byRow.set(baseRow.tr, entry);
        return true;
      })
    ) {
      removed.push({
        at: Math.min(keptSoFar, currentColumns),
        width: baseWidths[c] || fallbackWidth,
        byRow,
      });
    } else keptSoFar++;
  }
  return removed;
}

/** Emits `<w:tc>` deletions for every User-deleted column positioned at `at` in row `tr`. */
export function deletedColumnsAt(
  removed: readonly RemovedBaseColumn[],
  tr: XmlElement | null,
  at: number,
  userDelete: Tracking | null,
  ids: WordIds,
  removeCell: (tc: XmlElement, node: NodeJSON) => string,
): string {
  if (!userDelete || removed.length === 0) return "";
  let out = "";
  for (const each of removed) {
    if (each.at !== at) continue;
    const entry = tr ? each.byRow.get(tr) : undefined;
    const removedTcXml = entry ? removeCell(entry.tc, entry.node) : null;
    const cellDel = `<w:cellDel w:id="${ids.take("annotation")}"${changedBy(userDelete)}/>`;
    if (!removedTcXml) {
      out += `<w:tc><w:tcPr><w:tcW w:w="${Math.max(1, each.width)}" w:type="dxa"/>${cellDel}</w:tcPr><w:p/></w:tc>`;
      continue;
    }
    const tcPrMatch = removedTcXml.match(/<w:tcPr\b[^>]*>[\s\S]*?<\/w:tcPr>|<w:tcPr\b[^>]*\/>/);
    if (tcPrMatch) {
      const props = Properties.ofOrder("w:tcPr", tcPrMatch[0], CELL_ORDER);
      props.set("w:cellDel", cellDel);
      out += removedTcXml.replace(tcPrMatch[0], props.toXml());
    } else {
      out += removedTcXml.replace(/<w:tc\b[^>]*>/, (open) => `${open}<w:tcPr>${cellDel}</w:tcPr>`);
    }
  }
  return out;
}

/** Inserts `<w:gridCol>` entries for User-deleted columns into `columnWidths`. */
export function gridXmlWithDeleted(
  columnWidths: readonly number[],
  removed: readonly RemovedBaseColumn[],
): string {
  const widths: number[] = [];
  for (let col = 0; col <= columnWidths.length; col++) {
    for (const each of removed) if (each.at === col) widths.push(each.width);
    const w = columnWidths[col];
    if (w !== undefined) widths.push(w);
  }
  return `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>`;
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
  )
    tracking += `<w:cellIns w:id="${ctx.ids.take("annotation")}"${changedBy(userInsert)}/>`;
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
  if (cellPending.inserted)
    properties.set(
      "w:cellIns",
      cellChangeXml(ctx.review, ctx.ids, { inserted: cellPending.inserted }),
    );
  else if (trackNewUserCell && userInsert)
    properties.set(
      "w:cellIns",
      `<w:cellIns w:id="${ctx.ids.take("annotation")}"${changedBy(userInsert)}/>`,
    );
  if (cellPending.deleted)
    properties.set(
      "w:cellDel",
      cellChangeXml(ctx.review, ctx.ids, { deleted: cellPending.deleted }),
    );
  return {
    tcPrXml: properties.toXml() || "<w:tcPr/>",
    wrapUserBody: trackNewUserCell && !ctx.isNewRow,
  };
}

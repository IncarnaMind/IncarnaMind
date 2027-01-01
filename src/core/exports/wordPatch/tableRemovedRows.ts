import type { NodeJSON } from "../../../shared/blockJson";
import { child, elements, type XmlElement } from "../../documents/formats/xml";
import { isWordChange, type Pendings, type ReviewReading, type TableCell } from "../../mindText";
import { closeTag, endOf, type Splice, sliceOf, startOf } from "../packagePatch/text";
import type { WordIds } from "../wordml";
import type { Review } from "../wordReview";
import { cellChangeXml, cellOnlyPending } from "../wordTableChanges";
import { nodePendings } from "./mind";
import { Properties } from "./properties";
import {
  type BaseColumnTrack,
  type CellOrigin,
  deletedColumnsAt,
  rebuiltColumnTracking,
  removedBaseColumns,
} from "./tableChanges";
import type { CellTrackTag, ResolvedTableMarks, TableResolvedFlags } from "./tableResolvedMarks";
import { CELL_ORDER } from "./tableSize";

interface XmlRowCell {
  tc: XmlElement;
  col: number;
  span: number;
}

function xmlRowCells(tr: XmlElement): XmlRowCell[] {
  const trPr = child(tr, "w:trPr");
  let col = Math.max(
    Math.trunc(Number(trPr && child(trPr, "w:gridBefore")?.attrs["w:val"])) || 0,
    0,
  );
  const out: XmlRowCell[] = [];
  for (const el of elements(tr)) {
    if (el.name !== "w:tc") continue;
    const tcPr = child(el, "w:tcPr");
    const span = Math.max(
      Math.trunc(Number(tcPr && child(tcPr, "w:gridSpan")?.attrs["w:val"])) || 1,
      1,
    );
    out.push({ tc: el, col, span });
    col += span;
  }
  return out;
}

export interface RemovedRowAlignment {
  resolvedBaseCols: Map<number, CellTrackTag>;
  paddedCols: {
    baseCol: number;
    width: number;
    deleted: NonNullable<ReturnType<typeof cellOnlyPending>["deleted"]>;
  }[];
}

/**
 * Computes column adjustments on User-deleted rows (`removedRows`) so Word Reject All stays
 * uniform without shifting or deleting any words:
 * 1. Strips resolved imported `<w:cellIns>`/`<w:cellDel>` tags at known base columns.
 * 2. Pads an empty `<w:cellDel>` cell at each known User-added column that an AI suggested deleting.
 */
export function removedRowAlignment(
  layoutRows: readonly (readonly { cell: TableCell | null; continued: boolean }[])[],
  rowOrigins: readonly { tr: XmlElement | null }[],
  rows: readonly NodeJSON[],
  nodeOf: ReadonlyMap<TableCell, NodeJSON>,
  originOf: (node: NodeJSON) => CellOrigin | null,
  addedCols: ReadonlySet<number>,
  resolved: ResolvedTableMarks,
  columnWidths: readonly number[],
  reading: ReviewReading | undefined,
): RemovedRowAlignment {
  const baseCellPos = new Map<XmlElement, { col: number; span: number }>();
  const liveRows: {
    slots: readonly { cell: TableCell | null; continued: boolean }[];
    baseEnd: number;
    rowPending: ReturnType<typeof nodePendings>;
  }[] = [];
  layoutRows.forEach((slots, r) => {
    const tr = rowOrigins[r]?.tr;
    if (!tr) return;
    const trPr = child(tr, "w:trPr");
    if (trPr && child(trPr, "w:del") && !resolved.rows.get(tr)?.has("w:del")) return;
    let baseEnd = 0;
    for (const entry of xmlRowCells(tr)) {
      baseCellPos.set(entry.tc, { col: entry.col, span: entry.span });
      baseEnd = Math.max(baseEnd, entry.col + entry.span);
    }
    liveRows.push({ slots, baseEnd, rowPending: nodePendings(rows[r] as NodeJSON, reading) });
  });

  const resolvedBaseCols = new Map<number, CellTrackTag>();
  for (const [col, tag] of resolved.resolvedCols) {
    let baseCol: number | null = null;
    let uniform = true;
    for (const { slots } of liveRows) {
      let c = 0;
      for (const slot of slots) {
        const span = slot.cell?.colspan ?? 1;
        if (c === col && slot.cell && !slot.continued && span === 1) {
          const node = nodeOf.get(slot.cell);
          const origin = node ? originOf(node) : null;
          const pos = origin ? baseCellPos.get(origin.tc) : undefined;
          if (pos?.span !== 1) uniform = false;
          else if (baseCol === null) baseCol = pos.col;
          else if (baseCol !== pos.col) uniform = false;
        }
        c += span;
      }
    }
    if (uniform && baseCol !== null) resolvedBaseCols.set(baseCol, tag);
  }

  const paddedCols: RemovedRowAlignment["paddedCols"] = [];
  for (const targetCol of [...addedCols].sort((a, b) => a - b)) {
    let deleted: NonNullable<ReturnType<typeof cellOnlyPending>["deleted"]> | null = null;
    let boundary: number | null = null;
    let ok = liveRows.length > 0;
    for (const { slots, baseEnd, rowPending } of liveRows) {
      let c = 0;
      let leftEnd = 0;
      let rightStart = Number.POSITIVE_INFINITY;
      let matched = false;
      for (const slot of slots) {
        const span = slot.cell?.colspan ?? 1;
        if (slot.cell && !slot.continued) {
          const node = nodeOf.get(slot.cell);
          const origin = node ? originOf(node) : null;
          if (c === targetCol && span === 1 && !origin && node) {
            const own = cellOnlyPending(nodePendings(node, reading), rowPending);
            if (!own.deleted || own.inserted) {
              ok = false;
              break;
            }
            deleted ??= own.deleted;
            matched = true;
          } else if (origin) {
            const pos = baseCellPos.get(origin.tc);
            if (pos) {
              if (c + span <= targetCol) leftEnd = Math.max(leftEnd, pos.col + pos.span);
              else if (c > targetCol) rightStart = Math.min(rightStart, pos.col);
            }
          }
        }
        c += span;
      }
      const expectedRight = rightStart === Number.POSITIVE_INFINITY ? baseEnd : rightStart;
      if (!ok || !matched || leftEnd !== expectedRight) {
        ok = false;
        break;
      }
      if (boundary === null) boundary = leftEnd;
      else if (boundary !== leftEnd) {
        ok = false;
        break;
      }
    }
    if (ok && deleted && boundary !== null) {
      paddedCols.push({ baseCol: boundary, width: columnWidths[targetCol] ?? 1440, deleted });
    }
  }

  return { resolvedBaseCols, paddedCols };
}

/** Returns `tr`-relative splices aligning a removed base row with `alignment`. */
export function removedRowSplices(
  text: string,
  tr: XmlElement,
  alignment: RemovedRowAlignment,
  review: Review,
  ids: WordIds,
): Splice[] {
  if (alignment.resolvedBaseCols.size === 0 && alignment.paddedCols.length === 0) return [];
  const start = startOf(tr);
  const cells = xmlRowCells(tr);
  const splices: Splice[] = [];

  for (const each of cells) {
    const tag = each.span === 1 ? alignment.resolvedBaseCols.get(each.col) : undefined;
    if (!tag) continue;
    const tcPr = child(each.tc, "w:tcPr");
    if (!tcPr || !child(tcPr, tag)) continue;
    const props = Properties.ofOrder("w:tcPr", sliceOf(text, tcPr), CELL_ORDER);
    props.remove(tag);
    if (props.changed) {
      splices.push({ from: startOf(tcPr) - start, to: endOf(tcPr) - start, text: props.toXml() });
    }
  }

  const rowEndCol = cells.reduce((end, each) => Math.max(end, each.col + each.span), 0);
  const trInnerEnd = endOf(tr) - closeTag(tr).length - start;
  for (const pad of alignment.paddedCols) {
    if (pad.baseCol > rowEndCol) continue;
    if (cells.some((each) => each.col < pad.baseCol && each.col + each.span > pad.baseCol))
      continue;
    const after = cells.find((each) => each.col >= pad.baseCol);
    const at = after ? startOf(after.tc) - start : trInnerEnd;
    const delXml = cellChangeXml(review, ids, { deleted: pad.deleted });
    splices.push({
      from: at,
      to: at,
      text: `<w:tc><w:tcPr><w:tcW w:w="${Math.max(1, pad.width)}" w:type="dxa"/>${delXml}</w:tcPr><w:p/></w:tc>`,
    });
  }

  return splices;
}

/** Bundles column tracking, deleted-column emitters, and aligned removed-row emitters for `rebuiltTable`. */
export function rebuiltTableTracking(input: {
  text: string;
  baseRows: readonly { tr: XmlElement; node: NodeJSON }[];
  used: ReadonlySet<XmlElement>;
  layoutRows: readonly (readonly { cell: TableCell | null; continued: boolean }[])[];
  rowOrigins: readonly { tr: XmlElement | null }[];
  rows: readonly NodeJSON[];
  nodeOf: ReadonlyMap<TableCell, NodeJSON>;
  originOf: (node: NodeJSON) => CellOrigin | null;
  origins: ReadonlyMap<NodeJSON, XmlElement>;
  merged: ReadonlyMap<NodeJSON, readonly XmlElement[]>;
  baseWidths: readonly number[];
  columnWidths: readonly number[];
  columns: number;
  baseReading: ReviewReading | undefined;
  baseTablePending?: Pendings;
  reading: ReviewReading | undefined;
  tableResolved?: TableResolvedFlags;
  review: Review;
  ids: WordIds;
  removeRow: (tr: XmlElement, node: NodeJSON, extra: readonly Splice[]) => string;
  removeCell: (tc: XmlElement, node: NodeJSON) => string;
}): {
  addedCols: Set<number>;
  baseCols: Map<number, BaseColumnTrack>;
  resolved: ResolvedTableMarks;
  removedCols: ReturnType<typeof removedBaseColumns>;
  removedRows: (until: number) => string;
  deletedAt: (tr: XmlElement | null, at: number) => string;
} {
  const userDelete = input.review.user("delete");
  const {
    added: addedCols,
    base: baseCols,
    resolved,
  } = rebuiltColumnTracking(
    input.layoutRows,
    input.rowOrigins,
    input.baseRows,
    input.rows,
    input.nodeOf,
    input.originOf,
    input.merged,
    input.tableResolved,
  );
  const alignment = userDelete
    ? removedRowAlignment(
        input.layoutRows,
        input.rowOrigins,
        input.rows,
        input.nodeOf,
        input.originOf,
        addedCols,
        resolved,
        input.columnWidths,
        input.reading,
      )
    : null;
  let removedTo = 0;
  const removedRows = (until: number) => {
    let removed = "";
    for (; removedTo < until; removedTo++) {
      const { tr, node } = input.baseRows[removedTo] as { tr: XmlElement; node: NodeJSON };
      const basePending = { ...input.baseTablePending, ...nodePendings(node, input.baseReading) };
      if (
        input.used.has(tr) ||
        isWordChange(basePending.inserted) ||
        isWordChange(basePending.deleted)
      )
        continue;
      const extra = alignment
        ? removedRowSplices(input.text, tr, alignment, input.review, input.ids)
        : [];
      removed += input.removeRow(tr, node, extra);
    }
    return removed;
  };
  const removedCols = userDelete
    ? removedBaseColumns(
        input.baseRows,
        input.rows,
        input.rowOrigins,
        input.originOf,
        input.origins,
        input.baseWidths,
        input.columnWidths[0] ?? 1440,
        input.columns,
      )
    : [];
  const deletedAt = (tr: XmlElement | null, at: number) =>
    deletedColumnsAt(removedCols, tr, at, userDelete, input.ids, input.removeCell);
  return { addedCols, baseCols, resolved, removedCols, removedRows, deletedAt };
}

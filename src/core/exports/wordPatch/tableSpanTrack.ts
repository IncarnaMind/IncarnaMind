import type { NodeJSON } from "../../../shared/blockJson";
import { wordAuthor } from "../../documents/formats/wordRowChanges";
import { child, type XmlElement } from "../../documents/formats/xml";
import { isWordChange, type TableCell } from "../../mindText";
import {
  applySplices,
  closeTag,
  endOf,
  openTag,
  type Splice,
  selfClosing,
  sliceOf,
  startOf,
} from "../packagePatch/text";
import type { WordIds } from "../wordml";
import { changedBy, type Tracking } from "../wordReview";
import { cellChangeXml, cellOnlyPending } from "../wordTableChanges";
import { nodePendings } from "./mind";
import { Properties } from "./properties";
import type { BaseColumnTrack, CellOrigin, CellTrackingContext } from "./tableChanges";
import type { ResolvedTableMarks } from "./tableResolvedMarks";
import { CELL_ORDER } from "./tableSize";

export interface SpanChange {
  keptSpan: number;
  keptWidth: number;
  fullSpan: number;
  fullWidth: number;
  tracking: Tracking;
}

function tcTrackOf(
  tc: XmlElement,
  tag: "w:cellDel" | "w:cellIns",
  stripped?: ReadonlySet<"w:cellDel" | "w:cellIns">,
): Tracking | null {
  if (stripped?.has(tag)) return null;
  const tcPr = child(tc, "w:tcPr");
  const mark = tcPr && child(tcPr, tag);
  if (!mark) return null;
  return {
    kind: tag === "w:cellIns" ? "insert" : "delete",
    author: mark.attrs["w:author"] ?? "",
    date: mark.attrs["w:date"] ?? "",
  };
}

/**
 * Finds visual columns whose surviving `span === 1` cells are all emitted with `<w:cellDel>` by
 * the same author. A wider cell (`colspan > 1`) spanning such a column gets a `<w:tcPrChange>` so
 * Word Accept All narrows its `gridSpan` and Reject All restores it (#5192).
 */
export function pendingDeletedColumns(input: {
  layoutRows: readonly (readonly { cell: TableCell | null; continued: boolean }[])[];
  rows: readonly NodeJSON[];
  rowOrigins: readonly { tr: XmlElement | null }[];
  nodeOf: ReadonlyMap<TableCell, NodeJSON>;
  originOf: (node: NodeJSON) => CellOrigin | null;
  baseCols: ReadonlyMap<number, BaseColumnTrack>;
  resolved: ResolvedTableMarks;
  reading: CellTrackingContext["reading"];
  review: CellTrackingContext["review"];
}): Map<number, Tracking> {
  const { layoutRows, rows, rowOrigins, nodeOf, originOf, baseCols, resolved, reading, review } =
    input;
  const byCol = new Map<number, Tracking | null>();
  layoutRows.forEach((slots, r) => {
    const tr = rowOrigins[r]?.tr;
    if (tr) {
      const trPr = child(tr, "w:trPr");
      if (trPr && child(trPr, "w:del") && !resolved.rows.get(tr)?.has("w:del")) return;
    }
    const row = rows[r] as NodeJSON;
    const rowPending = nodePendings(row, reading);
    if (rowPending.deleted) return;
    let col = 0;
    for (const slot of slots) {
      const span = slot.cell?.colspan ?? 1;
      if (slot.cell && !slot.continued && span === 1) {
        const node = nodeOf.get(slot.cell);
        const origin = node ? originOf(node) : null;
        const own = node ? cellOnlyPending(nodePendings(node, reading), rowPending) : {};
        let del: Tracking | null = null;
        if (own.deleted && !own.inserted) {
          del = review.pending("delete", own.deleted);
        } else if (!own.inserted) {
          if (origin) del = tcTrackOf(origin.tc, "w:cellDel", resolved.cells.get(origin.tc));
          else if (baseCols.get(col)?.tag === "w:cellDel")
            del = baseCols.get(col)?.tracking ?? null;
        }
        const prev = byCol.get(col);
        if (prev === undefined) byCol.set(col, del);
        else if (prev !== null && (!del || wordAuthor(prev.author) !== wordAuthor(del.author)))
          byCol.set(col, null);
      }
      col += span;
    }
  });
  const result = new Map<number, Tracking>();
  for (const [col, track] of byCol) if (track !== null) result.set(col, track);
  return result;
}

/** Computes `<w:tcPrChange>` narrowing for a spanning cell covering pending deleted columns. */
export function spanChangeFor(
  col: number,
  colspan: number,
  columnWidths: readonly number[],
  deletedCols: ReadonlyMap<number, Tracking>,
): SpanChange | null {
  if (colspan <= 1 || deletedCols.size === 0) return null;
  const deleted: { c: number; tracking: Tracking }[] = [];
  for (let c = col; c < col + colspan; c++) {
    const tracking = deletedCols.get(c);
    if (tracking) deleted.push({ c, tracking });
  }
  if (deleted.length === 0 || deleted.length >= colspan) return null;
  const first = deleted[0] as { c: number; tracking: Tracking };
  if (
    deleted.some((each) => wordAuthor(each.tracking.author) !== wordAuthor(first.tracking.author))
  )
    return null;
  const delSet = new Set(deleted.map((each) => each.c));
  let keptWidth = 0;
  let fullWidth = 0;
  for (let c = col; c < col + colspan; c++) {
    const w = columnWidths[c] ?? 1440;
    fullWidth += w;
    if (!delSet.has(c)) keptWidth += w;
  }
  return {
    keptSpan: colspan - deleted.length,
    keptWidth: Math.max(1, keptWidth),
    fullSpan: colspan,
    fullWidth: Math.max(1, fullWidth),
    tracking: first.tracking,
  };
}

/** Applies `<w:tcPrChange>` to `properties` so Accept All uses `keptSpan` and Reject All restores `fullSpan`. */
export function applySpanChange(properties: Properties, change: SpanChange, ids: WordIds): void {
  properties.remove("w:tcPrChange");
  const before = Properties.ofOrder("w:tcPr", properties.toXml(), CELL_ORDER);
  before.set("w:tcW", `<w:tcW w:w="${change.fullWidth}" w:type="dxa"/>`);
  before.set("w:gridSpan", `<w:gridSpan w:val="${change.fullSpan}"/>`);
  properties.set("w:tcW", `<w:tcW w:w="${change.keptWidth}" w:type="dxa"/>`);
  if (change.keptSpan > 1) properties.set("w:gridSpan", `<w:gridSpan w:val="${change.keptSpan}"/>`);
  else properties.remove("w:gridSpan");
  properties.set(
    "w:tcPrChange",
    `<w:tcPrChange w:id="${ids.take("annotation")}"${changedBy(change.tracking)}>${before.toXml()}</w:tcPrChange>`,
  );
}

/** Whether `resolvedCols` overlaps any column in `[col, col + colspan)`. */
export function overlapsResolvedCol(
  resolvedCols: ReadonlyMap<number, unknown> | undefined,
  col: number,
  colspan: number,
): boolean {
  if (!resolvedCols || resolvedCols.size === 0) return false;
  for (let c = col; c < col + colspan; c++) if (resolvedCols.has(c)) return true;
  return false;
}

/**
 * Builds a `<w:vMerge/>`-continued or padding `<w:tc>` slot for `rebuiltTable`, preserving the
 * originating continuation `<w:tc>`'s `<w:tcPr>` (tracked changes, borders, shading) and patched
 * paragraphs when one exists (#5192).
 */
export function buildContinuedSlotXml(input: {
  text: string;
  originContTc: XmlElement | null;
  contSplices: readonly Splice[];
  slot: { cell: TableCell | null; continued: boolean };
  nodeOf: ReadonlyMap<TableCell, NodeJSON>;
  width: number;
  colspan: number;
  ctx: CellTrackingContext;
  hasOrigin: boolean;
  spanChange: SpanChange | null;
}): string {
  const {
    text,
    originContTc,
    contSplices,
    slot,
    nodeOf,
    width,
    colspan,
    ctx,
    hasOrigin,
    spanChange,
  } = input;
  const contNode = slot.cell ? nodeOf.get(slot.cell) : undefined;
  const contPending = contNode
    ? cellOnlyPending(nodePendings(contNode, ctx.reading), ctx.rowPending)
    : undefined;
  const baseContPending = contNode && ctx.baseContPending ? ctx.baseContPending : undefined;
  const tcPr = originContTc ? child(originContTc, "w:tcPr") : undefined;
  const properties = Properties.ofOrder("w:tcPr", tcPr ? sliceOf(text, tcPr) : "", CELL_ORDER);
  properties.set("w:tcW", `<w:tcW w:w="${Math.max(1, width)}" w:type="dxa"/>`);
  properties.remove("w:hMerge", "w:vMerge", "w:gridSpan");
  if (originContTc) {
    const stripped = ctx.resolvedCells?.get(originContTc);
    if (stripped && stripped.size > 0) properties.remove(...stripped);
    if (!spanChange && overlapsResolvedCol(ctx.resolvedCols, ctx.col, colspan)) {
      properties.remove("w:tcPrChange");
    }
  }
  if (colspan > 1) properties.set("w:gridSpan", `<w:gridSpan w:val="${colspan}"/>`);
  if (slot.continued) properties.set("w:vMerge", "<w:vMerge/>");

  const colResolved = ctx.resolvedCols?.get(ctx.col);
  const newIns =
    contPending?.inserted &&
    (!originContTc || contPending.inserted.id !== baseContPending?.inserted?.id) &&
    !(colResolved === "w:cellIns" && isWordChange(contPending.inserted))
      ? contPending.inserted
      : undefined;
  const newDel =
    contPending?.deleted &&
    (!originContTc || contPending.deleted.id !== baseContPending?.deleted?.id) &&
    !(colResolved === "w:cellDel" && isWordChange(contPending.deleted))
      ? contPending.deleted
      : undefined;

  const userInsert = ctx.review.user("insert");
  if (newIns) {
    properties.remove("w:cellIns", "w:cellDel", "w:cellMerge");
    properties.set("w:cellIns", cellChangeXml(ctx.review, ctx.ids, { inserted: newIns }));
  } else if (newDel) {
    properties.remove("w:cellIns", "w:cellDel", "w:cellMerge");
    properties.set("w:cellDel", cellChangeXml(ctx.review, ctx.ids, { deleted: newDel }));
  } else if (!hasOrigin && !contPending?.inserted && !contPending?.deleted) {
    if (ctx.baseCol) {
      properties.set(
        ctx.baseCol.tag,
        `<${ctx.baseCol.tag} w:id="${ctx.ids.take("annotation")}"${changedBy(ctx.baseCol.tracking)}/>`,
      );
    } else if (slot.continued && userInsert && (!ctx.isNewRow || ctx.userAddedCol)) {
      properties.set(
        "w:cellIns",
        `<w:cellIns w:id="${ctx.ids.take("annotation")}"${changedBy(userInsert)}/>`,
      );
    }
  }
  if (spanChange) applySpanChange(properties, spanChange, ctx.ids);

  let content = "<w:p/>";
  if (originContTc) {
    const start = startOf(originContTc);
    const patched =
      contSplices.length > 0
        ? applySplices(
            sliceOf(text, originContTc),
            contSplices.map((s) => ({ ...s, from: s.from - start, to: s.to - start })),
          )
        : sliceOf(text, originContTc);
    const own = child(originContTc, "w:tcPr");
    const from = (own ? endOf(own) : (originContTc.openEnd ?? start)) - start;
    const inner = selfClosing(originContTc)
      ? ""
      : patched.slice(from, patched.length - closeTag(originContTc).length);
    content =
      inner.trimEnd().endsWith("</w:p>") || inner.trimEnd().endsWith("<w:p/>")
        ? inner
        : `${inner}<w:p/>`;
  }
  const open = originContTc ? openTag(text, originContTc) : "<w:tc>";
  return `${open}${properties.toXml() || "<w:tcPr/>"}${content}</w:tc>`;
}

/** Maps each vertically merged continuation slot in `layoutRows` back to its originating `<w:tc>`. */
export function mapContinuedSlots(
  layoutRows: readonly (readonly { cell: TableCell | null; continued: boolean }[])[],
  rowOrigins: readonly { tr: XmlElement | null }[],
  nodeOf: ReadonlyMap<TableCell, NodeJSON>,
  originOf: (node: NodeJSON) => CellOrigin | null,
  merged: ReadonlyMap<NodeJSON, readonly XmlElement[]>,
  parents: ReadonlyMap<XmlElement, XmlElement>,
): { contBySlot: Map<object, XmlElement>; emittedContsOf: Map<NodeJSON, Set<XmlElement>> } {
  const contBySlot = new Map<object, XmlElement>();
  const emittedContsOf = new Map<NodeJSON, Set<XmlElement>>();
  layoutRows.forEach((slots, r) => {
    const tr = rowOrigins[r]?.tr;
    if (!tr) return;
    for (const slot of slots) {
      if (!slot.continued || !slot.cell) continue;
      const contNode = nodeOf.get(slot.cell);
      const origin = contNode ? originOf(contNode) : null;
      if (!origin) continue;
      const contTc = (merged.get(origin.node) ?? []).find((each) => parents.get(each) === tr);
      if (!contTc) continue;
      contBySlot.set(slot, contTc);
      const set = emittedContsOf.get(origin.node) ?? new Set<XmlElement>();
      set.add(contTc);
      emittedContsOf.set(origin.node, set);
    }
  });
  return { contBySlot, emittedContsOf };
}

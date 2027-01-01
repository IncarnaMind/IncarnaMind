import type { NodeJSON } from "../../../shared/blockJson";
import { child, type XmlElement } from "../../documents/formats/xml";
import type { Pendings } from "../../mindText";
import { closeTag, openTag, type Splice, sliceOf } from "../packagePatch/text";
import { trackBlocks } from "../wordReview";
import { type Counterpart, counterpartsOf, nodePendings } from "./mind";
import * as tableChanges from "./tableChanges";
import { longestIncreasing } from "./tableOrigins";
import { isHeaderRow, type TablePatchHost, Wrapping } from "./tablePatch";
import { rebuiltCell } from "./tableRebuildCell";
import type { TableResolvedFlags } from "./tableResolvedMarks";
import { rebuiltRowProperties, rebuiltTableProperties } from "./tableSize";

const MOVED_ROW_MARKS: ReadonlySet<"w:ins" | "w:del"> = new Set(["w:ins", "w:del"]);

/** Rebuilds a Word table whose rows, columns, or cell-level tracked changes changed. */
export function rebuiltTable(
  host: TablePatchHost,
  counterpart: Counterpart,
  based: { counterpart: Counterpart; element: XmlElement },
  tableResolved: TableResolvedFlags,
): string {
  const { element } = based;
  const { text } = host;
  const tblPr = child(element, "w:tblPr");
  const rows = counterpart.node.content ?? [];
  const { layout, nodeOf, columnWidths, baseWidths, gridXml, explicitWidths } =
    tableChanges.rebuiltTableGrid(text, element, rows);
  const baseTablePending = based.counterpart.pending;
  const curTablePending = counterpart.pending;
  const baseCells = tableChanges.baseCellOrigins(
    based.counterpart.node.content ?? [],
    host.origins,
    host.baseKey,
  );
  const baseRowPendingByTr = new Map<XmlElement, Pendings>();
  for (const baseRow of based.counterpart.node.content ?? []) {
    const tr = host.origins.get(baseRow);
    if (tr) {
      baseRowPendingByTr.set(tr, {
        ...baseTablePending,
        ...nodePendings(baseRow, host.baseReading),
      });
    }
  }
  const originOf = (cell: NodeJSON) => {
    for (const inner of host.currentOf(cell.content ?? [])) {
      const found = inner.key ? baseCells.get(inner.key) : undefined;
      if (found) return found;
    }
    return null;
  };
  const used = new Set<XmlElement>();
  const chainOf = (from: XmlElement, upTo: XmlElement) => {
    const chain: XmlElement[] = [];
    for (let at = host.parents.get(from); at && at !== upTo; at = host.parents.get(at))
      chain.unshift(at);
    return chain;
  };
  const rowWrappers = new Wrapping(text);
  let rowChain: XmlElement[] = [];
  const baseRows = (based.counterpart.node.content ?? []).flatMap((baseRow) => {
    const tr = host.origins.get(baseRow);
    return tr ? [{ tr, node: baseRow }] : [];
  });
  const baseRowIndex = new Map(baseRows.map((each, index) => [each.tr, index]));
  const userInsert = host.review.user("insert");
  const seenTr = new Set<XmlElement>();
  const matchedRows = rows.map((row) => {
    const found = (row.content ?? []).map(originOf).find((each) => each !== null)?.tr ?? null;
    if (!found || seenTr.has(found)) return { found, baseAt: -1 };
    seenTr.add(found);
    return { found, baseAt: baseRowIndex.get(found) ?? -1 };
  });
  const keptBaseRows = userInsert
    ? longestIncreasing(matchedRows.map((each) => each.baseAt))
    : null;
  const rowOrigins = matchedRows.map(({ found, baseAt }) => {
    const tr = found && baseAt >= 0 && (!keptBaseRows || keptBaseRows.has(baseAt)) ? found : null;
    const moved = !tr && found && baseAt >= 0 ? found : null;
    if (tr) used.add(tr);
    return { found, tr, moved };
  });
  const movedTrs = new Set(rowOrigins.flatMap((each) => (each.moved ? [each.moved] : [])));
  const cellSources = (node: NodeJSON) =>
    counterpartsOf(node.content ?? [], host.baseKey).flatMap((inner) => host.sourcesIn(inner));
  const { addedCols, baseCols, resolved, removedCols, removedRows, deletedAt } =
    tableChanges.rebuiltTableTracking({
      text,
      baseRows,
      used,
      layoutRows: layout.rows,
      rowOrigins,
      rows,
      nodeOf,
      originOf,
      origins: host.origins,
      merged: host.merged,
      baseWidths,
      columnWidths,
      columns: layout.columns,
      baseReading: host.baseReading,
      baseTablePending,
      reading: host.reading,
      tableResolved,
      review: host.review,
      ids: host.ids,
      removeRow: (tr, node, extra) =>
        host.removedCopy(tr, (node.content ?? []).flatMap(cellSources), extra, movedTrs.has(tr)),
      removeCell: (tc, node) => host.removedCopy(tc, cellSources(node)),
    });
  const deletedCols = tableChanges.pendingDeletedColumns({
    layoutRows: layout.rows,
    rows,
    rowOrigins,
    nodeOf,
    originOf,
    baseCols,
    resolved,
    reading: host.reading,
    review: host.review,
  });
  const { contBySlot, emittedContsOf } = tableChanges.mapContinuedSlots(
    layout.rows,
    rowOrigins,
    nodeOf,
    originOf,
    host.merged,
    host.parents,
  );
  const continuedSplices = new Map<XmlElement, Splice[]>();

  let xml =
    openTag(text, element) +
    rebuiltTableProperties(text, tblPr, columnWidths, explicitWidths) +
    (removedCols.length > 0
      ? tableChanges.gridXmlWithDeleted(columnWidths, removedCols)
      : gridXml) +
    host.keptBetween(element);
  layout.rows.forEach((slots, r) => {
    const row = rows[r] as NodeJSON;
    const { tr, moved } = rowOrigins[r] as {
      found: XmlElement | null;
      tr: XmlElement | null;
      moved: XmlElement | null;
    };
    const templateTr = tr ?? moved;
    const rowPending = tr
      ? { ...curTablePending, ...nodePendings(row, host.reading) }
      : nodePendings(row, host.reading);
    if (tr) xml += removedRows(baseRows.findIndex((each) => each.tr === tr));
    if (tr) rowChain = chainOf(tr, element);
    xml += rowWrappers.to(rowChain);
    let rowXml = templateTr ? openTag(text, templateTr) : "<w:tr>";
    const tblPrEx = templateTr ? child(templateTr, "w:tblPrEx") : undefined;
    if (tblPrEx) rowXml += sliceOf(text, tblPrEx);
    const baseRow = templateTr ? baseRows.find((each) => each.tr === templateTr)?.node : undefined;
    const basePending = tr && baseRow ? (baseRowPendingByTr.get(tr) ?? {}) : {};
    const stripRowMarks = tr ? resolved.rows.get(tr) : moved ? MOVED_ROW_MARKS : undefined;
    rowXml += rebuiltRowProperties(text, templateTr, row, baseRow, isHeaderRow(row), stripRowMarks);
    const cellWrappers = new Wrapping(text);
    let cellChain: XmlElement[] = [];
    let column = 0;
    for (const slot of slots) {
      const col = column;
      rowXml += deletedAt(tr, col);
      const colspan = slot.cell?.colspan ?? 1;
      const width = columnWidths
        .slice(column, column + colspan)
        .reduce((sum, each) => sum + each, 0);
      column += colspan;
      const spanChange = tableChanges.spanChangeFor(col, colspan, columnWidths, deletedCols);
      const cellCtx: tableChanges.CellTrackingContext = {
        review: host.review,
        ids: host.ids,
        reading: host.reading,
        rowPending,
        col,
        columnWidths,
        isNewRow: tr === null,
        userAddedCol: userInsert !== null && addedCols.has(col),
        baseCol: baseCols.get(col),
        resolvedCells: resolved.cells,
        resolvedCols: resolved.resolvedCols,
        spanChange,
      };
      if (!slot.cell || slot.continued) {
        const contNode = slot.cell ? nodeOf.get(slot.cell) : undefined;
        const contOrigin = contNode ? originOf(contNode) : null;
        const originContTc = contBySlot.get(slot) ?? null;
        const baseContPending = contOrigin
          ? nodePendings(contOrigin.node, host.baseReading)
          : undefined;
        rowXml +=
          cellWrappers.to(cellChain) +
          tableChanges.buildContinuedSlotXml({
            text,
            originContTc,
            contSplices: originContTc ? (continuedSplices.get(originContTc) ?? []) : [],
            slot,
            nodeOf,
            width,
            colspan,
            ctx: { ...cellCtx, baseContPending },
            hasOrigin: contOrigin !== null,
            spanChange,
          });
        continue;
      }
      const node = nodeOf.get(slot.cell) as NodeJSON;
      const origin = originOf(node);
      const fresh = templateTr && origin && !used.has(origin.tc) ? origin : null;
      if (fresh) used.add(fresh.tc);
      if (fresh) cellChain = chainOf(fresh.tc, fresh.tr);
      const baseCellPending = fresh ? nodePendings(fresh.node, host.baseReading) : undefined;
      const rowStripped = tr ? resolved.rows.get(tr) : undefined;
      const cellStripped = fresh ? resolved.cells.get(fresh.tc) : undefined;
      const stripped =
        rowStripped || cellStripped
          ? {
              del: Boolean(rowStripped?.has("w:del") || cellStripped?.has("w:cellDel")),
              ins: Boolean(rowStripped?.has("w:ins") || cellStripped?.has("w:cellIns")),
            }
          : undefined;
      rowXml +=
        cellWrappers.to(cellChain) +
        rebuiltCell(
          host,
          node,
          fresh,
          slot.cell,
          width,
          { ...cellCtx, baseCellPending },
          fresh ? (baseRowPendingByTr.get(fresh.tr) ?? {}) : {},
          rowPending,
          fresh ? emittedContsOf.get(fresh.node) : undefined,
          continuedSplices,
          stripped,
        );
    }
    rowXml += deletedAt(tr, column);
    const whole = `${rowXml}${cellWrappers.to([])}</w:tr>`;
    const waitingRow: Pendings = {
      ...(rowPending.inserted?.id !== basePending.inserted?.id && {
        inserted: rowPending.inserted,
      }),
      ...(rowPending.deleted?.id !== basePending.deleted?.id && { deleted: rowPending.deleted }),
    };
    const changed = host.review.waiting(whole, waitingRow);
    xml +=
      !tr && userInsert && !rowPending.inserted
        ? trackBlocks(changed, userInsert, host.ids)
        : changed;
  });
  xml += removedRows(baseRows.length);
  return `${xml}${rowWrappers.to([])}${closeTag(element)}`;
}

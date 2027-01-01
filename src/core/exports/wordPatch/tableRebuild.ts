import type { NodeJSON } from "../../../shared/blockJson";
import { child, type XmlElement } from "../../documents/formats/xml";
import type { Pendings } from "../../mindText";
import { closeTag, openTag, type Splice, sliceOf } from "../packagePatch/text";
import { trackBlocks } from "../wordReview";
import { type Counterpart, counterpartsOf, nodePendings } from "./mind";
import * as tableChanges from "./tableChanges";
import { isHeaderRow, type TablePatchHost, Wrapping } from "./tablePatch";
import { rebuiltCell } from "./tableRebuildCell";
import type { TableResolvedFlags } from "./tableResolvedMarks";
import { rebuiltRowProperties, rebuiltTableProperties } from "./tableSize";

/** Rebuilds a Word table whose rows, columns, or cell-level tracked changes changed. */
export function rebuiltTable(
  host: TablePatchHost,
  counterpart: Counterpart,
  based: { counterpart: Counterpart; element: XmlElement },
  tableResolved: TableResolvedFlags,
): string {
  const { element } = based;
  const { text, legacyTableChanges: legacy } = host;
  const tblPr = child(element, "w:tblPr");
  const rows = counterpart.node.content ?? [];
  const { layout, nodeOf, columnWidths, baseWidths, gridXml, explicitWidths } =
    tableChanges.rebuiltTableGrid(text, element, rows);
  const baseTablePending = legacy ? {} : based.counterpart.pending;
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
      baseRowPendingByTr.set(
        tr,
        legacy ? {} : { ...baseTablePending, ...nodePendings(baseRow, host.baseReading) },
      );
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
  const rowOrigins = rows.map((row) => {
    const found = (row.content ?? []).map(originOf).find((each) => each !== null)?.tr ?? null;
    const tr = found && !used.has(found) ? found : null;
    if (tr) used.add(tr);
    return { found, tr };
  });
  const baseRows = (based.counterpart.node.content ?? []).flatMap((baseRow) => {
    const tr = host.origins.get(baseRow);
    return tr ? [{ tr, node: baseRow }] : [];
  });
  const userInsert = host.review.user("insert");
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
      reading: host.reading,
      tableResolved,
      legacyTableChanges: legacy,
      review: host.review,
      ids: host.ids,
      removeRow: (tr, node, extra) =>
        host.removedCopy(tr, (node.content ?? []).flatMap(cellSources), extra),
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
    const { found, tr } = rowOrigins[r] as { found: XmlElement | null; tr: XmlElement | null };
    const rowPending = tr
      ? { ...curTablePending, ...nodePendings(row, host.reading) }
      : nodePendings(row, host.reading);
    if (tr) xml += removedRows(baseRows.findIndex((each) => each.tr === tr));
    if (found) rowChain = chainOf(found, element);
    xml += rowWrappers.to(rowChain);
    let rowXml = tr ? openTag(text, tr) : "<w:tr>";
    const tblPrEx = tr ? child(tr, "w:tblPrEx") : undefined;
    if (tblPrEx) rowXml += sliceOf(text, tblPrEx);
    const baseRow = tr ? baseRows.find((each) => each.tr === tr)?.node : undefined;
    const basePending = tr && baseRow ? (baseRowPendingByTr.get(tr) ?? {}) : {};
    rowXml += rebuiltRowProperties(
      text,
      tr,
      row,
      baseRow,
      isHeaderRow(row),
      tr ? resolved.rows.get(tr) : undefined,
    );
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
        const baseContPending =
          !legacy && contOrigin ? nodePendings(contOrigin.node, host.baseReading) : undefined;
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
      const fresh = origin && !used.has(origin.tc) ? origin : null;
      if (fresh) used.add(fresh.tc);
      if (origin) cellChain = chainOf(origin.tc, origin.tr);
      const baseCellPending =
        !legacy && fresh ? nodePendings(fresh.node, host.baseReading) : undefined;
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

import * as Y from "yjs";
import type { TableAlign } from "../shared/markdownTables";
import type { TableColumnState } from "../shared/omittedColumns";
import type { Block, Pending, Pendings, TableCell } from "./mindText";

export interface TableCellReaders {
  changeOf: (element: Y.XmlElement) => Pendings | null;
  pendingOf: (value: unknown) => Pending | undefined;
  readChildren: (cell: Y.XmlElement, omitGenerated: boolean) => Block[];
  spreadRowCheck: (cells: readonly TableCell[]) => void;
}

const span = (cell: Y.XmlElement, name: string) =>
  Math.max(Math.trunc(Number(cell.getAttribute(name))) || 1, 1);

const hasBlockText = (block: Block): boolean =>
  block.kind !== "paragraph" || block.content.length > 0;

/** Reads a table's rows into `TableCell[][]`, applying column suggestion state (#5192). */
export function readTableRows(
  table: Y.XmlElement,
  state: TableColumnState,
  readers: TableCellReaders,
): TableCell[][] {
  const rows: TableCell[][] = [];
  for (const row of table.toArray()) {
    if (!(row instanceof Y.XmlElement)) continue;
    const rowKept = state.keptUserCells.has(row);
    const rowChange = rowKept ? {} : readers.changeOf(row);
    if (!rowChange) continue;
    const cells: TableCell[] = [];
    for (const cell of row.toArray()) {
      if (!(cell instanceof Y.XmlElement) || state.dropped.has(cell)) continue;
      const emptied = state.emptiedCells.has(cell);
      const kept = state.keptUserCells.has(cell);
      const inh = state.inherited.get(cell);
      const inhPending = inh ? readers.pendingOf(inh) : undefined;
      const cellChange =
        kept || emptied
          ? {}
          : inh && inhPending
            ? inh.kind === "insert"
              ? { inserted: inhPending }
              : { deleted: inhPending }
            : readers.changeOf(cell);
      if (!cellChange) continue;
      const change = { ...rowChange, ...cellChange };
      const cellOnly: Pendings = {
        ...(cellChange.inserted &&
          cellChange.inserted.id !== rowChange.inserted?.id && { inserted: cellChange.inserted }),
        ...(cellChange.deleted &&
          cellChange.deleted.id !== rowChange.deleted?.id && { deleted: cellChange.deleted }),
      };
      const align = cell.getAttribute("align");
      const textAlign: TableAlign =
        align === "left" || align === "center" || align === "right" ? align : null;
      let content: Block[] = emptied
        ? [{ kind: "paragraph", content: [] }]
        : readers.readChildren(cell, kept || rowKept);
      if (kept || rowKept) {
        const nonEmpty = content.filter(hasBlockText);
        if (nonEmpty.length > 0) content = nonEmpty;
      }
      cells.push({
        header: cell.nodeName === "tableHeader",
        colspan: span(cell, "colspan") - (state.narrowed.get(cell) ?? 0),
        rowspan: span(cell, "rowspan"),
        align: textAlign,
        content: content.map((each) => ({ ...change, ...each })),
        ...rowChange,
        ...((cellOnly.inserted || cellOnly.deleted) && { cellChange: cellOnly }),
      });
    }
    readers.spreadRowCheck(cells);
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

import * as Y from "yjs";
import type { TableAlign } from "../shared/markdownTables";
import type { TableColumnState } from "../shared/omittedColumns";
import type { Block, Pending, Pendings, TableCell } from "./mindText";

export interface TableCellReaders {
  changeOf: (element: Y.XmlElement) => Pendings | null;
  pendingOf: (value: unknown) => Pending | undefined;
  readChildren: (cell: Y.XmlElement) => Block[];
  spreadRowCheck: (cells: readonly TableCell[]) => void;
}

const span = (cell: Y.XmlElement, name: string) =>
  Math.max(Math.trunc(Number(cell.getAttribute(name))) || 1, 1);

/** Reads a table's rows into `TableCell[][]`, applying column & row suggestion state (#5192). */
export function readTableRows(
  table: Y.XmlElement,
  state: TableColumnState,
  readers: TableCellReaders,
): TableCell[][] {
  const rows: TableCell[][] = [];
  for (const row of table.toArray()) {
    if (!(row instanceof Y.XmlElement)) continue;
    const rowChange = readers.changeOf(row);
    if (!rowChange) continue;
    const placed: { col: number; cell: TableCell }[] = [];
    for (const ph of state.rowPlaceholders.get(row) ?? []) {
      placed.push({
        col: ph.column,
        cell: {
          header: ph.header,
          colspan: ph.colspan,
          rowspan: ph.rowspan,
          align: null,
          content: [{ kind: "paragraph", content: [] }],
          ...rowChange,
        },
      });
    }
    for (const cell of row.toArray()) {
      if (!(cell instanceof Y.XmlElement) || state.dropped.has(cell)) continue;
      const kept = state.keptMerged.has(cell);
      const inh = state.inherited.get(cell);
      const inhPending = inh ? readers.pendingOf(inh) : undefined;
      const cellChange = kept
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
      const sc = state.spanChanges.get(cell);
      const scPending = sc ? readers.pendingOf(sc.ref) : undefined;
      const align = cell.getAttribute("align");
      const textAlign: TableAlign =
        align === "left" || align === "center" || align === "right" ? align : null;
      placed.push({
        col: state.cellColumn.get(cell) ?? placed.length,
        cell: {
          header: cell.nodeName === "tableHeader",
          colspan: span(cell, "colspan") - (state.narrowed.get(cell) ?? 0),
          rowspan: state.adjustedRowspan.get(cell) ?? span(cell, "rowspan"),
          align: textAlign,
          content: readers.readChildren(cell).map((each) => ({ ...change, ...each })),
          ...rowChange,
          ...((cellOnly.inserted || cellOnly.deleted) && { cellChange: cellOnly }),
          ...(sc &&
            scPending && {
              spanChange: { pending: scPending, cut: sc.cut, direction: sc.direction },
            }),
        },
      });
    }
    placed.sort((a, b) => a.col - b.col);
    const cells = placed.map((entry) => entry.cell);
    readers.spreadRowCheck(cells);
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

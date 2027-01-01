import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE, WORD_CHANGE_ID } from "../core/api";
import type { TableAlign } from "../shared/markdownTables";
import type { TableColumnState } from "../shared/omittedColumns";
import { readProposalAttribute } from "../shared/proposals";
import { isWordTableOwnRow } from "../shared/tableRows";
import type { Block, Pending, Pendings, TableCell } from "./mindText";

/** Whether a Word-tracked `<table>` encloses at least one row that may outlive it (`!isWordTableOwnRow`). */
export function hasDistinctRowProposal(table: Y.XmlElement): boolean {
  if (table.nodeName !== "table") return false;
  const own = readProposalAttribute(table.getAttribute(PROPOSAL_ATTRIBUTE));
  if (!own?.id.startsWith(WORD_CHANGE_ID)) return false;
  return table.toArray().some((row) => {
    if (!(row instanceof Y.XmlElement)) return false;
    return !isWordTableOwnRow(readProposalAttribute(row.getAttribute(PROPOSAL_ATTRIBUTE)), own.id);
  });
}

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

/** Whether a table row or cell stays in the read table under `state` and optional `tableChange`. */
export function tablePartKept(
  part: Y.XmlElement,
  state: TableColumnState,
  changeOf: (element: Y.XmlElement) => Pendings | null,
  tableChange?: Pendings | null,
): boolean {
  if (state.dropped.has(part)) return false;
  if (state.keptUserCells.has(part)) return true;
  if (tableChange !== undefined && part.nodeName === "tableRow") {
    const tableId =
      part.parent instanceof Y.XmlElement
        ? (readProposalAttribute(part.parent.getAttribute(PROPOSAL_ATTRIBUTE))?.id ?? "")
        : "";
    if (isWordTableOwnRow(readProposalAttribute(part.getAttribute(PROPOSAL_ATTRIBUTE)), tableId)) {
      return tableChange !== null && changeOf(part) !== null;
    }
  }
  return changeOf(part) !== null;
}

/** Reads a table's rows into `TableCell[][]`, applying column suggestion state and rowspan refits (#5192). */
export function readTableRows(
  table: Y.XmlElement,
  state: TableColumnState,
  readers: TableCellReaders,
  tableChange?: Pendings | null,
): TableCell[][] {
  const rawRows = table.toArray().filter((el): el is Y.XmlElement => el instanceof Y.XmlElement);
  const tableId =
    tableChange !== undefined
      ? (readProposalAttribute(table.getAttribute(PROPOSAL_ATTRIBUTE))?.id ?? "")
      : "";
  const rowChanges = rawRows.map((row) => {
    const own = readers.changeOf(row);
    if (
      tableChange !== undefined &&
      isWordTableOwnRow(readProposalAttribute(row.getAttribute(PROPOSAL_ATTRIBUTE)), tableId)
    ) {
      return tableChange && own ? { ...tableChange, ...own } : null;
    }
    return own;
  });
  const keptRow = rowChanges.map((change) => change !== null);
  const hasSkipped = keptRow.some((kept) => !kept);

  // Track visual column placement when any row is skipped so `rowspan` stays aligned across kept rows.
  const taken = hasSkipped ? rawRows.map(() => new Set<number>()) : [];
  const injected = new Map<number, { col: number; cell: TableCell }[]>();
  const rows: TableCell[][] = [];

  for (let r = 0; r < rawRows.length; r++) {
    const row = rawRows[r] as Y.XmlElement;
    const rowChange = rowChanges[r] ?? null;
    const placed: { col: number; cell: TableCell }[] = [];
    let col = 0;
    for (const cell of row.toArray()) {
      if (!(cell instanceof Y.XmlElement)) continue;
      if (hasSkipped) while (taken[r]?.has(col)) col++;
      const rawAcross = span(cell, "colspan");
      const rawDown = Math.min(span(cell, "rowspan"), rawRows.length - r);
      const startCol = col;
      if (hasSkipped) {
        for (let rr = r; rr < r + rawDown; rr++) {
          for (let cc = startCol; cc < startCol + rawAcross; cc++) taken[rr]?.add(cc);
        }
      }
      col += rawAcross;
      if (state.dropped.has(cell)) continue;
      const kept = state.keptUserCells.has(cell);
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
      const align = cell.getAttribute("align");
      const textAlign: TableAlign =
        align === "left" || align === "center" || align === "right" ? align : null;
      const colspan = Math.max(1, rawAcross - (state.narrowed.get(cell) ?? 0));

      if (!rowChange) {
        // A skipped row that started a vertical merge leaves an empty placeholder in the first kept row it covered.
        let firstKept = -1;
        let staying = 0;
        for (let rr = r + 1; rr < r + rawDown; rr++) {
          if (keptRow[rr]) {
            if (firstKept === -1) firstKept = rr;
            staying++;
          }
        }
        if (firstKept !== -1) {
          const list = injected.get(firstKept) ?? [];
          list.push({
            col: startCol,
            cell: {
              header: cell.nodeName === "tableHeader",
              colspan,
              rowspan: staying,
              align: textAlign,
              content: [{ kind: "paragraph", content: [] }],
            },
          });
          injected.set(firstKept, list);
        }
        continue;
      }

      let rowspan = rawDown;
      if (hasSkipped && rawDown > 1) {
        rowspan = 0;
        for (let rr = r; rr < r + rawDown; rr++) if (keptRow[rr]) rowspan++;
        rowspan = Math.max(1, rowspan);
      }
      const change = { ...rowChange, ...cellChange };
      const cellOnly: Pendings = {
        ...(cellChange.inserted &&
          cellChange.inserted.id !== rowChange.inserted?.id && { inserted: cellChange.inserted }),
        ...(cellChange.deleted &&
          cellChange.deleted.id !== rowChange.deleted?.id && { deleted: cellChange.deleted }),
      };
      let content = readers.readChildren(cell, kept);
      if (kept) {
        const nonEmpty = content.filter(hasBlockText);
        if (nonEmpty.length > 0) content = nonEmpty;
      }
      placed.push({
        col: startCol,
        cell: {
          header: cell.nodeName === "tableHeader",
          colspan,
          rowspan,
          align: textAlign,
          content: content.map((each) => ({ ...change, ...each })),
          ...rowChange,
          ...((cellOnly.inserted || cellOnly.deleted) && { cellChange: cellOnly }),
        },
      });
    }
    if (!rowChange) continue;
    const extra = injected.get(r);
    const cells = extra
      ? [...placed, ...extra].sort((a, b) => a.col - b.col).map((entry) => entry.cell)
      : placed.map((entry) => entry.cell);
    readers.spreadRowCheck(cells);
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

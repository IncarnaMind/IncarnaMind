import { COMPARISON_TABLE_NODE } from "../../../core/api";
import { comparisonCellOf, comparisonQuestionsOf } from "../../../shared/comparisons";
import {
  type ComparisonCellHandle,
  comparisonCellHandles,
  comparisonCellRef,
} from "../comparisonCellHandle";
import { useComparisonCells } from "../comparisonCellState";
import {
  comparisonCellLocation,
  comparisonCellsAllReviewed,
  comparisonCellsSelected,
  copyComparisonCells,
  startComparisonCellEdit,
  toggleComparisonCellsReviewed,
} from "../comparisonCells";
import { useComparisons } from "../comparisons";
import { comparisonTableHandles, useComparisonTables } from "../comparisonTableState";
import { plainComparisonTable, removeComparisonTable } from "../comparisonTableWhole";
import { comparisonTableAt, comparisonTableIn } from "../editor/comparisonCommands";
import { shownDocumentIds } from "../editor/comparisonRowCounts";
import { exportComparison, exportComparisonCsv } from "../exports";
import { currentMindIdOf } from "../layoutSlice";
import { useAppStore } from "../store";
import { noteHandle } from "./handles";
import type { Command, CommandContext } from "./registry";

/** The top-level Block the cursor is in, in the Mind's editor the User last wrote in. */
function cursorBlockIn(mindId: string | null): string | null {
  const note = noteHandle.current;
  if (!mindId || note?.mindId !== mindId || note.editor.isDestroyed) return null;
  const { $from } = note.editor.state.selection;
  const id = $from.depth > 0 ? $from.node(1).attrs.id : null;
  return typeof id === "string" ? id : null;
}

const NOTHING_FILTERED: ReadonlySet<never> = new Set();

/** The Documents whose rows the table shows now, for a CSV that is the table as shown. */
function rowsShownNow(table: { mindId: string; tableId: string }): string[] | undefined {
  const note = noteHandle.current;
  if (note?.mindId !== table.mindId || note.editor.isDestroyed) return undefined;
  const node = comparisonTableIn(note.editor, table.tableId)?.table;
  if (!node) return undefined;
  const state = useComparisonTables.getState();
  return shownDocumentIds(
    node,
    state.hiddenColumns.get(table.tableId) ?? NOTHING_FILTERED,
    state.filters.get(table.tableId) ?? NOTHING_FILTERED,
  );
}

function tableToExport(): { mindId: string; tableId: string } | null {
  const mindId = currentMindIdOf(useAppStore.getState().layout);
  const note = noteHandle.current;
  if (!mindId || note?.mindId !== mindId || note.editor.isDestroyed) return null;
  const tables: string[] = [];
  note.editor.state.doc.forEach((block) => {
    if (block.type.name === COMPARISON_TABLE_NODE && typeof block.attrs.id === "string") {
      tables.push(block.attrs.id);
    }
  });
  const expanded = useComparisons.getState().expanded;
  const atCursor = cursorBlockIn(mindId);
  const tableId =
    (expanded && tables.includes(expanded) ? expanded : null) ??
    (atCursor && tables.includes(atCursor) ? atCursor : null) ??
    (tables.length === 1 ? (tables[0] ?? null) : null);
  return tableId ? { mindId, tableId } : null;
}

function cellHere(ctx: CommandContext) {
  if (ctx.focus?.kind !== "comparisonCell") return null;
  const handle = comparisonCellHandles.get(ctx.focus.id);
  if (!handle || handle.editor.isDestroyed || !comparisonCellLocation(handle)) return null;
  return handle;
}

function editableCellHere(ctx: CommandContext) {
  const handle = cellHere(ctx);
  return handle?.editor.isEditable ? handle : null;
}

const cellEnabled = (ctx: CommandContext) => (cellHere(ctx) ? true : cellUnavailable);
const oneCell = (ctx: CommandContext) => {
  const handle = editableCellHere(ctx);
  return handle !== null && comparisonCellsSelected(handle).length === 1;
};
/** The cells a cell command acts on: from ⌘K the visible selection alone, as ⌘C copies it. */
const cellsFor = (ctx: CommandContext, handle: ComparisonCellHandle) =>
  comparisonCellsSelected(handle, ctx.surface !== "palette");

const reviewedEnabled = (ctx: CommandContext) => {
  const handle = editableCellHere(ctx);
  if (!handle) return cellUnavailable;
  return cellsFor(ctx, handle).some((target) => {
    const location = comparisonCellLocation({ ...handle, ...target });
    return location && comparisonCellOf(location.cell.attrs).status === "done";
  })
    ? true
    : cellUnavailable;
};

const tableUnavailable = { reason: "comparison.table.unavailable" } as const;
const cellUnavailable = { reason: "comparison.cell.unavailable" } as const;

/** The table a menu or ⌘K names, with the editor showing it. */
function tableHere(ctx: CommandContext) {
  if (ctx.focus?.kind !== "comparisonTable") return null;
  const handle = comparisonTableHandles.get(ctx.focus.id);
  if (!handle || handle.editor.isDestroyed || !handle.editor.isEditable) return null;
  return comparisonTableAt(handle.editor, handle.tableId) === null ? null : handle;
}

const tableEnabled = (ctx: CommandContext) => (tableHere(ctx) ? true : tableUnavailable);

/** The table whose columns are hidden, as Export resolves one: it needs no heading to be focused. */
function hiddenTable(): { mindId: string; tableId: string } | null {
  const table = tableToExport();
  const note = noteHandle.current;
  if (!table || note?.mindId !== table.mindId || note.editor.isDestroyed) return null;
  const pos = comparisonTableAt(note.editor, table.tableId);
  const node = pos === null ? null : note.editor.state.doc.nodeAt(pos);
  const hidden = node
    ? comparisonQuestionsOf(node.attrs).some((question) => question.hidden === true)
    : false;
  return hidden ? table : null;
}

export const comparisonCommands: readonly Command[] = [
  {
    id: "comparison.exportExcel",
    label: "export.excel.command",
    keywords: ["export.excel.keywords"],
    group: "file",
    // A new file under a free name: nothing is replaced, and the file stays the User's to delete.
    reversible: true,
    when: () => tableToExport() !== null,
    run: () => {
      const table = tableToExport();
      if (table) return exportComparison(table.mindId, table.tableId);
    },
  },
  {
    id: "comparison.column.showHidden",
    label: "comparison.column.showHidden",
    group: "edit",
    reversible: true,
    // Any table with a hidden column, even one with every column hidden: Export's way of resolving it.
    when: () => hiddenTable() !== null,
    // The table's own ⋯ is the picker: it lists each hidden column, and every way to show one.
    run: () => {
      const table = hiddenTable();
      if (!table) return;
      const button = document.querySelector<HTMLButtonElement>(
        `.comparison-table[data-comparison-table="${CSS.escape(table.tableId)}"] [data-testid="comparison-table-menu"]`,
      );
      requestAnimationFrame(() => button?.click());
    },
  },
  {
    id: "comparison.table.plain",
    label: "comparison.table.toPlain",
    group: "edit",
    appliesTo: ["comparisonTable"],
    reversible: true,
    enabled: tableEnabled,
    run: (ctx) => {
      const here = tableHere(ctx);
      if (here) plainComparisonTable(here);
    },
  },
  {
    id: "comparison.exportCsv",
    label: "export.csv.command",
    keywords: ["export.csv.keywords"],
    group: "file",
    // A new file under a free name: nothing is replaced, and the file stays the User's to delete.
    reversible: true,
    when: () => tableToExport() !== null,
    run: () => {
      const table = tableToExport();
      if (table) void exportComparisonCsv(table.mindId, table.tableId, rowsShownNow(table));
    },
  },
  {
    id: "comparison.table.delete",
    label: "comparison.table.remove",
    group: "danger",
    appliesTo: ["comparisonTable"],
    reversible: true,
    destructive: true,
    enabled: tableEnabled,
    run: (ctx) => {
      const here = tableHere(ctx);
      if (here) removeComparisonTable(here);
    },
  },
  {
    id: "comparison.cell.open",
    label: "comparison.cell.openCard",
    rowKeys: "Enter",
    group: "open",
    appliesTo: ["comparisonCell"],
    reversible: true,
    enabled: cellEnabled,
    run: (ctx) => {
      const handle = cellHere(ctx);
      if (handle) useComparisonCells.getState().openCard(comparisonCellRef(handle));
    },
  },
  {
    id: "comparison.cell.edit",
    label: "comparison.cell.edit",
    rowKeys: "F2",
    group: "edit",
    appliesTo: ["comparisonCell"],
    reversible: true,
    when: oneCell,
    run: (ctx) => {
      const handle = editableCellHere(ctx);
      if (handle) startComparisonCellEdit(handle);
    },
  },
  {
    id: "comparison.cell.reviewed",
    label: "comparison.cell.markReviewed",
    assistant: { never: "signOff" },
    checked: (ctx) => {
      const handle = cellHere(ctx);
      return handle ? comparisonCellsAllReviewed(handle, cellsFor(ctx, handle)) : false;
    },
    group: "main",
    appliesTo: ["comparisonCell"],
    reversible: true,
    enabled: reviewedEnabled,
    run: (ctx) => {
      const handle = editableCellHere(ctx);
      if (handle) toggleComparisonCellsReviewed(handle, cellsFor(ctx, handle));
    },
  },
  {
    id: "comparison.cell.copy",
    label: "object.copy",
    rowKeys: "CmdOrCtrl+C",
    group: "edit",
    appliesTo: ["comparisonCell"],
    reversible: true,
    enabled: cellEnabled,
    run: async (ctx) => {
      const handle = cellHere(ctx);
      if (handle) await copyComparisonCells(handle, ctx.surface !== "palette");
    },
  },
];

/**
 * A comparison table's own state in this window: the tables an editor shows (what a menu or
 * ⌘K acts on), and the counts the User clicked to show only the rows they name.
 */
import type { Editor } from "@tiptap/core";
import { create } from "zustand";

/** The Mind and table a command acts on, and the editor showing it. */
export interface ComparisonTableHandle {
  editor: Editor;
  mindId: string;
  tableId: string;
}

/** The tables with an editor showing them, by Block id. */
export const comparisonTableHandles = new Map<string, ComparisonTableHandle>();

/** A count of the title line: the rows with a cell that found nothing, or one that failed. */
export type RowProblem = "nothing" | "failed";

interface ComparisonTableState {
  /** The counts clicked for a table: only the rows with a cell of each show. */
  filters: ReadonlyMap<string, ReadonlySet<RowProblem>>;
  /** The columns each table hides, as the cells a row counts: kept by its view. */
  hiddenColumns: ReadonlyMap<string, ReadonlySet<string>>;
  toggleFilter(tableId: string, problem: RowProblem): void;
  clearFilter(tableId: string): void;
  setHiddenColumns(tableId: string, questionIds: readonly string[]): void;
}

export const useComparisonTables = create<ComparisonTableState>()((set) => ({
  filters: new Map(),
  hiddenColumns: new Map(),
  toggleFilter: (tableId, problem) =>
    set((state) => {
      const current = new Set(state.filters.get(tableId) ?? []);
      if (current.has(problem)) current.delete(problem);
      else current.add(problem);
      const filters = new Map(state.filters);
      if (current.size === 0) filters.delete(tableId);
      else filters.set(tableId, current);
      return { filters };
    }),
  clearFilter: (tableId) =>
    set((state) => {
      if (!state.filters.has(tableId)) return {};
      const filters = new Map(state.filters);
      filters.delete(tableId);
      return { filters };
    }),
  setHiddenColumns: (tableId, questionIds) =>
    set((state) => {
      const current = state.hiddenColumns.get(tableId);
      const next = new Set(questionIds);
      const same =
        current !== undefined &&
        current.size === next.size &&
        [...next].every((id) => current.has(id));
      if (same) return {};
      const hiddenColumns = new Map(state.hiddenColumns);
      if (next.size === 0) hiddenColumns.delete(tableId);
      else hiddenColumns.set(tableId, next);
      return { hiddenColumns };
    }),
}));

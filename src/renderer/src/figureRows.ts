import { create } from "zustand";
import type { FigureScheduleRow } from "../../core/api";

/** The latest schedule rows of each open Note, for components outside `MindEditorView` (#3943). */
export const useFigureRows = create<{
  byMind: Readonly<Record<string, readonly FigureScheduleRow[] | null>>;
}>(() => ({ byMind: {} }));

export function setFigureRows(mindId: string, rows: readonly FigureScheduleRow[] | null): void {
  const current = useFigureRows.getState().byMind[mindId] ?? null;
  if (current === rows) return;
  useFigureRows.setState((state) => {
    if (rows === null) {
      if (!(mindId in state.byMind)) return state;
      const next = { ...state.byMind };
      delete next[mindId];
      return { byMind: next };
    }
    return { byMind: { ...state.byMind, [mindId]: rows } };
  });
}

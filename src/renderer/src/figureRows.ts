import { create } from "zustand";
import type { FigureScheduleRow } from "../../core/api";

/** The latest schedule rows of each open Note, for components outside `MindEditorView` (#3943). */
export const useFigureRows = create<{
  byMind: Readonly<Record<string, readonly FigureScheduleRow[] | null>>;
}>(() => ({ byMind: {} }));

/** Per-editor publishers for each open Note, so split views do not overwrite or clear each other. */
const publishersByMind = new Map<string, Map<symbol, readonly FigureScheduleRow[] | null>>();

function latestRowsOf(
  publishers: Map<symbol, readonly FigureScheduleRow[] | null>,
): readonly FigureScheduleRow[] | null {
  let latest: readonly FigureScheduleRow[] | null = null;
  for (const rows of publishers.values()) {
    if (rows !== null) latest = rows;
  }
  return latest;
}

function syncFigureRows(mindId: string, rows: readonly FigureScheduleRow[] | null): void {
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

export function publishFigureRows(
  mindId: string,
  publisher: symbol,
  rows: readonly FigureScheduleRow[] | null,
): void {
  let publishers = publishersByMind.get(mindId);
  if (!publishers) {
    publishers = new Map();
    publishersByMind.set(mindId, publishers);
  }
  publishers.delete(publisher);
  publishers.set(publisher, rows);
  syncFigureRows(mindId, rows ?? latestRowsOf(publishers));
}

export function clearFigureRows(mindId: string, publisher: symbol): void {
  const publishers = publishersByMind.get(mindId);
  if (!publishers) return;
  publishers.delete(publisher);
  if (publishers.size === 0) {
    publishersByMind.delete(mindId);
    syncFigureRows(mindId, null);
    return;
  }
  syncFigureRows(mindId, latestRowsOf(publishers));
}

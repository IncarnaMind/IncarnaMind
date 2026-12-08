import type { NoteChangeApplied, NoteTurnEvent } from "../../core/api";
import type { ChangedMind } from "./changedMinds";
import { currentTabOf } from "./layoutSlice";
import { useAppStore } from "./store";

const sum = (
  changes: readonly NoteChangeApplied[],
  field: "changed" | "added" | "tables" | "tablesRemoved",
) => changes.reduce((total, each) => total + (each[field] ?? 0), 0);

const rowOf = (mindId: string, applied: readonly NoteChangeApplied[]): ChangedMind => ({
  mindId,
  created: false,
  filled: false,
  requests: applied.map((each) => each.request),
  wrote: sum(applied, "added"),
  changed: sum(applied, "changed"),
  tables: sum(applied, "tables"),
  ...(sum(applied, "tablesRemoved") > 0 && { tablesRemoved: true as const }),
  charts: 0,
  chartNotDrawn: null,
  unlinkedSources: 0,
  droppedSources: 0,
  extraCells: 0,
});

/** By turn: the changes of a turn asked here that landed or ended, being applied in this window. */
const applying = new Map<string, Promise<void>>();
/** By turn: proposal request ids already sent to `applyTurn` before or at turn end (#4213). */
const appliedRequestsByTurn = new Map<string, Set<string>>();

/** Whether `request` was already handed to `applyTurn` while its turn was still running. */
export function isRequestAppliedEarly(request: string): boolean {
  for (const done of appliedRequestsByTurn.values()) {
    if (done.has(request)) return true;
  }
  return false;
}

/** Filters out changes already handed to `applyTurn` for `turnId` so later working events do not re-hide them. */
export function unappliedWritingChanges(
  turnId: string,
  applied: readonly NoteChangeApplied[],
): NoteChangeApplied[] {
  const done = appliedRequestsByTurn.get(turnId);
  return applied.filter((each) => !each.own && !done?.has(each.request));
}

/**
 * Once a turn asked here landed or ended, its changes applied in this window: until then the core
 * holds them as waiting, so what reads the Note after the turn, such as its Check, waits for this.
 */
export const turnApplied = (turnId: string): Promise<void> =>
  applying.get(turnId) ?? Promise.resolve();

/** Applies any not-yet-applied non-own changes for `event` once per request id, chaining onto `turnApplied`. */
export function applyTurnChanges(event: NoteTurnEvent, askedTabId: string | undefined): void {
  const done = appliedRequestsByTurn.get(event.turnId) ?? new Set<string>();
  const fresh = event.applied.filter((change) => !change.own && !done.has(change.request));
  if (fresh.length === 0) return;
  for (const each of fresh) done.add(each.request);
  appliedRequestsByTurn.set(event.turnId, done);
  const byNote = new Map<string, NoteChangeApplied[]>();
  for (const each of fresh) byNote.set(each.mindId, [...(byNote.get(each.mindId) ?? []), each]);
  const askedFrom = currentTabOf(useAppStore.getState().layout)?.item ?? null;
  const { turnId } = event;
  const previous = applying.get(turnId) ?? Promise.resolve();
  const applied = previous
    .then(() => import("./askedChanges"))
    .then(async ({ applyTurn }) => {
      const settled = await Promise.allSettled(
        [...byNote].map(([mindId, changes]) => {
          const row = rowOf(mindId, changes);
          return applyTurn(turnId, row, () => row, {
            made: false,
            created: false,
            askedFrom,
            ...(askedTabId && { askedTabId }),
          });
        }),
      );
      for (const each of settled) {
        if (each.status === "rejected") useAppStore.getState().reportError(each.reason);
      }
    })
    .catch(useAppStore.getState().reportError)
    .finally(() => {
      if (applying.get(turnId) === applied) applying.delete(turnId);
    });
  applying.set(turnId, applied);
}

/** Clears per-turn early-apply tracking once the turn has reached a terminal state. */
export function finishTurnApplyTracking(turnId: string): void {
  appliedRequestsByTurn.delete(turnId);
}

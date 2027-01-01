import type {
  NoteChangeApplied,
  NoteStep,
  NoteTurnEvent,
  NoteTurnStepsEvent,
} from "../../core/api";
import type { ChangedNote } from "./changeFacts";
import { errorMessage } from "./errors";
import type { Words } from "./lineNames";
import { useAppStore } from "./store";

type TurnApplier = (
  turnId: string,
  row: ChangedNote,
  factsOf: (requests: ReadonlySet<string>) => ChangedNote,
  askedTabId?: string,
) => Promise<void>;

let registeredTurnApplier: TurnApplier | null = null;

/** Registers `applyTurn` from `askedChanges.ts` so turn-end applies run synchronously without adding a static import cycle. */
export function registerTurnApplier(fn: TurnApplier): void {
  registeredTurnApplier = fn;
}

const sum = (
  changes: readonly NoteChangeApplied[],
  field: "changed" | "added" | "tables" | "tablesRemoved",
) => changes.reduce((total, each) => total + (each[field] ?? 0), 0);

const rowOf = (mindId: string, applied: readonly NoteChangeApplied[]): ChangedNote => ({
  mindId,
  requests: applied.map((each) => each.request),
  wrote: sum(applied, "added"),
  changed: sum(applied, "changed"),
  tables: sum(applied, "tables"),
  ...(sum(applied, "tablesRemoved") > 0 && { tablesRemoved: true as const }),
});

/** By turn: the changes of a turn asked here that ended, being applied in this window. */
const applying = new Map<string, Promise<void>>();

/**
 * Once a turn asked here ended, its changes applied in this window: until then the core holds them
 * as waiting, so what reads the Note after the turn, such as its Check, waits for this.
 */
export const turnApplied = (turnId: string): Promise<void> =>
  applying.get(turnId) ?? Promise.resolve();

/** Applies every non-own change of an ended turn in one batch per Note, chaining onto `turnApplied`. */
export function applyTurnChanges(event: NoteTurnEvent, askedTabId: string | undefined): void {
  const fresh = event.applied.filter((change) => !change.own);
  if (fresh.length === 0) return;
  const byNote = new Map<string, NoteChangeApplied[]>();
  for (const each of fresh) byNote.set(each.mindId, [...(byNote.get(each.mindId) ?? []), each]);
  const { turnId } = event;
  const previous = applying.get(turnId);
  const runWith = (applyTurn: TurnApplier) =>
    Promise.allSettled(
      [...byNote].map(([mindId, changes]) => {
        const row = rowOf(mindId, changes);
        return applyTurn(
          turnId,
          row,
          (kept) =>
            rowOf(
              mindId,
              changes.filter((each) => kept.has(each.request)),
            ),
          askedTabId,
        );
      }),
    ).then((settled) => {
      for (const each of settled) {
        if (each.status === "rejected") useAppStore.getState().reportError(each.reason);
      }
    });
  const runApply = () =>
    registeredTurnApplier
      ? runWith(registeredTurnApplier)
      : import("./askedChanges").then(({ applyTurn }) => runWith(applyTurn));
  // Invoke synchronously when `askedChanges` is loaded and nothing prior is queued so open and
  // background-tab Notes accept proposals in the same tick that the turn ends.
  const applied = (previous ? previous.then(runApply) : runApply())
    .catch(useAppStore.getState().reportError)
    .finally(() => {
      if (applying.get(turnId) === applied) applying.delete(turnId);
    });
  applying.set(turnId, applied);
}

/** Patches `endedByTurn` when a turn reaches a non-working terminal state. */
export function patchEndedTurn<E>(
  state: { endedByTurn: Record<string, E> },
  event: NoteTurnEvent,
  changed: number,
): { endedByTurn: Record<string, E> } {
  if (event.state === "working") return state;
  const entry = {
    state: event.state,
    changed,
    ...(event.waiting.some((each) => each.mindId === event.mindId && each.count > 0) && {
      waiting: true as const,
    }),
  } as E;
  return { endedByTurn: { ...state.endedByTurn, [event.turnId]: entry } };
}

/** Applies a steps-only post-turn update to an already shown turn trail, ignoring absent turns (#4138). */
export function patchTurnSteps<T extends { conversationId: string; steps: NoteStep[] }>(
  byTurn: Readonly<Record<string, T>>,
  event: NoteTurnStepsEvent,
): Readonly<Record<string, T>> {
  const existing = byTurn[event.turnId];
  if (!existing || existing.conversationId !== event.conversationId) return byTurn;
  return { ...byTurn, [event.turnId]: { ...existing, steps: event.steps } };
}

/**
 * Reconciles renderer state after `core.discardInNote`: if the turn was promoted to running in
 * core at the instant Discard fired (#4287 + #4313), replays the live event instead of marking it
 * ended so a running turn is never hidden as stopped.
 */
export async function applyDiscardedTurn<
  T extends { held: readonly string[]; turnId?: string | null },
  E extends { state: string; changed: number },
>(
  reader: { noteRunningTurns?: () => Promise<NoteTurnEvent[]> },
  conversationId: string,
  turnId: string,
  onLive: (event: NoteTurnEvent) => void,
  onDiscarded: () => void,
  setState: (
    updater: (state: { byConversation: Record<string, T>; endedByTurn: Record<string, E> }) => {
      byConversation?: Record<string, T>;
      endedByTurn: Record<string, E>;
    },
  ) => void,
  discarded = true,
): Promise<void> {
  const live =
    typeof reader.noteRunningTurns === "function"
      ? (await reader.noteRunningTurns()).find((each) => each.turnId === turnId)
      : undefined;
  if (live) {
    onLive(live);
    return;
  }
  if (!discarded) return;
  onDiscarded();
  setState((state) => patchDiscardedTurn(state, conversationId, turnId));
}

/** Appends a newly held turn to a running conversation when it has not already ended (#4313). */
export function patchHeldTurn<
  T extends { state: string; turnId: string | null; held: readonly string[] },
  E,
>(
  state: { byConversation: Record<string, T>; endedByTurn: Record<string, E> },
  conversationId: string,
  turnId: string,
): { byConversation: Record<string, T> } | null {
  if (state.endedByTurn[turnId]) return null;
  const running = state.byConversation[conversationId];
  if (running?.state !== "working" || running.turnId === turnId || running.held.includes(turnId)) {
    return null;
  }
  return {
    byConversation: {
      ...state.byConversation,
      [conversationId]: { ...running, held: [...running.held, turnId] },
    },
  };
}

/** Patches `useNoteAsks` when a held/unsent turn is discarded (or restored via Undo). */
export function patchDiscardedTurn<
  T extends { held: readonly string[]; turnId?: string | null },
  E extends { state: string; changed: number },
>(
  state: { byConversation: Record<string, T>; endedByTurn: Record<string, E> },
  conversationId: string,
  turnId: string,
  restored = false,
): { byConversation?: Record<string, T>; endedByTurn: Record<string, E> } {
  if (restored) {
    if (!(turnId in state.endedByTurn)) return state;
    const { [turnId]: _gone, ...endedByTurn } = state.endedByTurn;
    return { endedByTurn };
  }
  const running = state.byConversation[conversationId];
  if (running?.turnId === turnId || turnId in state.endedByTurn) return state;
  return {
    endedByTurn: { ...state.endedByTurn, [turnId]: { state: "stopped", changed: 0 } as E },
    ...(running?.held.includes(turnId) && {
      byConversation: {
        ...state.byConversation,
        [conversationId]: { ...running, held: running.held.filter((id) => id !== turnId) },
      },
    }),
  };
}

/** Whether `current` holds a different live turn that a late start response must not overwrite (#4104). */
export function isOtherLiveTurn(
  current: { turnId: string | null; state: string; queued: readonly string[] } | undefined,
  turnId: string | null,
): boolean {
  return (
    current !== undefined &&
    current.turnId !== null &&
    current.turnId !== turnId &&
    (current.state === "working" || current.queued.length > 0)
  );
}

/**
 * Turns a failed `restoreDiscardedInNote` error into Undo's own wording and keep policy (#822):
 * keeps the step for at most one retry so Undo is never stuck behind a persistent storage failure.
 */
export function restoreRefusalOf(
  error: unknown,
  retried: boolean,
): { reason: Words; keep: boolean } {
  return {
    keep: !retried,
    reason: (t) =>
      t("noteColumn.discarded.couldNotBringBack", {
        reason: errorMessage(error, t),
      }),
  };
}

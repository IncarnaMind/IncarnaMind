import type { NoteTurnEvent } from "../../core/api";
import type { NoteAsk } from "./ownAiInNote";

const isGoingAsk = (ask: NoteAsk | undefined): ask is NoteAsk =>
  ask !== undefined && ask.state === "working";

/** Marks every currently-working `NoteAsk` targeted by `key` as stopping right away (#4392). */
export function markStoppingAsks<
  T extends {
    byConversation: Readonly<Record<string, NoteAsk>>;
    pendingByPairing: Readonly<Record<string, NoteAsk>>;
  },
>(state: T, key: string): Partial<T> {
  let byConversation: Record<string, NoteAsk> | null = null;
  for (const [convId, ask] of Object.entries(state.byConversation)) {
    if (!isGoingAsk(ask) || ask.stopping) continue;
    if (convId !== key && ask.conversationId !== key && ask.mindId !== key) continue;
    byConversation ??= { ...state.byConversation };
    byConversation[convId] = { ...ask, stopping: true };
  }
  let pendingByPairing: Record<string, NoteAsk> | null = null;
  for (const [pendingKey, ask] of Object.entries(state.pendingByPairing)) {
    if (!isGoingAsk(ask) || ask.stopping) continue;
    if (pendingKey !== key && ask.conversationId !== key && ask.mindId !== key) continue;
    pendingByPairing ??= { ...state.pendingByPairing };
    pendingByPairing[pendingKey] = { ...ask, stopping: true };
  }
  if (!byConversation && !pendingByPairing) return {};
  return {
    ...(byConversation && { byConversation }),
    ...(pendingByPairing && { pendingByPairing }),
  } as Partial<T>;
}

/** Preserves the stopping state across working ticks for the same turn until it settles (#4392). */
export function shouldKeepStopping(was: NoteAsk | undefined, event: NoteTurnEvent): boolean {
  return (
    event.state === "working" &&
    was?.stopping === true &&
    (was.turnId === null || was.turnId === event.turnId)
  );
}

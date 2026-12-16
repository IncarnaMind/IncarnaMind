import type { NoteTurnEvent } from "../../core/api";
import type { NoteAsk } from "./ownAiInNote";

export type StoppingTarget = Pick<NoteAsk, "conversationId" | "pairingId" | "mindId" | "startedAt">;

const isGoingAsk = (ask: NoteAsk | undefined): ask is NoteAsk =>
  ask !== undefined && ask.state === "working";

const matchesPendingTarget = (
  pendingKey: string,
  ask: NoteAsk,
  target: StoppingTarget,
): boolean => {
  if (ask.conversationId !== null) return false;
  const expectedKey = target.pairingId || target.mindId;
  if (pendingKey !== expectedKey && ask.pairingId !== target.pairingId) return false;
  if (ask.mindId !== target.mindId) return false;
  return target.startedAt === null || ask.startedAt === target.startedAt;
};

/**
 * Marks the targeted currently-working `NoteAsk` as stopping right away (#4392).
 * Keyed by conversation or specific pending run — never by Note (`mindId`) across running
 * conversations, so stopping one run never shows Stopping on another conversation of the same Note.
 */
export function markStoppingAsks(
  state: {
    byConversation: Readonly<Record<string, NoteAsk>>;
    pendingByPairing: Readonly<Record<string, NoteAsk>>;
  },
  key: string,
  target?: StoppingTarget,
): {
  byConversation?: Record<string, NoteAsk>;
  pendingByPairing?: Record<string, NoteAsk>;
} {
  const convTarget = target !== undefined ? target.conversationId : key;
  let byConversation: Record<string, NoteAsk> | null = null;
  if (convTarget !== null) {
    for (const [convId, ask] of Object.entries(state.byConversation)) {
      if (!isGoingAsk(ask) || ask.stopping) continue;
      if (convId !== convTarget && ask.conversationId !== convTarget) continue;
      byConversation ??= { ...state.byConversation };
      byConversation[convId] = { ...ask, stopping: true };
    }
  }
  let pendingByPairing: Record<string, NoteAsk> | null = null;
  for (const [pendingKey, ask] of Object.entries(state.pendingByPairing)) {
    if (!isGoingAsk(ask) || ask.stopping) continue;
    const matched =
      target !== undefined
        ? target.conversationId !== null
          ? ask.conversationId === target.conversationId
          : matchesPendingTarget(pendingKey, ask, target)
        : pendingKey === key ||
          ask.conversationId === key ||
          (ask.conversationId === null && ask.mindId === key);
    if (!matched) continue;
    pendingByPairing ??= { ...state.pendingByPairing };
    pendingByPairing[pendingKey] = { ...ask, stopping: true };
  }
  if (!byConversation && !pendingByPairing) return {};
  return {
    ...(byConversation && { byConversation }),
    ...(pendingByPairing && { pendingByPairing }),
  };
}

/** Preserves the stopping state across working ticks for the same conversation/turn until it settles (#4392). */
export function shouldKeepStopping(
  was: NoteAsk | undefined,
  event: NoteTurnEvent,
  pendingByPairing?: Readonly<Record<string, NoteAsk>>,
  startingBlank?: ReadonlySet<string>,
): boolean {
  const pending = startingBlank?.has(event.pairingId)
    ? pendingByPairing?.[event.pairingId]
    : undefined;
  const source =
    was ?? (pending?.turnId === null && pending.mindId === event.mindId ? pending : undefined);
  return (
    event.state === "working" &&
    source?.stopping === true &&
    (source.conversationId === null || source.conversationId === event.conversationId) &&
    (source.turnId === null || source.turnId === event.turnId)
  );
}

/** Whether a still-pending send for `pendingKey` was stopped before its conversationId arrived. */
export function isPendingStopping(
  pendingByPairing: Readonly<Record<string, NoteAsk>>,
  pendingKey: string,
): boolean {
  const entry = pendingByPairing[pendingKey];
  return entry?.turnId === null && entry.stopping === true;
}

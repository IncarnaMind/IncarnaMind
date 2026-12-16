/**
 * Resolves whether Stop is shown and which running conversation it targets (#4230, #4243):
 * - In the open left conversation column (`inColumn`), Stop belongs to the conversation the column
 *   shows and never stops a run that is not shown.
 * - In a Note's foot (`!inColumn`), Stop belongs only to a run working in this Note and never
 *   stops another Note's run.
 */
import type { NoteTurn } from "../../../../core/api";
import { isGoing, type NoteAsk, selectConversation } from "../../ownAiInNote";

export interface NoteAskStopTarget {
  canStop: boolean;
  stopKey: string | null;
}

export interface NoteAskFootState extends NoteAskStopTarget {
  stopping: boolean;
  footAsk: NoteAsk | undefined;
  footConversationId: string | null;
  otherRunningAsk: NoteAsk | null;
}

export function findThisNoteRunningAsk(
  state: {
    byConversation: Readonly<Record<string, NoteAsk>>;
    pendingByPairing: Readonly<Record<string, NoteAsk>>;
  },
  mindId: string,
  pairingId: string,
  shownAsk: NoteAsk | undefined,
): NoteAsk | undefined {
  if (shownAsk && shownAsk.mindId === mindId && isGoing(shownAsk)) return shownAsk;
  for (const entry of Object.values(state.byConversation)) {
    if (entry.mindId === mindId && isGoing(entry)) return entry;
  }
  const pending =
    (pairingId ? state.pendingByPairing[pairingId] : undefined) ?? state.pendingByPairing[mindId];
  if (pending !== undefined && pending.mindId === mindId && isGoing(pending)) return pending;
  for (const entry of Object.values(state.pendingByPairing)) {
    if (entry.mindId === mindId && isGoing(entry)) return entry;
  }
  return undefined;
}

export function resolveNoteAskStopTarget({
  inColumn,
  mindId,
  conversationId,
  shownAsk,
  thisNoteRunningAsk,
}: {
  inColumn: boolean;
  mindId: string;
  conversationId: string | null;
  shownAsk: NoteAsk | undefined;
  thisNoteRunningAsk: NoteAsk | undefined;
}): NoteAskStopTarget {
  if (inColumn) {
    if (!isGoing(shownAsk)) return { canStop: false, stopKey: null };
    const key = shownAsk?.conversationId ?? conversationId ?? (shownAsk?.mindId || null);
    return { canStop: key !== null, stopKey: key };
  }
  if (!thisNoteRunningAsk || !isGoing(thisNoteRunningAsk)) {
    return { canStop: false, stopKey: null };
  }
  return {
    canStop: true,
    stopKey: thisNoteRunningAsk.conversationId ?? (thisNoteRunningAsk.mindId || mindId),
  };
}

export function resolveNoteAskFootState({
  inColumn,
  mindId,
  conversationId,
  shownAsk,
  thisNoteRunningAsk,
}: {
  inColumn: boolean;
  mindId: string;
  conversationId: string | null;
  shownAsk: NoteAsk | undefined;
  thisNoteRunningAsk: NoteAsk | undefined;
}): NoteAskFootState {
  const stop = resolveNoteAskStopTarget({
    inColumn,
    mindId,
    conversationId,
    shownAsk,
    thisNoteRunningAsk,
  });
  const footTargetsThisNote = !inColumn && thisNoteRunningAsk !== undefined;
  const footAsk = footTargetsThisNote ? thisNoteRunningAsk : shownAsk;
  const footConversationId = footTargetsThisNote
    ? thisNoteRunningAsk.conversationId
    : conversationId;
  const otherRunningAsk =
    footTargetsThisNote &&
    shownAsk !== undefined &&
    isGoing(shownAsk) &&
    shownAsk.mindId !== "" &&
    shownAsk.mindId !== mindId
      ? shownAsk
      : null;
  return {
    ...stop,
    stopping: stop.canStop && footAsk?.stopping === true,
    footAsk,
    footConversationId,
    otherRunningAsk,
  };
}

export function cachedTurnsForFoot(
  footConversationId: string | null,
  selectedConversationId: string | null,
  allTurns: readonly NoteTurn[] | null,
  turnsCache: { conversationId: string; turns: readonly NoteTurn[] } | null,
): readonly NoteTurn[] | null {
  if (footConversationId === selectedConversationId) {
    return (
      allTurns ??
      (selectedConversationId && turnsCache?.conversationId === selectedConversationId
        ? turnsCache.turns
        : null)
    );
  }
  return footConversationId && turnsCache?.conversationId === footConversationId
    ? turnsCache.turns
    : null;
}

export function selectFootConversationIfNeeded(
  footAsk: NoteAsk | undefined,
  footConversationId: string | null,
  selectedPairingId: string,
  selectedConversationId: string | null,
): void {
  if (
    footAsk &&
    footConversationId &&
    (footConversationId !== selectedConversationId || footAsk.pairingId !== selectedPairingId)
  ) {
    selectConversation(footAsk.pairingId, footConversationId);
  }
}

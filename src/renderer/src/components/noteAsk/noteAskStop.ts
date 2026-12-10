/**
 * Resolves whether Stop is shown and which running conversation it targets (#4230, #4243):
 * - In the open left conversation column (`inColumn`), Stop belongs to the conversation the column
 *   shows and never stops a run that is not shown.
 * - In a Note's foot (`!inColumn`), Stop belongs only to a run working in this Note and never
 *   stops another Note's run.
 */
import { isGoing, type NoteAsk } from "../../ownAiInNote";

export interface NoteAskStopTarget {
  canStop: boolean;
  stopKey: string | null;
}

export interface NoteAskFootState extends NoteAskStopTarget {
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
    ? (thisNoteRunningAsk.conversationId ?? conversationId)
    : conversationId;
  const otherRunningAsk =
    footTargetsThisNote &&
    shownAsk !== undefined &&
    isGoing(shownAsk) &&
    shownAsk.mindId !== "" &&
    shownAsk.mindId !== mindId
      ? shownAsk
      : null;
  return { ...stop, footAsk, footConversationId, otherRunningAsk };
}

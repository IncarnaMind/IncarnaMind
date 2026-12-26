/**
 * Resolves whether Stop is shown and which running conversation it targets (#4230, #4243):
 * - In the open left conversation column (`inColumn`), Stop belongs to the conversation the column
 *   shows and never stops a run that is not shown.
 * - In a Note's foot (`!inColumn`), Stop belongs only to a run working in this Note and never
 *   stops another Note's run.
 */
import { useEffect } from "react";
import type { NoteTurn } from "../../../../core/api";
import {
  askAgainInNote,
  isGoing,
  type NoteAsk,
  type NoteAsked,
  type StoredTurnAsk,
  selectConversation,
  sendUnsent,
  setNoteDraft,
  useNoteAsks,
  useNoteColumns,
} from "../../ownAiInNote";
import { isUnsentRowProblem } from "../../ownAiTurnRestore";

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
  const inThisNote = (entry: NoteAsk | undefined): entry is NoteAsk =>
    entry !== undefined && entry.mindId === mindId && isGoing(entry);
  const running = Object.values(state.byConversation).filter(inThisNote);
  // The program the box asks first, running or still waiting for its conversation; another
  // program's run in this Note only when it has none (#4392).
  const pending =
    (pairingId ? state.pendingByPairing[pairingId] : undefined) ?? state.pendingByPairing[mindId];
  return (
    running.find((entry) => entry.pairingId === pairingId) ??
    (inThisNote(pending) ? pending : undefined) ??
    running[0] ??
    Object.values(state.pendingByPairing).find(inThisNote)
  );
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
    selectConversation(footAsk.pairingId, footConversationId, footAsk.mindId);
  }
}

const restoredPreflightTurns = new Set<string>();
const retryingTurns = new Set<string>();

/** Restores an unsent preflight turn's words into an empty Note input once per window session. */
export function restorePreflightDraft(mindId: string, turn: NoteTurn | undefined): void {
  if (
    !turn ||
    turn.mindId !== mindId ||
    turn.outcome !== "unsent" ||
    isUnsentRowProblem(turn.problem) ||
    turn.request.trim() === "" ||
    restoredPreflightTurns.has(turn.id)
  )
    return;
  restoredPreflightTurns.add(turn.id);
  if ((useNoteColumns.getState().draftByMind[mindId] ?? "").trim() !== "") return;
  setNoteDraft(mindId, turn.request);
  useNoteAsks.setState((state) => ({
    restoredDraftByMind: {
      ...state.restoredDraftByMind,
      [mindId]: { turnId: turn.id, words: turn.request },
    },
  }));
}

export function useRestorePreflightDraft(mindId: string, turn: NoteTurn | undefined): void {
  useEffect(() => restorePreflightDraft(mindId, turn), [mindId, turn]);
}

/** Retries a failed or unsent turn once; unsent preflight rows are replaced in place on success. */
export async function retryFailedAsk(
  ask: NoteAsk,
  mindId: string,
  again: NoteAsked,
  turn?: NoteTurn | StoredTurnAsk,
): Promise<void> {
  const key = ask.turnId ?? `${ask.conversationId ?? mindId}:${again.words}`;
  if (retryingTurns.has(key)) return;
  retryingTurns.add(key);
  try {
    if (ask.unsent && ask.conversationId !== null && ask.turnId !== null) {
      const unsentTurn =
        turn && "id" in turn
          ? turn
          : { ...again, ...turn, id: ask.turnId, request: again.words, quote: again.quote };
      await sendUnsent(ask.conversationId, mindId, unsentTurn);
    } else {
      await askAgainInNote(mindId, again, ask.conversationId);
    }
  } finally {
    retryingTurns.delete(key);
  }
}

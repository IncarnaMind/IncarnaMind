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
  askFromStoredTurn,
  discardInNote,
  isGoing,
  type NoteAsk,
  type NoteAsked,
  rememberRestoredDraft,
  selectConversation,
  setNoteDraft,
  useNoteAsks,
  useNoteColumns,
} from "../../ownAiInNote";
import {
  isPlainWholeNoteAsk,
  isUnsentRowProblem,
  storedPreflightTurnOf,
} from "../../ownAiTurnRestore";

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

/** Restores an unsent preflight turn's plain whole-Note words into an empty Note input once per window. */
export function restorePreflightDraft(
  mindId: string,
  turn: NoteTurn | undefined,
  conversationId: string | null = null,
): void {
  if (
    !turn ||
    turn.mindId !== mindId ||
    turn.outcome !== "unsent" ||
    isUnsentRowProblem(turn.problem) ||
    !isPlainWholeNoteAsk(turn) ||
    turn.request.trim() === "" ||
    restoredPreflightTurns.has(turn.id)
  )
    return;
  restoredPreflightTurns.add(turn.id);
  if ((useNoteColumns.getState().draftByMind[mindId] ?? "").trim() !== "") return;
  setNoteDraft(mindId, turn.request);
  rememberRestoredDraft(mindId, {
    turnId: turn.id,
    conversationId,
    words: turn.request,
    unsent: true,
  });
}

export function useRestorePreflightDraft(
  mindId: string,
  turn: NoteTurn | undefined,
  conversationId: string | null = null,
): void {
  useEffect(
    () => restorePreflightDraft(mindId, turn, conversationId),
    [mindId, turn, conversationId],
  );
}

/** Matches an unchanged, restored whole-Note unsent draft in the same conversation so Enter replaces and discards its row. */
export function matchingUnsentDraft(
  mindId: string,
  typed: string,
  conversationId: string | null,
  blocked: boolean,
): { turnId: string; conversationId: string } | null {
  if (blocked || conversationId === null) return null;
  const entry = useNoteAsks.getState().restoredDraftByMind[mindId];
  if (!entry?.unsent || entry.conversationId !== conversationId || entry.words.trim() !== typed) {
    return null;
  }
  return { turnId: entry.turnId, conversationId };
}

/** Resolves the Note foot's active line while keeping live selection state for the same unsent turn. */
export function resolveNoteAskLine({
  cachedTurns,
  footAsk,
  going,
  shownOpen,
  mindId,
  conversationId,
  agent,
  pairingId,
}: {
  cachedTurns: readonly NoteTurn[] | null;
  footAsk: NoteAsk | undefined;
  going: boolean;
  shownOpen: boolean;
  mindId: string;
  conversationId: string | null;
  agent: string;
  pairingId: string;
}): {
  storedPreflightTurn: NoteTurn | undefined;
  effectiveAsk: NoteAsk | undefined;
  isPreflightFailure: boolean;
  lineAsk: NoteAsk | undefined;
} {
  const storedRanAt =
    cachedTurns
      ?.map(
        (each) =>
          each.outcome !== "held" && each.outcome !== "waiting" && each.outcome !== "unsent",
      )
      .lastIndexOf(true) ?? -1;
  const storedPreflightTurn = !going
    ? storedPreflightTurnOf(cachedTurns, storedRanAt, shownOpen)
    : undefined;
  const storedPreflightFailure = storedPreflightTurn
    ? askFromStoredTurn(storedPreflightTurn, conversationId, agent, pairingId)
    : undefined;
  const lastRanTurn = storedRanAt >= 0 ? cachedTurns?.[storedRanAt] : undefined;
  const storedFoldedTurn =
    !shownOpen &&
    !going &&
    !footAsk &&
    lastRanTurn?.mindId === mindId &&
    (lastRanTurn.outcome === "failed" ||
      (lastRanTurn.outcome === "stopped" &&
        lastRanTurn.problem === "app-closed" &&
        lastRanTurn.changedCount === 0) ||
      (lastRanTurn.outcome === "landed" &&
        (lastRanTurn.noteChanges ?? []).some((each) => each.waiting > 0)))
      ? lastRanTurn
      : undefined;
  const storedFoldedFailure = storedFoldedTurn
    ? askFromStoredTurn(storedFoldedTurn, conversationId, agent, pairingId)
    : undefined;
  const effectiveAsk = footAsk ?? storedPreflightFailure ?? storedFoldedFailure;
  const isPreflightFailure =
    storedPreflightFailure !== undefined && !going && (!footAsk || footAsk.state === "failed");
  const liveMatchesStored =
    footAsk?.state === "failed" && footAsk.turnId === storedPreflightFailure?.turnId;
  return {
    storedPreflightTurn,
    effectiveAsk,
    isPreflightFailure,
    lineAsk: isPreflightFailure && !liveMatchesStored ? storedPreflightFailure : effectiveAsk,
  };
}

/** Retries a failed or unsent turn once; unsent preflight rows are replaced in place on success. */
export async function retryFailedAsk(
  ask: NoteAsk,
  mindId: string,
  again: NoteAsked,
): Promise<void> {
  const key = ask.turnId ?? `${ask.conversationId ?? mindId}:${again.words}`;
  if (retryingTurns.has(key)) return;
  retryingTurns.add(key);
  try {
    const replaceId =
      ask.unsent && ask.conversationId !== null && ask.turnId !== null ? ask.turnId : undefined;
    const ok = await askAgainInNote(
      mindId,
      again,
      ask.conversationId,
      replaceId !== undefined ? { replacingTurnId: replaceId } : undefined,
    );
    if (ok && replaceId !== undefined && ask.conversationId !== null) {
      await discardInNote(ask.conversationId, replaceId);
    }
  } finally {
    retryingTurns.delete(key);
  }
}

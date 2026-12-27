import { useEffect, useLayoutEffect } from "react";
import { create } from "zustand";
import { useAskedState } from "../../askedChanges";
import { useNoteColumns } from "../../noteConversations";
import { clearNoteAsk, type NoteAsk, useNoteAsks, useNoteTrails } from "../../ownAiInNote";

interface Aside {
  readonly ask: NoteAsk;
  /** What the box at the Note's foot held when Undo took the line away. */
  readonly words: string;
}

/** By Note: the line at its foot that Undo took away with its change, while Redo can bring both back. */
const useAside = create<Readonly<Record<string, Aside>>>()(() => ({}));

function dropAsidesWhere(shouldDrop: (mindId: string, aside: Aside) => boolean): void {
  const current = useAside.getState();
  let next: Record<string, Aside> | null = null;
  for (const [mindId, aside] of Object.entries(current)) {
    if (!shouldDrop(mindId, aside)) continue;
    if (!next) next = { ...current };
    delete next[mindId];
  }
  if (next) useAside.setState(next, true);
}

// Drop set-aside lines at the conversation stores so switching conversations, starting a newer
// request, or typing a draft clears them even while the Note's tab is closed (#4341).
useNoteColumns.subscribe((state, prev) => {
  if (Object.keys(useAside.getState()).length === 0) return;
  const activeChanged = state.activeByPairing !== prev.activeByPairing;
  const pairingChanged = state.selectedPairingByMind !== prev.selectedPairingByMind;
  const draftChanged = state.draftByMind !== prev.draftByMind;
  if (!activeChanged && !pairingChanged && !draftChanged) return;
  dropAsidesWhere((mindId, aside) => {
    const { ask, words } = aside;
    if (activeChanged && state.activeByPairing[ask.pairingId] !== ask.conversationId) return true;
    if (
      pairingChanged &&
      state.selectedPairingByMind[mindId] !== undefined &&
      state.selectedPairingByMind[mindId] !== ask.pairingId
    ) {
      return true;
    }
    return draftChanged && (state.draftByMind[mindId] ?? "") !== words;
  });
});

useNoteAsks.subscribe((state, prev) => {
  if (Object.keys(useAside.getState()).length === 0) return;
  const convChanged = state.byConversation !== prev.byConversation;
  const lastChanged = state.lastByMind !== prev.lastByMind;
  if (!convChanged && !lastChanged) return;
  dropAsidesWhere((mindId, { ask }) => {
    const { conversationId, turnId } = ask;
    if (conversationId === null) return false;
    if (convChanged) {
      const current = state.byConversation[conversationId];
      if (current !== undefined && current.turnId !== turnId) return true;
    }
    if (lastChanged) {
      const last = state.lastByMind[mindId];
      if (last !== undefined && last.conversationId === conversationId && last.turnId !== turnId) {
        return true;
      }
    }
    return false;
  });
});

useNoteTrails.subscribe((state, prev) => {
  if (Object.keys(useAside.getState()).length === 0) return;
  if (state.byTurn === prev.byTurn) return;
  const addedTurns: Array<{ turnId: string; conversationId: string }> = [];
  for (const [turnId, trail] of Object.entries(state.byTurn)) {
    if (!(turnId in prev.byTurn)) {
      addedTurns.push({ turnId, conversationId: trail.conversationId });
    }
  }
  if (addedTurns.length === 0) return;
  dropAsidesWhere((_, { ask }) =>
    addedTurns.some(
      (each) => each.conversationId === ask.conversationId && each.turnId !== ask.turnId,
    ),
  );
});

function setLineAside(ask: NoteAsk): void {
  if (ask.turnId === null || ask.conversationId === null) return;
  const words = useNoteColumns.getState().draftByMind[ask.mindId] ?? "";
  useAside.setState({ [ask.mindId]: { ask, words } });
}

/**
 * Whether Undo took the change `line` says out of the Note: the line goes, and the conversation
 * keeps the reply. Only the `live` request is set aside for Redo (`useLineBackOnRedo`). A line read
 * from the record is a new object at each render, so setting it aside would render without end.
 */
export function useLineGoneOnUndo(
  mindId: string,
  line: NoteAsk | undefined,
  live: NoteAsk | undefined,
): boolean {
  const state = useAskedState(line?.turnId ?? "", line?.mindId ?? mindId);
  const gone = state === "undone" && (line?.state === "landed" || line?.state === "stopped");
  const leaving = gone && line === live ? live : undefined;
  useEffect(() => {
    if (!leaving) return;
    setLineAside(leaving);
    clearNoteAsk(leaving.conversationId, leaving.mindId, leaving.pairingId, { force: true });
  }, [leaving]);
  return gone;
}

/** What the Note's foot shows now: its conversation, the request in it, and the box's words. */
export interface FootShown {
  readonly conversationId: string | null;
  readonly ask: NoteAsk | undefined;
  readonly words: string;
}

/**
 * Redo of the change a Note's line said brings that line back, with its Undo, as it stood before
 * Undo took it away: the page then draws no line of the change's own, as after the first write.
 * It comes back only to the conversation it left, with nothing asked there since and the box as
 * Undo left it; another conversation shown, a newer request, typing, or a change that can't come
 * back lets it go.
 */
export function useLineBackOnRedo(mindId: string, shown: FootShown): void {
  const aside = useAside((state) => state[mindId]);
  const state = useAskedState(aside?.ask.turnId ?? "", mindId);
  // Before paint, so the page's own line of the change never shows between Redo and the line.
  useLayoutEffect(() => {
    if (!aside) return;
    const { ask } = aside;
    const moved =
      shown.conversationId !== ask.conversationId ||
      (shown.ask !== undefined && shown.ask.turnId !== ask.turnId) ||
      shown.words !== aside.words;
    if (!moved && state === "undone") return;
    useAside.setState(({ [mindId]: _gone, ...rest }) => rest, true);
    const { conversationId } = ask;
    if (moved || state !== "can-undo" || conversationId === null) return;
    useNoteAsks.setState(({ byConversation }) =>
      byConversation[conversationId]
        ? {}
        : { byConversation: { ...byConversation, [conversationId]: ask } },
    );
  }, [aside, state, mindId, shown.conversationId, shown.ask, shown.words]);
}

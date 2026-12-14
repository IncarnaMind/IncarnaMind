import { useLayoutEffect } from "react";
import { create } from "zustand";
import { useAskedState } from "../../askedChanges";
import { useNoteColumns } from "../../noteConversations";
import { type NoteAsk, useNoteAsks } from "../../ownAiInNote";

interface Aside {
  readonly ask: NoteAsk;
  /** What the box at the Note's foot held when Undo took the line away. */
  readonly words: string;
}

/** By Note: the line at its foot that Undo took away with its change, while Redo can bring both back. */
const useAside = create<Readonly<Record<string, Aside>>>()(() => ({}));

export function setLineAside(ask: NoteAsk): void {
  if (ask.turnId === null || ask.conversationId === null) return;
  const words = useNoteColumns.getState().draftByMind[ask.mindId] ?? "";
  useAside.setState({ [ask.mindId]: { ask, words } });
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

import { useLayoutEffect } from "react";
import { create } from "zustand";
import { useAskedState } from "../../askedChanges";
import { type NoteAsk, useNoteAsks } from "../../ownAiInNote";

/** By Note: the line at its foot that Undo took away with its change, while Redo can bring both back. */
const useAside = create<Readonly<Record<string, NoteAsk>>>()(() => ({}));

export function setLineAside(ask: NoteAsk): void {
  if (ask.turnId === null || ask.conversationId === null) return;
  useAside.setState({ [ask.mindId]: ask });
}

/**
 * Redo of the change a Note's line said brings that line back, with its Undo, as it stood before
 * Undo took it away: the page then draws no line of the change's own, as after the first write.
 * A newer request in its place, or a change that can't come back, lets it go.
 */
export function useLineBackOnRedo(mindId: string): void {
  const aside = useAside((state) => state[mindId]);
  const state = useAskedState(aside?.turnId ?? "", mindId);
  // Before paint, so the page's own line of the change never shows between Redo and the line.
  useLayoutEffect(() => {
    if (!aside || state === "undone") return;
    useAside.setState(({ [mindId]: _gone, ...rest }) => rest, true);
    const { conversationId } = aside;
    if (state !== "can-undo" || conversationId === null) return;
    useNoteAsks.setState(({ byConversation }) =>
      byConversation[conversationId]
        ? {}
        : { byConversation: { ...byConversation, [conversationId]: aside } },
    );
  }, [aside, state, mindId]);
}

import { useEffect, useRef } from "react";
import type { SearchScope } from "../../../../core/api";
import { core } from "../../core";
import { setNoteDraft, useNoteColumns } from "../../noteConversations";
import { clearRestoredDraft } from "../../ownAiInNote";

/**
 * Tells the core the User has started typing a request in this Note's box, so the conversation's
 * files are laid out before Send (#4392): at the first character typed or pasted, not on open or
 * focus, and again when the scope chip changes while the request is being typed. Takes the
 * conversation and agent as the Send does; returns what the input calls with each change the User
 * makes, which keeps it as the Note's draft and ends a draft restored into the box.
 */
export function useTypedLayout(
  mindId: string,
  conversationId: string | null,
  seeded: boolean,
  pairingId: string,
  scope: SearchScope | null,
): (typed: string) => void {
  const words = useNoteColumns((state) => state.draftByMind[mindId] ?? "");
  const told = useRef<string | null>(null);
  const key = JSON.stringify([mindId, conversationId, pairingId, scope]);
  const tell = useRef(() => {});
  tell.current = () => {
    if (told.current === key) return;
    told.current = key;
    core
      .typedInNote({
        mindId,
        ...((seeded || conversationId !== null) && { conversationId }),
        ...(conversationId !== null && pairingId !== "" && { pairingId }),
      })
      .catch((error: unknown) =>
        console.warn("The Note's files couldn't be laid out as the request was typed:", error),
      );
  };

  // Emptied, by a Send or by the User: the next request typed is laid out again.
  useEffect(() => {
    if (words.trim() === "") told.current = null;
  }, [words]);

  // The scope chip, or the conversation, changed while a request was being typed.
  useEffect(() => {
    if (told.current !== null && told.current !== key) tell.current();
  }, [key]);

  return (typed) => {
    clearRestoredDraft(mindId);
    setNoteDraft(mindId, typed);
    if (typed.trim() !== "") tell.current();
  };
}

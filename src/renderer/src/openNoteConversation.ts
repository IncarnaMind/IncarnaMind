import type { NoteConversationSummary } from "../../core/api";
import { core } from "./core";
import { openColumnAt, selectConversation, setSelectedPairingForMind } from "./noteConversations";
import { useAppStore } from "./store";

/** Opens a Note's conversation in its Note: at the turn `turnId`, or at its end. */
export function openNoteConversation(
  conversation: NoteConversationSummary,
  mindId: string,
  turnId: string | null = null,
): void {
  // The row may be named by a Note its request made: opening it shows what this conversation
  // ended with, and nothing of the asking Note's other conversations (#4603).
  if (conversation.endedIn && conversation.endedIn !== mindId) {
    void core
      .markNoteTurnsSeen({ conversationId: conversation.id })
      .catch(useAppStore.getState().reportError);
  }
  setSelectedPairingForMind(mindId, conversation.pairingId);
  selectConversation(conversation.pairingId, conversation.id);
  useAppStore.getState().openMind(mindId);
  openColumnAt(turnId);
}

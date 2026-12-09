import { create } from "zustand";
import type { Conversation, ConversationMessage } from "../../core/api";
import { core } from "./core";
import { useAppStore } from "./store";

/**
 * The plain read-only sheet for an earlier assistant conversation (#4273).
 * Kept apart from `useConversations` and the window's layout so opening one
 * never mounts the retired assistant panel or changes the saved layout.
 */
interface OldConversationSheetState {
  openId: string | null;
  conversation: Conversation | null;
  messages: readonly ConversationMessage[];
  /** An Answer to scroll into view and flash once shown (from a Note's Open source / Open chat or ⌘K). */
  sought: string | null;
}

const CLOSED: OldConversationSheetState = {
  openId: null,
  conversation: null,
  messages: [],
  sought: null,
};

export const useOldConversationSheet = create<OldConversationSheetState>()(() => CLOSED);

let request = 0;

/**
 * Loads an earlier assistant conversation into the read-only sheet, at one of
 * its Answers if given. Resolves to whether it is the one showing; a late read
 * after a newer open or a close is dropped.
 */
export async function openOldConversation(
  conversationId: string,
  answerId?: string,
  fallback?: Conversation,
): Promise<boolean> {
  const current = ++request;
  try {
    const content = await core.getConversation(conversationId);
    if (current !== request) return false;
    useOldConversationSheet.setState({
      openId: conversationId,
      conversation: content.conversation ?? fallback ?? null,
      messages: content.messages,
      sought: answerId ?? null,
    });
    return true;
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  }
}

/** Closes the read-only sheet, dropping any load still in flight. */
export function closeOldConversation(): void {
  request += 1;
  if (useOldConversationSheet.getState().openId !== null) {
    useOldConversationSheet.setState(CLOSED);
  }
}

/** Closes the read-only sheet only if `openId` is still the conversation it shows. */
export function closeOldConversationIf(openId: string | null): void {
  if (openId !== null && useOldConversationSheet.getState().openId === openId) {
    closeOldConversation();
  }
}

/** Clears the flashed Answer once its highlight has finished. */
export function clearSoughtOldConversation(answerId: string): void {
  if (useOldConversationSheet.getState().sought === answerId) {
    useOldConversationSheet.setState({ sought: null });
  }
}

core.on("conversations.changed", () => {
  const { openId } = useOldConversationSheet.getState();
  if (openId === null) return;
  void core
    .listConversations()
    .then((list) => {
      const current = useOldConversationSheet.getState();
      if (current.openId !== openId) return;
      const found = list.find((each) => each.id === openId);
      if (found) useOldConversationSheet.setState({ conversation: found });
      else closeOldConversation();
    })
    .catch((error: unknown) => useAppStore.getState().reportError(error));
});

import { useEffect } from "react";
import { create } from "zustand";

/**
 * The Note conversations whose requests are drawn on screen now, counted once for each place that
 * draws one. A Check asked in one that fails says why on its request there, so the Check's card
 * waits to be opened rather than saying it a second time (#4343).
 */
const useShown = create<Record<string, number>>(() => ({}));

export const conversationOnScreen = (conversationId: string): boolean =>
  (useShown.getState()[conversationId] ?? 0) > 0;

/** Counts `conversationId` as on screen until the returned function is called. */
export function showConversation(conversationId: string): () => void {
  useShown.setState((shown) => ({ ...shown, [conversationId]: (shown[conversationId] ?? 0) + 1 }));
  return () =>
    useShown.setState((shown) => {
      const { [conversationId]: count = 1, ...rest } = shown;
      return count > 1 ? { ...rest, [conversationId]: count - 1 } : rest;
    }, true);
}

/** Counts `conversationId` as on screen while the component that calls it is drawn. */
export function useConversationOnScreen(conversationId: string | null): void {
  useEffect(
    () => (conversationId ? showConversation(conversationId) : undefined),
    [conversationId],
  );
}

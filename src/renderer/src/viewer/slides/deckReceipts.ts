import { create } from "zustand";
import type { DeckReceipt } from "./deckProposalFormat";

/** Keeps the unchanged-slides receipt while the deck's tab stays open (#149 part 2). */
export const useDeckReceipts = create<{ byDocument: Readonly<Record<string, DeckReceipt>> }>(
  () => ({
    byDocument: {},
  }),
);

export function setDeckReceipt(documentId: string, receipt: DeckReceipt | null): void {
  useDeckReceipts.setState((state) => {
    if (receipt === null) {
      if (!(documentId in state.byDocument)) return state;
      const next = { ...state.byDocument };
      delete next[documentId];
      return { byDocument: next };
    }
    return { byDocument: { ...state.byDocument, [documentId]: receipt } };
  });
}

export function clearDeckReceipt(documentId: string): void {
  setDeckReceipt(documentId, null);
}

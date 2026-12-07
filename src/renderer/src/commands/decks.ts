import { useAppStore } from "../store";
import { viewerHandleInUse } from "./handles";
import type { Command } from "./registry";

export const deckCommands: readonly Command[] = [
  {
    id: "deck.askAi",
    label: "viewer.deck.command.askAi",
    group: "main",
    when: () => viewerHandleInUse("deckAsk", useAppStore.getState().layout) !== null,
    reversible: true,
    assistant: false,
    run: () => {
      viewerHandleInUse("deckAsk", useAppStore.getState().layout)?.focus();
    },
  },
  {
    id: "deck.confirmProposal",
    label: "viewer.deck.command.confirmProposal",
    group: "main",
    when: () => Boolean(viewerHandleInUse("deckProposal", useAppStore.getState().layout)?.confirm),
    reversible: true,
    assistant: false,
    run: () => {
      viewerHandleInUse("deckProposal", useAppStore.getState().layout)?.confirm?.();
    },
  },
  {
    id: "deck.rejectProposal",
    label: "viewer.deck.command.rejectProposal",
    group: "main",
    when: () => viewerHandleInUse("deckProposal", useAppStore.getState().layout) !== null,
    reversible: true,
    assistant: false,
    run: () => {
      viewerHandleInUse("deckProposal", useAppStore.getState().layout)?.reject();
    },
  },
];

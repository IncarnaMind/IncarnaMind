/**
 * The room a Note's open tab keeps for change cards beside its text (#4291). The User sending a
 * request in the Note makes it, in the same move as the conversation opening; a card arriving
 * with none sent here makes it once. Then it stays while the Note is open in that tab, so a change
 * landing, Undo, Accept, Reject or the last card going never moves the text (DESIGN.md, Motion:
 * only what the User acted on moves). Each window keeps its own, and nothing is saved.
 */
import type { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect } from "react";
import { create } from "zustand";
import type { WindowLayout } from "../../../core/api";
import { useRoomBeside } from "./changeCardsLayout";

interface CardRoom {
  /** By tab and the Note it shows. */
  kept: Readonly<Record<string, true>>;
  /** Notes a request was sent in while no tab of this window showed them: the next to open one keeps it. */
  waiting: readonly string[];
}

export const useCardRoom = create<CardRoom>(() => ({ kept: {}, waiting: [] }));

const keyOf = (tabId: string, mindId: string) => `${tabId}:${mindId}`;

export function keepCardRoom(tabId: string, mindId: string): void {
  useCardRoom.setState((state) => {
    const waiting = state.waiting.filter((each) => each !== mindId);
    if (state.kept[keyOf(tabId, mindId)] && waiting.length === state.waiting.length) return state;
    return { kept: { ...state.kept, [keyOf(tabId, mindId)]: true }, waiting };
  });
}

/**
 * A request sent in a Note: the tab it was sent from keeps the room, else the tab the User is in
 * when it shows the Note, else every tab showing it; with none, the next tab to open it.
 */
export function keepCardRoomOnSend(
  layout: WindowLayout | null,
  mindId: string,
  tabId?: string,
): void {
  const showing = (layout?.groups ?? []).flatMap((group) =>
    group.tabs.filter((tab) => tab.item.kind === "mind" && tab.item.mindId === mindId),
  );
  const focused = layout?.groups.find((group) => group.id === layout.focusedGroupId);
  const chosen =
    showing.find((tab) => tab.id === tabId) ??
    showing.find((tab) => tab.id === focused?.activeTabId);
  const tabs = chosen ? [chosen] : showing;
  if (tabs.length === 0) {
    useCardRoom.setState((state) =>
      state.waiting.includes(mindId) ? state : { waiting: [...state.waiting, mindId] },
    );
    return;
  }
  for (const tab of tabs) keepCardRoom(tab.id, mindId);
}

/** Gives up the room of every tab closed, or showing another Note now. */
export function pruneCardRooms(layout: WindowLayout | null): void {
  if (!layout) return;
  const open = new Set(
    layout.groups.flatMap((group) =>
      group.tabs.flatMap((tab) =>
        tab.item.kind === "mind" ? [keyOf(tab.id, tab.item.mindId)] : [],
      ),
    ),
  );
  useCardRoom.setState((state) => {
    const gone = Object.keys(state.kept).filter((key) => !open.has(key));
    if (gone.length === 0) return state;
    const kept = { ...state.kept };
    for (const key of gone) delete kept[key];
    return { kept };
  });
}

/** Whether this tab keeps the room for the Note's cards; opening a Note a request was sent in keeps it. */
export function useCardRoomKept(tabId: string | undefined, mindId: string): boolean {
  const kept = useCardRoom((state) => tabId !== undefined && state.kept[keyOf(tabId, mindId)]);
  const adopts = useCardRoom((state) => tabId !== undefined && state.waiting.includes(mindId));
  useLayoutEffect(() => {
    if (adopts && tabId !== undefined) keepCardRoom(tabId, mindId);
  }, [adopts, tabId, mindId]);
  return kept === true || adopts;
}

/**
 * Whether the Note's cards stand beside its text in this tab. The room stays while it is kept,
 * cards or none, and goes only while a review pane shows; cards make it kept, by a spring when
 * none was kept.
 */
export function useChangeCardRoom(
  editor: Editor,
  mindId: string,
  tabId: string | undefined,
  cards: boolean,
  reviewing: boolean,
): boolean {
  const kept = useCardRoomKept(tabId, mindId);
  useEffect(() => {
    if (cards && tabId !== undefined) keepCardRoom(tabId, mindId);
  }, [cards, tabId, mindId]);
  return useRoomBeside(editor, (cards || kept) && !reviewing, !kept);
}

import { type KeyboardEvent, useEffect, useRef } from "react";
import type { AllItem } from "../../allItems";
import { selectedOn, useSelection } from "../../selection";
import { refKey } from "../../selectionModel";
import { moveFromMenu } from "../../sidebarMoves";
import { useAppStore } from "../../store";
import { isDeleteKey, isMoveToKey } from "../../treeKeys";
import { typesText } from "../../undo";
import { openerOf } from "./useFocusKept";

/** Shift with an arrow: from the item in focus, the anchor when nothing is selected yet, to the next. */
function extendFrom(from: AllItem, to: AllItem): void {
  const { surface, anchor, choose, extendTo } = useSelection.getState();
  if (surface !== "library" || !anchor) choose("library", from.ref);
  extendTo("library", to.ref);
}

/**
 * The keys of All's grid and list (docs/agents/interaction.md, rules 1, 2, 6 and 7): the arrows
 * move between items (by a line in the grid with ↑ and ↓) and with Shift extend the selection,
 * Home and End go to the first and last, Enter opens, F2 renames, ⇧⌘M moves and ⌘⌫ deletes, the
 * selection when the item is in it.
 */
export function useAllKeys(
  shown: readonly AllItem[],
  columns: number,
  scroller: HTMLElement | null,
  reveal: (index: number) => void,
) {
  const pendingFocus = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (pendingFocus.current !== null) cancelAnimationFrame(pendingFocus.current);
    },
    [],
  );

  const focusAt = (index: number) => {
    const item = shown[index];
    if (!item) return;
    if (pendingFocus.current !== null) {
      cancelAnimationFrame(pendingFocus.current);
      pendingFocus.current = null;
    }
    reveal(index);
    const immediate = openerOf(scroller, item.key);
    if (immediate) {
      immediate.focus();
      return;
    }
    // Once its line is drawn: an item scrolled far into view is made a few frames later, after
    // the scroll event has reached the list.
    let frames = 0;
    const focus = () => {
      pendingFocus.current = null;
      const opener = openerOf(scroller, item.key);
      if (opener) opener.focus();
      else if (++frames < 20) pendingFocus.current = requestAnimationFrame(focus);
    };
    pendingFocus.current = requestAnimationFrame(focus);
  };

  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || typesText(event.target)) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const key = target?.closest<HTMLElement>("[data-item]")?.dataset.item;
    if (!target?.matches("[data-all-open]") || !key) return;
    const at = shown.findIndex((each) => each.key === key);
    const item = shown[at];
    if (!item) return;
    if (isDeleteKey(event)) {
      event.preventDefault();
      if (event.repeat) return;
      const chosen = selectedOn("library");
      const held = chosen.some((each) => refKey(each) === key);
      void useAppStore.getState().deleteSelection(held ? chosen : [item.ref]);
      return;
    }
    if (isMoveToKey(event)) {
      event.preventDefault();
      moveFromMenu(target.closest<HTMLElement>("[data-item]"), item.ref, "library");
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const step: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: columns,
      ArrowUp: -columns,
    };
    const to =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? shown.length - 1
          : step[event.key] === undefined
            ? null
            : at + (step[event.key] ?? 0);
    if (to === null) return;
    if (event.shiftKey && !event.key.startsWith("Arrow")) return;
    event.preventDefault();
    const next = shown[to];
    if (!next) return;
    if (event.shiftKey) extendFrom(item, next);
    focusAt(to);
  };
}

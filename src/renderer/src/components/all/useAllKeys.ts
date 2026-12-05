import type { KeyboardEvent, RefObject } from "react";
import type { AllItem } from "../../allItems";
import { selectedOn } from "../../selection";
import { refKey } from "../../selectionModel";
import { moveFromMenu } from "../../sidebarMoves";
import { useAppStore } from "../../store";
import { isDeleteKey, isMoveToKey } from "../../treeKeys";
import { typesText } from "../../undo";

const openerOf = (root: ParentNode | null, key: string) =>
  root?.querySelector<HTMLElement>(`[data-item="${CSS.escape(key)}"] [data-all-open]`) ?? null;

/**
 * The keys of All's grid and list (docs/agents/interaction.md, rules 1, 2 and 7): the arrows move
 * between items (by a line in the grid with ↑ and ↓), Home and End to the first and last, Enter
 * opens, F2 renames, ⇧⌘M moves and ⌘⌫ deletes, the selection when the item is in it.
 */
export function useAllKeys(
  shown: readonly AllItem[],
  columns: number,
  scroller: RefObject<HTMLElement | null>,
  reveal: (index: number) => void,
) {
  const focusAt = (index: number) => {
    const item = shown[index];
    if (!item) return;
    reveal(index);
    // Once its line is drawn: an item scrolled into view is made on the next frame.
    requestAnimationFrame(() => openerOf(scroller.current, item.key)?.focus());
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
      const refs = held ? chosen : [item.ref];
      const gone = new Set(refs.map(refKey));
      const next =
        shown.slice(at + 1).find((each) => !gone.has(each.key)) ??
        shown
          .slice(0, at)
          .reverse()
          .find((each) => !gone.has(each.key));
      void useAppStore
        .getState()
        .deleteSelection(refs)
        .then(() => {
          if (next) requestAnimationFrame(() => openerOf(scroller.current, next.key)?.focus());
        });
      return;
    }
    if (isMoveToKey(event)) {
      event.preventDefault();
      moveFromMenu(target.closest<HTMLElement>("[data-item]"), item.ref, "library");
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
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
    event.preventDefault();
    if (to >= 0 && to < shown.length) focusAt(to);
  };
}

import { type RefObject, useContext, useLayoutEffect, useRef } from "react";
import { visibleGroupsOf } from "../layoutSlice";
import { useFade } from "../motion";
import { footClearanceIn, PAGE_FOOT_SELECTOR } from "../pageFoot";
import { useAppStore } from "../store";
import { lineShownAt, type UndoLineState, useUndo } from "../undo";
import {
  bandsUnderPill,
  type PageUnderPill,
  setUndoPillBands,
  showsUndoPill,
  useUndoPillBands,
} from "../undoPill";
import { useHeld } from "../useHeld";
import { useGroupsMerged } from "../useWindowWidth";
import { SidebarControlContext } from "./SidebarToggle";
import { UndoLineBody } from "./UndoLine";

/**
 * The line with the sidebar out of sight (#1776): in the card's bottom left corner, where a User
 * working with the mouse can reach Undo, clear of the page's text (#1914).
 */
export function UndoPill() {
  const sidebar = useContext(SidebarControlContext);
  const line = useUndo((state) => (lineShownAt(state) === null ? state.line : null));
  const place = useRef<HTMLDivElement>(null);
  const merged = useGroupsMerged();
  // Every page on screen, by the tab in front of it: a page brought forward is when to measure again.
  const onScreen = useAppStore((state) =>
    state.layout
      ? visibleGroupsOf(state.layout, merged)
          .map((group) => `${group.id}:${group.activeTabId ?? ""}`)
          .join("|")
      : "",
  );
  const shown = showsUndoPill(sidebar) && line !== null;
  usePillBands(place, shown, shown && line ? line.id : null, onScreen);
  if (!showsUndoPill(sidebar)) return null;
  return (
    <div
      ref={place}
      role="status"
      aria-live="polite"
      data-testid="undo-pill-place"
      className="undo-pill-place"
    >
      {line && <Pill key={line.id} line={line} />}
    </div>
  );
}

function usePillBands(
  place: RefObject<HTMLDivElement | null>,
  shown: boolean,
  lineId: number | null,
  onScreen: string,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pages on screen are when to measure again.
  useLayoutEffect(() => {
    const anchor = place.current;
    const card = anchor?.parentElement;
    if (!shown || lineId === null || !anchor || !card) {
      if (anchor) anchor.style.bottom = "";
      setUndoPillBands({});
      return;
    }
    const observed = new Set<Element>();
    const measure = () => {
      const pillHorizontal = anchor.getBoundingClientRect();
      const footClearance = footClearanceIn(card, {
        left: pillHorizontal.left,
        right: pillHorizontal.right,
      });
      anchor.style.bottom = footClearance > 0 ? `${footClearance + 8}px` : "";
      const pill = anchor.getBoundingClientRect();
      const cardLeft = card.getBoundingClientRect().left;
      const kept = useUndoPillBands.getState().bands;
      const pages: PageUnderPill[] = [];
      for (const group of card.querySelectorAll<HTMLElement>(".tab-group")) {
        const groupId = group.dataset.groupId;
        const scroller = group.querySelector<HTMLElement>(".mind-scroller");
        const column = group.querySelector<HTMLElement>(".mind-measure");
        if (groupId === undefined || !scroller || !column) continue;
        const box = group.getBoundingClientRect();
        pages.push({
          groupId,
          left: box.left,
          right: box.right,
          columnLeft: column.getBoundingClientRect().left,
          scrollerBottom: scroller.getBoundingClientRect().bottom,
          applied: kept[groupId] ?? 0,
        });
      }
      setUndoPillBands(bandsUnderPill(pill, cardLeft, pages));
    };
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    const syncWatched = () => {
      if (watch) {
        for (const target of [
          card,
          anchor,
          ...card.querySelectorAll<HTMLElement>(".tab-group, .mind-scroller"),
          ...card.querySelectorAll<HTMLElement>(PAGE_FOOT_SELECTOR),
        ]) {
          if (!observed.has(target)) {
            observed.add(target);
            watch.observe(target);
          }
        }
      }
      measure();
    };
    syncWatched();
    const mutated =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(syncWatched);
    mutated?.observe(card, { childList: true, subtree: true });
    return () => {
      anchor.style.bottom = "";
      watch?.disconnect();
      mutated?.disconnect();
    };
  }, [shown, lineId, onScreen, place.current]);
}

/** The pill fades as a whole: its background and shadow with its words, never the words alone. */
function Pill({ line }: { line: UndoLineState }) {
  const pill = useRef<HTMLDivElement>(null);
  useFade(pill);
  const held = useHeld(pill, { focusHolds: true });
  return (
    <div ref={pill} data-testid="undo-pill" className="undo-pill">
      <UndoLineBody line={line} inPill held={held} fade={false} />
    </div>
  );
}

/**
 * A Document that isn't a PDF comes back where the User was reading it: its view's scroll, as a share
 * of its whole height, since a window of another width lays it out at another. It is held there while
 * what the view draws late takes its size, until the User moves it or opens the Document at a place.
 */
import { useEffect } from "react";
import { onceStill } from "../tabPlaces";
import type { PlaceMemory, ViewPlace } from "./place";

const SCROLLER = ".viewer-backdrop, .viewer-grid-scroll";
/** How long a view back at its place is held there, for what it draws late. */
const SETTLES_MS = 2000;
const MOVES_THE_VIEW = ["wheel", "pointerdown", "keydown", "touchstart"] as const;

/** `fileKey`: what the view shows of the file, which it draws afresh when that changes. */
export function useKeptScroll(
  section: HTMLElement | null,
  places: PlaceMemory,
  fileKey: string,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a view drawn afresh comes back to its place
  useEffect(() => {
    if (!section) return;
    const recalled = places.recall()?.scroll;
    let there = 0;
    let holding = recalled !== undefined && recalled.top > 0;
    const scroller = () => section.querySelector<HTMLElement>(SCROLLER);

    const hold = () => {
      const view = scroller();
      if (!holding || !recalled || !view) return;
      const top = recalled.top * view.scrollHeight;
      if (Math.abs(view.scrollTop - top) > 1) view.scrollTop = top;
      if (recalled.left > 0 && view.scrollLeft === 0) view.scrollLeft = recalled.left;
      for (const each of view.children) resized.observe(each);
      if (there === 0 && Math.abs(view.scrollTop - top) <= 1)
        there = window.setTimeout(letGo, SETTLES_MS);
    };
    const drawn = new MutationObserver(hold);
    const resized = new ResizeObserver(hold);
    const letGo = () => {
      window.clearTimeout(there);
      holding = false;
      drawn.disconnect();
      resized.disconnect();
    };
    if (holding) {
      drawn.observe(section, { childList: true, subtree: true });
      resized.observe(section);
      hold();
    }

    // Measured at each scroll: once the tab has closed, the view it would be read from is gone.
    let last: ViewPlace["scroll"];
    const remember = () => {
      if (last) places.remember({ scroll: last });
      last = undefined;
    };
    const { soon, stop } = onceStill(remember);
    const scrolled = ({ target }: Event) => {
      const view = scroller();
      if (!view || target !== view || holding || view.scrollHeight === 0) return;
      last = { top: view.scrollTop / view.scrollHeight, left: view.scrollLeft };
      soon();
    };
    const capture = { capture: true, passive: true };
    section.addEventListener("scroll", scrolled, capture);
    for (const type of MOVES_THE_VIEW) section.addEventListener(type, letGo, capture);
    window.addEventListener("pagehide", remember);
    return () => {
      stop();
      remember();
      letGo();
      section.removeEventListener("scroll", scrolled, capture);
      for (const type of MOVES_THE_VIEW) section.removeEventListener(type, letGo, capture);
      window.removeEventListener("pagehide", remember);
    };
  }, [section, places, fileKey]);
}

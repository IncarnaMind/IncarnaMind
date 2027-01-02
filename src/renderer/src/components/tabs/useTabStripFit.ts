import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { afterMotion } from "../../motion";
import {
  type FitCache,
  fitStripLayout,
  SHOW_ALL_PX,
  START_GAP,
  tryCachedStripFit,
} from "./tabStripMeasure";

export { SHOW_ALL_PX };

// A wheel is a stream of small scrolls with no end event, so the strip settles after this quiet.
const WHEEL_QUIET_MS = 140;

/**
 * Keeps a group's tab strip resting on whole tabs, with part of a hidden tab's name faded at a
 * side that hides tabs (`fitStrip`); a strip being scrolled may show a part of any. A tab that
 * becomes active is brought whole into view, and again when a tab or the strip changes size,
 * until the User scrolls away on purpose. While a tab is pressed the strip stays where it is: moved
 * then, the button would come up over another tab, and the press would open or close nothing.
 *
 * A strip too full for its tabs makes room in steps, each only while the one before isn't
 * enough, and takes them back in reverse when the room returns (`data-fit` in styles.css):
 * tabs hidden at the strip's ends and the shown tab narrowed to its least width; then the Version
 * chip leaves (`data-version-away`), then Export (`data-tight`), both in the ⋯ menu. These are
 * measured with the Check holding the room it will have when it runs, so a press moves nothing to
 * its right (#3765). The tabs are cut to that room only while a run is on or its room is held:
 * beside a resting Check they take what it leaves (#3957). Short even of those steps, the Note's
 * Check gives up its word, keeping its mark and number (`data-check-compact`, #3794): at rest only
 * without room for the word Check itself (#4163). Only then the shown tab goes under its least
 * width down to its icon and ✕. Short even of those, the Note's other controls give up their room,
 * then "+" leaves (`data-new-away`), its shortcut and the sidebar's still there, and then the Check
 * gives up its start, keeping its end, where its number or its Stop is. The shown tab, the Check
 * and the ⋯ never leave (#3765).
 * Returns how many tabs it hides, so the strip can offer them in a list (#2244).
 */
export function useTabStripFit(
  strip: RefObject<HTMLElement | null>,
  list: RefObject<HTMLDivElement | null>,
  spacer: RefObject<HTMLElement | null>,
  shownId: string | null,
  tabIds: string,
): number {
  const [hidden, setHidden] = useState(0);
  const shownIdRef = useRef(shownId);
  shownIdRef.current = shownId;
  const placeRef = useRef<((reveal: boolean) => void) | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tabIds stands for the tabs in the strip.
  useLayoutEffect(() => {
    const element = list.current;
    const spare = spacer.current;
    const band = strip.current;
    if (!element || !spare || !band) return;
    let following = true;
    let wheelTimer: ReturnType<typeof setTimeout> | undefined;
    let frame: number | undefined;
    let stopWaiting: (() => void) | null = null;
    /** Where the strip last came to rest. */
    let restedAt = 0;
    let lastFit: FitCache | null = null;
    let pressed = false;
    let held: (() => void) | null = null;
    let releaseFrame: number | undefined;

    const place = (reveal: boolean, afterScroll = false, keep = -1, invalidate = false) => {
      if (invalidate) lastFit = null;
      if (reveal) held = null;
      const currentShownId = shownIdRef.current;
      const tabs = Array.from(element.querySelectorAll<HTMLElement>(":scope > [data-tab-slot]"));
      const shown = tabs.findIndex((tab) => tab.dataset.tabSlot === currentShownId);
      const was = element.scrollLeft;
      const controlsEl = band.querySelector<HTMLElement>('[data-testid="note-controls"]');
      const leadNow = shown === 0 ? START_GAP : 0;
      const bring = reveal ? shown : keep;
      const outcome =
        tryCachedStripFit(lastFit, element, band, controlsEl, tabs, shown, leadNow, was, bring) ??
        fitStripLayout(element, spare, band, controlsEl, tabs, shown, was, bring);
      lastFit = outcome.cache;
      setHidden((current) => (current === outcome.hiding ? current : outcome.hiding));
      restedAt = outcome.restedAt;
      if (reveal) following = true;
      else if (afterScroll)
        following = shown < 0 || (shown >= outcome.first && shown <= outcome.last);
      // A group resizing on a spring scales the strip's rects until it rests, and its end lays
      // nothing out again for the observer to see: the strip is fitted again then, unless the
      // User's wheel is still moving it, which fits it as it stops.
      stopWaiting?.();
      stopWaiting = afterMotion(() => {
        if (wheelTimer !== undefined) return;
        if (frame !== undefined) {
          cancelAnimationFrame(frame);
          frame = undefined;
        }
        lastFit = null;
        refit();
      });
    };
    const refit = () => {
      if (pressed) held ??= refit;
      else place(following);
    };

    const placeLater = (invalidate = false) => {
      if (invalidate) lastFit = null;
      if (frame !== undefined) cancelAnimationFrame(frame);
      // Not in the observer's own callback: the fit changes sizes the observer watches.
      frame = requestAnimationFrame(() => {
        frame = undefined;
        refit();
      });
    };

    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) element.scrollLeft += event.deltaY;
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(settleWheel, WHEEL_QUIET_MS);
    };
    const settleWheel = () => {
      wheelTimer = undefined;
      if (pressed) {
        held = settleWheel;
        return;
      }
      const atEnd =
        element.scrollWidth > element.clientWidth + 1 &&
        element.scrollLeft + element.clientWidth >= element.scrollWidth - 1;
      const keep =
        element.scrollLeft <= 1
          ? 0
          : atEnd
            ? element.querySelectorAll(":scope > [data-tab-slot]").length - 1
            : -1;
      place(false, true, keep);
    };
    const onScrollEnd = () => {
      if (wheelTimer !== undefined) return;
      if (pressed) {
        held = onScrollEnd;
        return;
      }
      const moved = element.scrollLeft - restedAt;
      if (Math.abs(moved) < 1) return;
      const view = element.getBoundingClientRect();
      const whole = Array.from(
        element.querySelectorAll<HTMLElement>(":scope > [data-tab-slot]"),
      ).flatMap((tab, index) => {
        const at = tab.getBoundingClientRect();
        return at.left >= view.left - 1 && at.right <= view.right + 1 ? [index] : [];
      });
      place(false, true, (moved > 0 ? whole.at(-1) : whole[0]) ?? -1);
    };

    const onPress = (event: PointerEvent) => {
      if (event.button !== 2) pressed = true;
    };
    const onRelease = () => {
      if (!pressed) return;
      pressed = false;
      // The click comes after the release, and is to find the strip as it was pressed.
      releaseFrame = requestAnimationFrame(() => {
        const settle = held;
        held = null;
        settle?.();
      });
    };

    const onKeyboard = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      const tab = event.target.closest<HTMLElement>('[role="tab"]');
      if (tab?.dataset.tabId !== shownIdRef.current) return;
      following = true;
      placeLater();
    };

    placeRef.current = (reveal) => place(reveal);
    place(true, false, -1, true);
    const resized = new ResizeObserver(() => placeLater(true));
    resized.observe(spare);
    resized.observe(element);
    resized.observe(band);
    let observedControls: Element | null = null;
    const filled = new MutationObserver((records) => {
      watchControls();
      const bandChanged = records.some((record) => record.target === band);
      if (wheelTimer === undefined) placeLater(bandChanged);
    });
    const watchControls = () => {
      const next = band.querySelector('[data-testid="note-controls"]');
      if (next === observedControls) return;
      if (observedControls) resized.unobserve(observedControls);
      observedControls = next;
      if (next) {
        resized.observe(next);
        filled.observe(next, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["data-words", "data-held", "data-running"],
        });
      }
    };
    filled.observe(band, { childList: true });
    watchControls();
    for (const tab of element.querySelectorAll(":scope > [data-tab-slot]")) resized.observe(tab);
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("scrollend", onScrollEnd);
    element.addEventListener("pointerdown", onPress);
    window.addEventListener("pointerup", onRelease);
    window.addEventListener("pointercancel", onRelease);
    element.addEventListener("focusin", onKeyboard);
    element.addEventListener("keydown", onKeyboard);
    return () => {
      placeRef.current = null;
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (releaseFrame !== undefined) cancelAnimationFrame(releaseFrame);
      stopWaiting?.();
      clearTimeout(wheelTimer);
      resized.disconnect();
      filled.disconnect();
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("scrollend", onScrollEnd);
      element.removeEventListener("pointerdown", onPress);
      window.removeEventListener("pointerup", onRelease);
      window.removeEventListener("pointercancel", onRelease);
      element.removeEventListener("focusin", onKeyboard);
      element.removeEventListener("keydown", onKeyboard);
    };
  }, [strip, list, spacer, tabIds]);
  // Re-fitting when the shown tab changes reuses the existing observers so ResizeObserver doesn't
  // fire an extra frame on every tab switch (#3188).
  const lastShown = useRef(shownId);
  useLayoutEffect(() => {
    if (lastShown.current === shownId) return;
    lastShown.current = shownId;
    placeRef.current?.(true);
  }, [shownId]);
  return hidden;
}

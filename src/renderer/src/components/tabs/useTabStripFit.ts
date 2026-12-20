import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { afterMotion } from "../../motion";
import { fitStrip } from "../../tabStripFit";
import { chromeOf, measureStripTabs } from "./tabStripMeasure";

// The tab list's end padding in styles.css: room for the last tab's foot, and the gap before the "+".
const END_GAP = 10;

// The tab list's start padding in styles.css: room for the first tab's foot.
const START_GAP = 10;

// The width of the fade at a side of `.tab-list` that hides tabs, in styles.css.
const FADE_PX = 32;

// A wheel is a stream of small scrolls with no end event, so the strip settles after this quiet.
const WHEEL_QUIET_MS = 140;

// The ⌄'s 28px and its 2px either side, in styles.css: it shows only while a tab is hidden, so
// the fit takes its room as soon as it hides one.
export const SHOW_ALL_PX = 32;

// The shown tab's least width, `.tab-list[data-squeezed]` in styles.css.
const SHOWN_LEAST_PX = 132;

// What the Check keeps of its room however tight the strip: its end, where its number or its 24px
// Stop is, and its 2px margin (`.tab-strip[data-tight] .tab-strip-note` in styles.css).
const CHECK_KEPT_PX = 26;

/**
 * Keeps a group's tab strip resting on whole tabs, with part of a hidden tab's name faded at a
 * side that hides tabs (`fitStrip`); a strip being scrolled may show a part of any. A tab that
 * becomes active is brought whole into view, and again when a tab or the strip changes size,
 * until the User scrolls away on purpose.
 *
 * A strip too full for its tabs makes room in steps, each only while the one before isn't
 * enough, and takes them back in reverse when the room returns (`data-fit` in styles.css):
 * tabs hidden at the strip's ends and the shown tab narrowed to its least width. The steps are
 * measured with the Check holding the room it will have when it runs, so a press moves nothing to
 * its right (#3765). The tabs are cut to that room only while a run is on or its room is held:
 * beside a resting Check they take what it leaves (#3957). Short even of those steps, the Note's
 * Check gives up its word, keeping its mark and number (`data-check-compact`, #3794); short still,
 * the strip is tight (`data-tight`): Export, which the ⋯ menu holds, and the Version chip leave
 * it, and only then the shown tab goes under its least width down to its icon and ✕. Short even of
 * those, the Note's other controls give up their room, and then the Check its start, keeping its
 * end, where its number or its Stop is. The shown tab, the Check and the ⋯ never leave (#3765).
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

    const place = (reveal: boolean, afterScroll = false, keep = -1) => {
      const currentShownId = shownIdRef.current;
      const tabs = Array.from(element.querySelectorAll<HTMLElement>(":scope > [data-tab-slot]"));
      const shown = tabs.findIndex((tab) => tab.dataset.tabSlot === currentShownId);
      const was = element.scrollLeft;
      // The strip's room, less what the ⌄ takes when a tab hides (its space shows only then, so
      // the fit asks for it in advance and the button comes and goes in the same layout), and less
      // what the Note's own controls reach past the strip's end once the spacer is gone (#3765).
      const roomNow = () =>
        element.offsetWidth + spare.offsetWidth - Math.max(0, band.scrollWidth - band.clientWidth);
      const measureTabs = () => measureStripTabs(element, tabs);
      const fitMeasured = (
        measured: ReturnType<typeof measureTabs>,
        scrollLeft: number,
        bring: number,
        room: number,
      ) =>
        fitStrip({
          tabs: measured,
          room,
          endGap: END_GAP,
          fade: FADE_PX,
          scrollLeft,
          shown: bring,
        });
      /**
       * The strip at rest with `taken` px less room: the step that leaves the tabs whole (or the
       * cut when none does), the shown tab's narrowing, and the resting run and scroll.
       */
      const fitOnce = (taken: number) => {
        // Tabs size to the strip they are in, so they are measured with it free of its cut.
        element.style.removeProperty("--tab-run");
        element.style.removeProperty("--tab-run-gap");
        delete element.dataset.squeezed;
        element.style.removeProperty("--tab-room");
        // Each step is taken only while the tabs' own extent, never the strip's `scrollWidth` (the
        // shown tab's feet reach past it, and always read as overflow), still doesn't fit.
        delete band.dataset.tight;
        delete band.dataset.checkCompact;
        delete band.dataset.checkUnheld;
        const controls = band.querySelector<HTMLElement>('[data-testid="note-controls"]');
        controls?.style.removeProperty("--note-controls-room");
        // While each step is measured the Check holds the room of its running words and Stop, so
        // the steps are the ones a run needs, and a label given up for a run goes before the press
        // (#3765). The Check's compact words change that room, so it is read at every step.
        const ghost = controls?.querySelector<HTMLElement>(".note-check-ghost");
        let reserveSet = false;
        const holdRunningRoom = () => {
          if (ghost) {
            controls?.style.setProperty("--note-check-reserve", `${ghost.offsetWidth}px`);
            reserveSet = true;
          } else {
            controls?.style.removeProperty("--note-check-reserve");
            reserveSet = false;
          }
        };
        const lead = shown === 0 ? START_GAP : 0;
        const least = SHOWN_LEAST_PX + END_GAP + lead;
        // Short of the shown tab's least width, the strip is tight: Export and the Version chip
        // leave it, while Check and ⋯ stay (styles.css).
        let lastRoom = 0;
        const cramped = () => {
          lastRoom = roomNow();
          return shown >= 0 && lastRoom - taken < least;
        };
        const short = () => {
          holdRunningRoom();
          band.removeAttribute("data-fit");
          return cramped();
        };
        let tight = short();
        // The room a run's words took, held after it ends until the User types so nothing moves,
        // never costs the row a control: short of it, it is given back first (#3794).
        if (tight && controls?.querySelector(".note-check[data-held]:not([data-running])")) {
          band.dataset.checkUnheld = "";
          tight = short();
        }
        const check = controls?.querySelector<HTMLElement>(".note-head-badge:has(.note-check)");
        // Short still, the Check gives up its word before Export and the Version chip leave the
        // row or the shown tab goes under its least width (#3794).
        if (tight && check) {
          delete band.dataset.checkUnheld;
          band.dataset.checkCompact = "";
          holdRunningRoom();
          tight = cramped();
        }
        const checkHeld = Boolean(
          controls?.querySelector(".note-check:is([data-running], [data-held])"),
        );
        let reserveRemoved = false;
        if (tight) band.dataset.tight = "";
        // A run's words widen as it counts, so only a resting Check lends its running room to the
        // tabs: they never move under a run with no input (#2519).
        else if (!checkHeld && reserveSet) {
          controls?.style.removeProperty("--note-check-reserve");
          reserveRemoved = true;
        }
        const checkRoom = () => {
          if (!check) return 0;
          const style = getComputedStyle(check);
          return Math.ceil(
            check.getBoundingClientRect().width +
              Number.parseFloat(style.marginLeft) +
              Number.parseFloat(style.marginRight),
          );
        };
        const free = (tight || reserveRemoved ? roomNow() : lastRoom) - taken;
        // The shown tab then gives up its name down to its icon and ✕, and only short of those do
        // the Note's other controls give up their room (#3765).
        let room = free;
        if (tight) {
          const shownTab = tabs[shown];
          const floor = shownTab ? chromeOf(shownTab) + END_GAP + lead : 0;
          const whole = controls ? controls.scrollWidth : 0;
          const held = controls ? Math.max(0, whole - checkRoom()) : 0;
          room = free >= floor ? free : Math.min(free + held, floor);
          if (check && room < floor) {
            room = Math.min(free + held + Math.max(0, checkRoom() - CHECK_KEPT_PX), floor);
          }
          if (controls && room > free) {
            controls.style.setProperty("--note-controls-room", `${whole - (room - free)}px`);
          }
        }
        let measured = measureTabs();
        let squeezed = false;
        if (shown >= 0) {
          const alone = fitMeasured(measured, 0, shown, room - END_GAP);
          if (alone.squeezed && alone.first === shown && alone.last === shown) {
            element.style.setProperty("--tab-room", `${room - END_GAP - lead}px`);
            element.dataset.squeezed = "";
            squeezed = true;
            measured = measureTabs();
          }
        }
        const bring = reveal ? shown : keep;
        const result = fitMeasured(measured, was, bring, room);
        if (!tight && !("checkCompact" in band.dataset && checkHeld)) {
          controls?.style.removeProperty("--note-check-reserve");
        }
        const hiding = result.run === null ? 0 : tabs.length - (result.last - result.first + 1);
        return { result, hiding, tight, squeezed, free, least, measured, bring };
      };
      let outcome = fitOnce(0);
      if (outcome.hiding > 0) {
        const nextRoom = outcome.free - SHOW_ALL_PX;
        const canReuse = !outcome.tight && !outcome.squeezed && nextRoom >= outcome.least;
        const alone =
          canReuse && shown >= 0
            ? fitMeasured(outcome.measured, 0, shown, nextRoom - END_GAP)
            : null;
        if (canReuse && !(alone?.squeezed && alone.first === shown && alone.last === shown)) {
          const result = fitMeasured(outcome.measured, was, outcome.bring, nextRoom);
          const hiding = result.run === null ? 0 : tabs.length - (result.last - result.first + 1);
          outcome = { ...outcome, result, hiding };
        } else {
          outcome = fitOnce(SHOW_ALL_PX);
        }
      }
      const { result, hiding } = outcome;
      if (result.run !== null) {
        element.style.setProperty("--tab-run", `${result.run}px`);
        element.style.setProperty("--tab-run-gap", `${result.gap}px`);
      }
      if (hiding > 0) band.dataset.fit = "cut";
      const scrollChanged = Math.abs(was - result.scrollLeft) >= 0.5;
      if (scrollChanged) element.scrollLeft = result.scrollLeft;
      setHidden((current) => (current === hiding ? current : hiding));
      restedAt = scrollChanged ? result.scrollLeft : was;
      if (reveal) following = true;
      else if (afterScroll)
        following = shown < 0 || (shown >= result.first && shown <= result.last);
      // A group resizing on a spring scales the strip's rects until it rests, and its end lays
      // nothing out again for the observer to see: the strip is fitted again then, unless the
      // User's wheel is still moving it, which fits it as it stops.
      stopWaiting?.();
      stopWaiting = afterMotion(() => {
        if (wheelTimer === undefined) placeLater();
      });
    };

    const placeLater = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      // Not in the observer's own callback: the fit changes sizes the observer watches.
      frame = requestAnimationFrame(() => {
        frame = undefined;
        place(following);
      });
    };

    const onWheel = (event: WheelEvent) => {
      // A mouse wheel turns vertically; the strip scrolls sideways. A trackpad's sideways swipe scrolls it itself.
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) element.scrollLeft += event.deltaY;
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        wheelTimer = undefined;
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
      }, WHEEL_QUIET_MS);
    };
    // Scrolls that aren't the wheel's (a focus, a script, a screen reader) settle on whole tabs
    // too, keeping whole the tab the scroll brought into view: the last whole tab on the side it
    // moved towards. Settled by the nearest start alone, that tab could end as the faded part of
    // a name, and the cut's change of width would bring the shown tab back over it. The strip
    // follows the shown tab again only while it is in view.
    const onScrollEnd = () => {
      if (wheelTimer !== undefined) return;
      const moved = element.scrollLeft - restedAt;
      if (Math.abs(moved) < 1) return;
      const view = element.getBoundingClientRect();
      const whole = Array.from(element.querySelectorAll(":scope > [data-tab-slot]")).flatMap(
        (tab, index) => {
          const at = tab.getBoundingClientRect();
          return at.left >= view.left - 1 && at.right <= view.right + 1 ? [index] : [];
        },
      );
      place(false, true, (moved > 0 ? whole.at(-1) : whole[0]) ?? -1);
    };

    const onKeyboard = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      const tab = event.target.closest<HTMLElement>('[role="tab"]');
      if (tab?.dataset.tabId !== shownIdRef.current) return;
      following = true;
      placeLater();
    };

    placeRef.current = (reveal) => place(reveal);
    place(true);
    const resized = new ResizeObserver(placeLater);
    resized.observe(spare);
    resized.observe(element);
    resized.observe(band);
    let observedControls: Element | null = null;
    const filled = new MutationObserver(() => {
      watchControls();
      if (wheelTimer === undefined) place(following);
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
          attributeFilter: ["data-words", "data-held"],
        });
      }
    };
    filled.observe(band, { childList: true });
    watchControls();
    for (const tab of element.querySelectorAll(":scope > [data-tab-slot]")) resized.observe(tab);
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("scrollend", onScrollEnd);
    element.addEventListener("focusin", onKeyboard);
    element.addEventListener("keydown", onKeyboard);
    return () => {
      placeRef.current = null;
      if (frame !== undefined) cancelAnimationFrame(frame);
      stopWaiting?.();
      clearTimeout(wheelTimer);
      resized.disconnect();
      filled.disconnect();
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("scrollend", onScrollEnd);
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

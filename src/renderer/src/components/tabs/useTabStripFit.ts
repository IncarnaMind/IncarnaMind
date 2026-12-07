import { type RefObject, useLayoutEffect, useState } from "react";
import { afterMotion } from "../../motion";
import { fitStrip } from "../../tabStripFit";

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

/** The shown tab without its name: its icon, its ✕ and their padding. */
function chromeOf(tab: HTMLElement): number {
  const name = tab.querySelector<HTMLElement>(
    '[data-testid="tab-title"], [data-testid="tab-rename"]',
  );
  return tab.offsetWidth - (name?.offsetWidth ?? 0);
}

/**
 * The box a tab's name's letters fill: the title's own text, cut to the part its span shows. A
 * short name leaves its span empty to the right, and a long one is cut by it; measuring the span
 * would count that empty room as name, and a slice of it would show no letters. A rename field,
 * or a name with no text, is its own box.
 */
function nameBoxOf(tab: HTMLElement): { left: number; right: number } | null {
  const span = tab.querySelector<HTMLElement>(
    '[data-testid="tab-title"], [data-testid="tab-rename"]',
  );
  if (!span) return null;
  const box = span.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(span);
  const text = range.getBoundingClientRect();
  if (text.width === 0 && text.height === 0) return { left: box.left, right: box.right };
  const left = Math.max(box.left, text.left);
  const right = Math.min(box.right, text.right);
  return right >= left ? { left, right } : { left: box.left, right: box.right };
}

/**
 * Keeps a group's tab strip resting on whole tabs, with part of a hidden tab's name faded at a
 * side that hides tabs (`fitStrip`); a strip being scrolled may show a part of any. A tab that
 * becomes active is brought whole into view, and again when a tab or the strip changes size,
 * until the User scrolls away on purpose.
 *
 * A strip too full for its tabs makes room in steps, each only while the one before isn't
 * enough, and takes them back in reverse when the room returns (`data-fit` in styles.css):
 * Export's label alone, then the split button leaving, then tabs hidden at the strip's ends and
 * the shown tab narrowed to its least width. The controls' steps are measured with the Check
 * holding the room it will have when it runs, so a press moves nothing to its right (#3765).
 * The tabs are cut to that room only while a run is on or its room is held: beside a resting
 * Check they take what it leaves (#3957). Short even of those steps, the Note's Check gives up its
 * word, keeping its mark and number (`data-check-compact`, #3794); short still, the strip is
 * tight (`data-tight`): Export, which the ⋯ menu holds, and the conversation's button, which the
 * Note's input holds, leave it, and only then the shown tab goes under its least width down to
 * its icon and ✕. Short even of those, the Note's other controls give up their room, and then the
 * Check its start, keeping its end, where its number or its Stop is. The shown tab, the Check and
 * the ⋯ never leave (#3765). Returns how many tabs it hides, so the strip can offer them in a
 * list (#2244).
 */
export function useTabStripFit(
  strip: RefObject<HTMLElement | null>,
  list: RefObject<HTMLDivElement | null>,
  spacer: RefObject<HTMLElement | null>,
  shownId: string | null,
  tabIds: string,
): number {
  const [hidden, setHidden] = useState(0);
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
      const tabs = Array.from(element.querySelectorAll<HTMLElement>(':scope > [role="tab"]'));
      const shown = tabs.findIndex((tab) => tab.dataset.tabId === shownId);
      const was = element.scrollLeft;
      // The strip's room, less what the ⌄ takes when a tab hides (its space shows only then, so
      // the fit asks for it in advance and the button comes and goes in the same layout), and less
      // what the Note's own controls reach past the strip's end once the spacer is gone (#3765).
      const roomNow = () =>
        element.offsetWidth + spare.offsetWidth - Math.max(0, band.scrollWidth - band.clientWidth);
      const fitFrom = (scrollLeft: number, bring: number, room = roomNow()) => {
        const box = element.getBoundingClientRect();
        const offset = element.scrollLeft - box.left;
        return fitStrip({
          tabs: tabs.map((tab) => {
            const at = tab.getBoundingClientRect();
            const name = nameBoxOf(tab) ?? at;
            return {
              left: at.left + offset,
              right: at.right + offset,
              name: { left: name.left + offset, right: name.right + offset },
            };
          }),
          room,
          endGap: END_GAP,
          fade: FADE_PX,
          scrollLeft,
          shown: bring,
        });
      };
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
        const holdRunningRoom = () => {
          if (ghost) controls?.style.setProperty("--note-check-reserve", `${ghost.offsetWidth}px`);
          else controls?.style.removeProperty("--note-check-reserve");
        };
        const lead = shown === 0 ? START_GAP : 0;
        const least = SHOWN_LEAST_PX + END_GAP + lead;
        // Each level is measured as it will lay out: a hidden label or Split gives the tabs room.
        // Short of the shown tab's least width, the strip is tight: Export and the conversation's
        // button leave it (styles.css).
        const fits = () => fitFrom(0, -1, roomNow() - taken).run === null;
        const cramped = () => shown >= 0 && roomNow() - taken < least;
        // The shown tab shrinks into a list narrower than its least width, so tabs that "fit" can
        // still be short of it, and `fits` alone would let the Check's word go before Export's.
        const enough = () => fits() && !cramped();
        const short = () => {
          holdRunningRoom();
          band.removeAttribute("data-fit");
          if (!enough()) {
            band.dataset.fit = "label";
            if (!enough()) band.dataset.fit = "split";
          }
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
        // Short still, the Check gives up its word, after Export's and before Export leaves the
        // row or the shown tab goes under its least width (#3794).
        if (tight && check) {
          band.dataset.checkCompact = "";
          // Export's word stays gone once the Check's has: no step is given back out of order.
          holdRunningRoom();
          tight = cramped();
        }
        if (tight) band.dataset.tight = "";
        // A run's words widen as it counts, so only a resting Check lends its running room to the
        // tabs: they never move under a run with no input (#2519).
        else if (!controls?.querySelector(".note-check:is([data-running], [data-held])")) {
          controls?.style.removeProperty("--note-check-reserve");
        }
        // The Check's whole box with its margins, rounded up, so none of it is cut while the
        // Note's other controls give up theirs.
        const checkRoom = () => {
          if (!check) return 0;
          const style = getComputedStyle(check);
          return Math.ceil(
            check.getBoundingClientRect().width +
              Number.parseFloat(style.marginLeft) +
              Number.parseFloat(style.marginRight),
          );
        };
        const others = () =>
          tight && controls ? Math.max(0, controls.scrollWidth - checkRoom()) : 0;
        const free = roomNow() - taken;
        // The shown tab then gives up its name down to its icon and ✕, and only short of those do
        // the Note's other controls give up their room (#3765).
        const shownTab = tabs[shown];
        const floor = shownTab ? chromeOf(shownTab) + END_GAP + lead : 0;
        const whole = tight && controls ? controls.scrollWidth : 0;
        const held = others();
        let room = free >= floor ? free : Math.min(free + held, floor);
        // Short even of the tab's icon and ✕, the Check gives up its start too, never its end.
        if (check && room < floor) {
          room = Math.min(free + held + Math.max(0, checkRoom() - CHECK_KEPT_PX), floor);
        }
        if (controls && room > free) {
          controls.style.setProperty("--note-controls-room", `${whole - (room - free)}px`);
        }
        // Whether the shown tab must narrow depends on the tabs and the room alone, not on the
        // scroll or on who asked, so every place agrees and the strip comes to rest.
        if (shown >= 0) {
          const alone = fitFrom(0, shown, room - END_GAP);
          if (alone.squeezed && alone.first === shown && alone.last === shown) {
            // Narrowed to its least width (`data-squeezed` in styles.css), it makes the room. The
            // room is taken before, free of the cut and the narrowing, so the width holds wherever
            // the strip rests. The first tab has the start padding before it as well.
            element.style.setProperty("--tab-room", `${room - END_GAP - lead}px`);
            element.dataset.squeezed = "";
          }
        }
        const result = fitFrom(was, reveal ? shown : keep, room);
        if (result.run !== null) {
          element.style.setProperty("--tab-run", `${result.run}px`);
          element.style.setProperty("--tab-run-gap", `${result.gap}px`);
        }
        // Tight, the Note's controls are cut to the room they were measured in, the Check's included.
        if (!tight) controls?.style.removeProperty("--note-check-reserve");
        return {
          result,
          hiding: result.run === null ? 0 : tabs.length - (result.last - result.first + 1),
        };
      };
      let outcome = fitOnce(0);
      // A tab hidden means the ⌄ appears and takes its room: fit again with it, so the list is in
      // the same layout as the cut it answers.
      if (outcome.hiding > 0) outcome = fitOnce(SHOW_ALL_PX);
      const { result, hiding } = outcome;
      if (Math.abs(element.scrollLeft - result.scrollLeft) >= 0.5) {
        element.scrollLeft = result.scrollLeft;
      }
      // A strip narrowed to its one shown tab hides none of its tabs: only a hidden tab is a step
      // of its own, with the list that reaches it.
      if (hiding > 0) band.dataset.fit = "cut";
      setHidden((current) => (current === hiding ? current : hiding));
      restedAt = element.scrollLeft;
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
              ? element.querySelectorAll(':scope > [role="tab"]').length - 1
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
      const whole = Array.from(element.querySelectorAll(':scope > [role="tab"]')).flatMap(
        (tab, index) => {
          const at = tab.getBoundingClientRect();
          return at.left >= view.left - 1 && at.right <= view.right + 1 ? [index] : [];
        },
      );
      place(false, true, (moved > 0 ? whole.at(-1) : whole[0]) ?? -1);
    };

    // The shown tab is the strip's keyboard stop: focused, or a key pressed on it (End on the last
    // tab, which is already shown), it comes whole into view, after any scroll the focus makes.
    const onKeyboard = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      const tab = event.target.closest<HTMLElement>('[role="tab"]');
      if (tab?.dataset.tabId !== shownId) return;
      following = true;
      placeLater();
    };

    place(true);
    const resized = new ResizeObserver(placeLater);
    resized.observe(spare);
    // The list too: the "Show all tabs" button takes room from it as it comes and goes.
    resized.observe(element);
    resized.observe(band);
    // The Note's controls grow as a check or a comment lands, the strip and spacer staying as
    // they are once the spacer is gone.
    const controls = band.querySelector('[data-testid="note-controls"]');
    if (controls) resized.observe(controls);
    // The Note shown fills its controls through portals after this has fitted its tab, and the
    // observer above answers only a frame later: fitted again before they paint, so nothing in the
    // strip moves under a press once the tab shows (#3765).
    const filled = new MutationObserver(() => {
      if (wheelTimer === undefined) place(following);
    });
    if (controls) {
      filled.observe(controls, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        // A held room given back may change no size or words, yet the tabs may take it again.
        attributeFilter: ["data-words", "data-held"],
      });
    }
    for (const tab of element.querySelectorAll(':scope > [role="tab"]')) resized.observe(tab);
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("scrollend", onScrollEnd);
    element.addEventListener("focusin", onKeyboard);
    element.addEventListener("keydown", onKeyboard);
    return () => {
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
  }, [strip, list, spacer, shownId, tabIds]);
  return hidden;
}

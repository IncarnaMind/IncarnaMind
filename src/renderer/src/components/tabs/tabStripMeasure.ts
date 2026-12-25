import { nextHeldWidth } from "../../editor/checkButtonState";
import { fitStrip } from "../../tabStripFit";

export const END_GAP = 10;
export const START_GAP = 10;
export const FADE_PX = 32;
export const SHOW_ALL_PX = 32;
const SHOWN_LEAST_PX = 132;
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

function measureStripTabs(list: HTMLElement, tabs: readonly HTMLElement[]) {
  const box = list.getBoundingClientRect();
  const offset = list.scrollLeft - box.left;
  return tabs.map((tab) => {
    const at = tab.getBoundingClientRect();
    const name = nameBoxOf(tab) ?? at;
    return {
      left: at.left + offset,
      right: at.right + offset,
      name: { left: name.left + offset, right: name.right + offset },
    };
  });
}

/** The room a run will hold, rounded as the run rounds it: 1px less and the press moves Export (#5185). */
const ghostWidthOf = (controls: HTMLElement | null) => {
  const ghost = controls?.querySelector<HTMLElement>(".note-check-ghost");
  if (!ghost) return 0;
  return nextHeldWidth(null, Number.parseFloat(getComputedStyle(ghost).width) || 0) ?? 0;
};

function applyRun(element: HTMLElement, run: number | null, gap: number): void {
  if (run !== null) {
    element.style.setProperty("--tab-run", `${run}px`);
    element.style.setProperty("--tab-run-gap", `${gap}px`);
  } else {
    element.style.removeProperty("--tab-run");
    element.style.removeProperty("--tab-run-gap");
  }
}

export interface FitCache {
  bandWidth: number;
  controlsWidth: number;
  ghostWidth: number;
  room: number;
  reservedRoom: number;
  run: number | null;
  gap: number;
  hiding: number;
  measured: ReturnType<typeof measureStripTabs>;
}

export interface FitOutcome {
  hiding: number;
  restedAt: number;
  first: number;
  last: number;
  cache: FitCache | null;
}

/**
 * Reuses the last strip measurement on a tab switch when neither the strip width nor the Note
 * controls width changed, avoiding DOM attribute resets and per-tab Range measurements (#3188).
 */
export function tryCachedStripFit(
  cache: FitCache | null,
  element: HTMLElement,
  band: HTMLElement,
  controlsEl: HTMLElement | null,
  tabs: readonly HTMLElement[],
  leadNow: number,
  was: number,
  bring: number,
): FitOutcome | null {
  if (
    !cache ||
    tabs.length !== cache.measured.length ||
    cache.reservedRoom < SHOWN_LEAST_PX + END_GAP + leadNow ||
    band.clientWidth !== cache.bandWidth
  ) {
    return null;
  }
  const controlsEmpty = controlsEl !== null && controlsEl.childElementCount === 0;
  const controlsWidth = controlsEl?.offsetWidth ?? 0;
  const sameControls =
    (controlsWidth === cache.controlsWidth && ghostWidthOf(controlsEl) === cache.ghostWidth) ||
    (controlsEmpty && cache.controlsWidth > 0);
  if (!sameControls || controlsEl?.querySelector(".note-check:is([data-running], [data-held])")) {
    return null;
  }
  const result = fitStrip({
    tabs: cache.measured,
    room: cache.room,
    endGap: END_GAP,
    fade: FADE_PX,
    scrollLeft: was,
    shown: bring,
  });
  if (result.squeezed || (result.run !== null && result.first === result.last)) return null;
  const hiding = result.run === null ? 0 : tabs.length - (result.last - result.first + 1);
  const runChanged = result.run !== cache.run || result.gap !== cache.gap;
  if (runChanged) {
    applyRun(element, result.run, result.gap);
    cache.run = result.run;
    cache.gap = result.gap;
  }
  const currentScroll = runChanged ? element.scrollLeft : was;
  const scrollChanged = Math.abs(currentScroll - result.scrollLeft) >= 0.5;
  if (scrollChanged) element.scrollLeft = result.scrollLeft;
  if (hiding > 0) {
    if (band.dataset.fit !== "cut") band.dataset.fit = "cut";
  } else if ("fit" in band.dataset) {
    band.removeAttribute("data-fit");
  }
  return {
    hiding,
    restedAt: scrollChanged ? element.scrollLeft : currentScroll,
    first: result.first,
    last: result.last,
    cache,
  };
}

/** The steps a strip short of room takes, in order, each leaving the ones before it on (styles.css). */
const STEPS = ["checkUnheld", "versionAway", "tight", "checkCompact"] as const;

/** Measures and applies the full strip fit (its steps, squeezed, cut) and returns a cacheable snapshot. */
export function fitStripLayout(
  element: HTMLElement,
  spare: HTMLElement,
  band: HTMLElement,
  controlsEl: HTMLElement | null,
  tabs: readonly HTMLElement[],
  shown: number,
  was: number,
  bring: number,
): FitOutcome {
  const controlsEmpty = controlsEl !== null && controlsEl.childElementCount === 0;
  const lead = shown === 0 ? START_GAP : 0;
  const least = SHOWN_LEAST_PX + END_GAP + lead;
  const controls = band.querySelector<HTMLElement>('[data-testid="note-controls"]');
  const runWidth = ghostWidthOf(controls);
  const check = controls?.querySelector<HTMLElement>(".note-head-badge:has(.note-check)");
  const checkHeld = Boolean(controls?.querySelector(".note-check:is([data-running], [data-held])"));
  const roomNow = () =>
    element.offsetWidth + spare.offsetWidth - Math.max(0, band.scrollWidth - band.clientWidth);
  const fitMeasured = (
    measured: ReturnType<typeof measureStripTabs>,
    scrollLeft: number,
    target: number,
    room: number,
  ) =>
    fitStrip({ tabs: measured, room, endGap: END_GAP, fade: FADE_PX, scrollLeft, shown: target });
  const hidingIn = (result: ReturnType<typeof fitStrip>) =>
    result.run === null ? 0 : tabs.length - (result.last - result.first + 1);
  const wholeTabs = () => {
    element.style.removeProperty("--tab-run");
    element.style.removeProperty("--tab-run-gap");
    element.style.removeProperty("--tab-room");
    delete element.dataset.squeezed;
    controls?.style.removeProperty("--note-controls-room");
  };

  wholeTabs();
  band.removeAttribute("data-fit");
  for (const step of STEPS) delete band.dataset[step];
  delete band.dataset.newAway;
  let reservedRoom = 0;
  // Asked with the ⌄ a hidden tab needs, and with the Check as wide as a run makes it, so a press
  // finds Version and Export where they stay (#3765, #4163).
  const cramped = (asRunning = true) => {
    if (runWidth > 0 && asRunning)
      controls?.style.setProperty("--note-check-reserve", `${runWidth}px`);
    else controls?.style.removeProperty("--note-check-reserve");
    reservedRoom = roomNow();
    if (shown < 0) return false;
    if (reservedRoom < least) return true;
    if (reservedRoom - SHOW_ALL_PX >= least) return false;
    return hidingIn(fitMeasured(measureStripTabs(element, tabs), was, bring, reservedRoom)) > 0;
  };
  const takes = (step: (typeof STEPS)[number]) => {
    if (step === "checkUnheld")
      return Boolean(controls?.querySelector(".note-check[data-held]:not([data-running])"));
    return step !== "checkCompact" || Boolean(check);
  };
  let short = cramped();
  let stepped = false;
  for (const step of STEPS) {
    if (!short) break;
    if (!takes(step)) continue;
    // Only a Check without room for the word it shows now gives it up.
    if (step === "checkCompact" && !checkHeld && !cramped(false)) {
      short = false;
      break;
    }
    band.dataset[step] = "";
    stepped = true;
    short = cramped();
  }
  if (!short && !checkHeld) controls?.style.removeProperty("--note-check-reserve");

  const checkRoom = () => {
    if (!check) return 0;
    const style = getComputedStyle(check);
    return Math.ceil(
      check.getBoundingClientRect().width +
        Number.parseFloat(style.marginLeft) +
        Number.parseFloat(style.marginRight),
    );
  };
  const fitWith = (taken: number) => {
    wholeTabs();
    const free = roomNow() - taken;
    let room = free;
    if (short) {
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
    let measured = measureStripTabs(element, tabs);
    let squeezed = false;
    if (shown >= 0) {
      const alone = fitMeasured(measured, 0, shown, room - END_GAP);
      if (alone.squeezed && alone.first === shown && alone.last === shown) {
        element.style.setProperty("--tab-room", `${room - END_GAP - lead}px`);
        element.dataset.squeezed = "";
        squeezed = true;
        measured = measureStripTabs(element, tabs);
      }
    }
    const result = fitMeasured(measured, was, bring, room);
    return { result, hiding: hidingIn(result), squeezed, free, taken, measured };
  };

  const fitted = () => {
    const whole = fitWith(0);
    return whole.hiding > 0 ? fitWith(SHOW_ALL_PX) : whole;
  };
  let outcome = fitted();
  const controlsRoom = Number.parseFloat(
    controls?.style.getPropertyValue("--note-controls-room") ?? "",
  );
  if (check && controlsRoom < checkRoom()) {
    band.dataset.newAway = "";
    outcome = fitted();
  }
  if (!short && !("checkCompact" in band.dataset)) {
    controls?.style.removeProperty("--note-check-reserve");
  }
  const { result, hiding } = outcome;
  if (result.run !== null) applyRun(element, result.run, result.gap);
  if (Math.abs(element.scrollLeft - result.scrollLeft) >= 0.5) {
    element.scrollLeft = result.scrollLeft;
  }
  if (hiding > 0) band.dataset.fit = "cut";
  else band.removeAttribute("data-fit");
  const cache =
    !stepped && !outcome.squeezed && !controlsEmpty
      ? {
          bandWidth: band.clientWidth,
          controlsWidth: controlsEl?.offsetWidth ?? 0,
          ghostWidth: ghostWidthOf(controlsEl),
          room: outcome.free,
          reservedRoom: reservedRoom - outcome.taken,
          run: result.run,
          gap: result.gap,
          hiding,
          measured: outcome.measured,
        }
      : null;
  return { hiding, restedAt: element.scrollLeft, first: result.first, last: result.last, cache };
}

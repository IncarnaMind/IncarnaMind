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

export interface FitCache {
  bandWidth: number;
  controlsWidth: number;
  room: number;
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
    cache.room < SHOWN_LEAST_PX + END_GAP + leadNow ||
    band.clientWidth !== cache.bandWidth
  ) {
    return null;
  }
  const controlsEmpty = controlsEl !== null && controlsEl.childElementCount === 0;
  const controlsWidth = controlsEl?.offsetWidth ?? 0;
  if (
    !(controlsWidth === cache.controlsWidth || (controlsEmpty && cache.controlsWidth > 0)) ||
    controlsEl?.querySelector(".note-check:is([data-running], [data-held])")
  ) {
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
  if (result.run !== cache.run || result.gap !== cache.gap) {
    if (result.run !== null) {
      element.style.setProperty("--tab-run", `${result.run}px`);
      element.style.setProperty("--tab-run-gap", `${result.gap}px`);
    } else {
      element.style.removeProperty("--tab-run");
      element.style.removeProperty("--tab-run-gap");
    }
    cache.run = result.run;
    cache.gap = result.gap;
  }
  if (hiding > 0) {
    if (band.dataset.fit !== "cut") band.dataset.fit = "cut";
  } else if ("fit" in band.dataset) {
    band.removeAttribute("data-fit");
  }
  const scrollChanged = Math.abs(was - result.scrollLeft) >= 0.5;
  if (scrollChanged) element.scrollLeft = result.scrollLeft;
  return {
    hiding,
    restedAt: scrollChanged ? result.scrollLeft : was,
    first: result.first,
    last: result.last,
    cache,
  };
}

/** Measures and applies the full strip fit (tight/compact/squeezed/cut steps) and returns a cacheable snapshot. */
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
  const roomNow = () =>
    element.offsetWidth + spare.offsetWidth - Math.max(0, band.scrollWidth - band.clientWidth);
  const fitMeasured = (
    measured: ReturnType<typeof measureStripTabs>,
    scrollLeft: number,
    target: number,
    room: number,
  ) =>
    fitStrip({ tabs: measured, room, endGap: END_GAP, fade: FADE_PX, scrollLeft, shown: target });

  const fitOnce = (taken: number) => {
    element.style.removeProperty("--tab-run");
    element.style.removeProperty("--tab-run-gap");
    delete element.dataset.squeezed;
    element.style.removeProperty("--tab-room");
    delete band.dataset.tight;
    delete band.dataset.checkCompact;
    delete band.dataset.checkUnheld;
    const controls = band.querySelector<HTMLElement>('[data-testid="note-controls"]');
    controls?.style.removeProperty("--note-controls-room");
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
    const least = SHOWN_LEAST_PX + END_GAP + lead;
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
    if (tight && controls?.querySelector(".note-check[data-held]:not([data-running])")) {
      band.dataset.checkUnheld = "";
      tight = short();
    }
    const check = controls?.querySelector<HTMLElement>(".note-head-badge:has(.note-check)");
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
    if (!tight && !("checkCompact" in band.dataset && checkHeld)) {
      controls?.style.removeProperty("--note-check-reserve");
    }
    const hiding = result.run === null ? 0 : tabs.length - (result.last - result.first + 1);
    return { result, hiding, tight, squeezed, free, least, measured };
  };

  let outcome = fitOnce(0);
  let finalRoom = outcome.free;
  if (outcome.hiding > 0) {
    const nextRoom = outcome.free - SHOW_ALL_PX;
    const canReuse = !outcome.tight && !outcome.squeezed && nextRoom >= outcome.least;
    const alone =
      canReuse && shown >= 0 ? fitMeasured(outcome.measured, 0, shown, nextRoom - END_GAP) : null;
    if (canReuse && !(alone?.squeezed && alone.first === shown && alone.last === shown)) {
      const result = fitMeasured(outcome.measured, was, bring, nextRoom);
      const hiding = result.run === null ? 0 : tabs.length - (result.last - result.first + 1);
      outcome = { ...outcome, result, hiding };
      finalRoom = nextRoom;
    } else {
      outcome = fitOnce(SHOW_ALL_PX);
      finalRoom = outcome.free;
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
  const cache =
    !outcome.tight && !outcome.squeezed && !controlsEmpty
      ? {
          bandWidth: band.clientWidth,
          controlsWidth: controlsEl?.offsetWidth ?? 0,
          room: finalRoom,
          run: result.run,
          gap: result.gap,
          hiding,
          measured: outcome.measured,
        }
      : null;
  return {
    hiding,
    restedAt: scrollChanged ? result.scrollLeft : was,
    first: result.first,
    last: result.last,
    cache,
  };
}

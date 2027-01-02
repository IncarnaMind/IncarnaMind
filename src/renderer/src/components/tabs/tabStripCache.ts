import { nextHeldWidth } from "../../editor/checkButtonState";
import { fitStrip } from "../../tabStripFit";

export const END_GAP = 10;
export const START_GAP = 10;
export const FADE_PX = 32;
export const SHOW_ALL_PX = 32;
export const SHOWN_LEAST_PX = 132;

export type CheckMode = "rest" | "running" | "held";

export interface MeasuredStripTab {
  left: number;
  right: number;
  name: { left: number; right: number };
}

/** The room a run will hold, rounded as the run rounds it: 1px less and the press moves Export (#5185). */
export const ghostWidthOf = (controls: HTMLElement | null) => {
  const ghost = controls?.querySelector<HTMLElement>(".note-check-ghost");
  if (!ghost) return 0;
  return nextHeldWidth(null, Number.parseFloat(getComputedStyle(ghost).width) || 0) ?? 0;
};

export const ghostWordsOf = (controls: HTMLElement | null): string =>
  controls?.querySelector<HTMLElement>(".note-check-ghost .note-check-words")?.dataset.words ?? "";

export const checkModeOf = (controls: HTMLElement | null): CheckMode => {
  if (!controls) return "rest";
  if (controls.querySelector(".note-check[data-running]")) return "running";
  if (controls.querySelector(".note-check[data-held]")) return "held";
  return "rest";
};

export function applyRun(element: HTMLElement, run: number | null, gap: number): void {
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
  ghostWords: string;
  checkMode: CheckMode;
  stepped: boolean;
  squeezed: boolean;
  shown: number;
  scrollLeft: number;
  first: number;
  last: number;
  room: number;
  reservedRoom: number;
  run: number | null;
  gap: number;
  hiding: number;
  measured: MeasuredStripTab[];
}

export interface FitOutcome {
  hiding: number;
  restedAt: number;
  first: number;
  last: number;
  cache: FitCache | null;
}

/**
 * Reuses the last strip measurement on a tab switch or in-place progress tick when neither the
 * strip width nor the Note controls width changed, avoiding DOM attribute resets and per-tab Range
 * measurements (#3188).
 */
export function tryCachedStripFit(
  cache: FitCache | null,
  element: HTMLElement,
  band: HTMLElement,
  controlsEl: HTMLElement | null,
  tabs: readonly HTMLElement[],
  shown: number,
  leadNow: number,
  was: number,
  bring: number,
): FitOutcome | null {
  if (!cache || tabs.length !== cache.measured.length || band.clientWidth !== cache.bandWidth) {
    return null;
  }
  const controlsEmpty = controlsEl !== null && controlsEl.childElementCount === 0;
  const controlsWidth = controlsEl?.offsetWidth ?? 0;
  const ghostWords = ghostWordsOf(controlsEl);
  const checkMode = checkModeOf(controlsEl);
  const sameGhost =
    ghostWords === cache.ghostWords || ghostWidthOf(controlsEl) === cache.ghostWidth;
  const sameControls =
    (controlsWidth === cache.controlsWidth && sameGhost) ||
    (controlsEmpty && cache.controlsWidth > 0);
  if (!sameControls) return null;
  if (
    checkMode === cache.checkMode &&
    shown === cache.shown &&
    Math.abs(was - cache.scrollLeft) < 0.5 &&
    (bring < 0 || (bring >= cache.first && bring <= cache.last))
  ) {
    return {
      hiding: cache.hiding,
      restedAt: cache.scrollLeft,
      first: cache.first,
      last: cache.last,
      cache,
    };
  }
  if (
    cache.stepped ||
    cache.squeezed ||
    checkMode !== "rest" ||
    cache.checkMode !== "rest" ||
    cache.reservedRoom < SHOWN_LEAST_PX + END_GAP + leadNow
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
  const restedAt = scrollChanged ? element.scrollLeft : currentScroll;
  cache.shown = shown;
  cache.scrollLeft = restedAt;
  cache.first = result.first;
  cache.last = result.last;
  cache.hiding = hiding;
  return {
    hiding,
    restedAt,
    first: result.first,
    last: result.last,
    cache,
  };
}

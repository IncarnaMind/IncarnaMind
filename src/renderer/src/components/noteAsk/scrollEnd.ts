import { type RefObject, useState } from "react";
import { useMeasured } from "./OwnAskWhole";

/**
 * Scroll-end detection with fractional-zoom tolerance for `OwnAsk` cards.
 *
 * At fractional zoom (125%, 150%) or fractional CSS heights, `scrollHeight` and `clientHeight`
 * round to integer CSS pixels while `scrollTop` clamps to physical pixels, leaving up to
 * `1 + 1 / devicePixelRatio` px of rounding gap at the real bottom.
 */
export type ScrollBox = Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">;

export function scrollEndSlack(
  dpr = typeof window !== "undefined" ? window.devicePixelRatio : 1,
): number {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  if (Number.isInteger(scale)) return 1;
  return 1 + 1 / scale + 0.05;
}

export function overflowsVertically(
  element: Pick<HTMLElement, "clientHeight" | "scrollHeight">,
): boolean {
  return element.scrollHeight - element.clientHeight > scrollEndSlack();
}

export function hasMoreBelow(element: ScrollBox): boolean {
  return element.scrollHeight - (element.scrollTop + element.clientHeight) > scrollEndSlack();
}

export function isAtScrollEnd(element: ScrollBox): boolean {
  return !hasMoreBelow(element);
}

export function wasPinnedAtEnd(
  read: boolean,
  box: ScrollBox | null,
  nextRoom: number | null,
  prevRoom: number | null,
): boolean {
  return (
    read &&
    box !== null &&
    box.scrollTop > 0 &&
    isAtScrollEnd(box) &&
    nextRoom !== null &&
    prevRoom !== null &&
    nextRoom < prevRoom
  );
}

export function pinScrollToEnd(box: HTMLElement | null, onSettled: () => void): void {
  if (!box || !overflowsVertically(box)) return;
  box.scrollTop = box.scrollHeight;
  onSettled();
}

/**
 * Which edges of a scroll box have more past them, a scroll away (#3942): `measure` again as it
 * scrolls.
 */
export function useCut(box: RefObject<HTMLElement | null>, key: string) {
  const [cut, setCut] = useState({ above: false, below: false });
  const measure = () => {
    const element = box.current;
    if (!element) return;
    const above = element.scrollTop > 1;
    const below = hasMoreBelow(element);
    setCut((was) => (was.above === above && was.below === below ? was : { above, below }));
  };
  useMeasured(box, measure, key);
  return { ...cut, measure };
}

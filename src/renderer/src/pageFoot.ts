import { type RefObject, useLayoutEffect, useState } from "react";

/** Marks a tab or viewer's bottom foot bar so floating toasts and pills always stand above it (#4853). */
export const PAGE_FOOT_SELECTOR = "[data-page-foot], [data-deck-ask-foot]";

const visibleFootOverlap = (
  foot: HTMLElement,
  horizontal: { left: number; right: number },
): boolean => {
  const children = Array.from(foot.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement,
  );
  if (children.length === 0) {
    const rect = foot.getBoundingClientRect();
    return rect.height > 0 && rect.left < horizontal.right && horizontal.left < rect.right;
  }
  return children.some((child) => {
    const rect = child.getBoundingClientRect();
    return (
      rect.height > 0 &&
      rect.width > 0 &&
      rect.left < horizontal.right &&
      horizontal.left < rect.right
    );
  });
};

/**
 * Pixels from `container`'s bottom edge to the top of the highest visible page foot inside it.
 * When `horizontal` is given, only feet whose visible content overlaps that x-range count.
 */
export function footClearanceIn(
  container: HTMLElement,
  horizontal?: { left: number; right: number },
): number {
  const containerBottom = container.getBoundingClientRect().bottom;
  let clearance = 0;
  for (const foot of container.querySelectorAll<HTMLElement>(PAGE_FOOT_SELECTOR)) {
    const rect = foot.getBoundingClientRect();
    if (rect.height <= 0 || rect.width <= 0) continue;
    if (horizontal && !visibleFootOverlap(foot, horizontal)) continue;
    clearance = Math.max(clearance, Math.ceil(containerBottom - rect.top));
  }
  return clearance;
}

/** Live clearance above any visible page foot inside `anchor`'s containing block. */
export function usePageFootClearance(
  anchor: RefObject<HTMLElement | null>,
  enabled: boolean,
): number {
  const [clearance, setClearance] = useState(0);
  useLayoutEffect(() => {
    const container = anchor.current?.parentElement;
    if (!enabled || !container) {
      setClearance(0);
      return;
    }
    const observed = new Set<Element>();
    const resized =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => setClearance(footClearanceIn(container)));
    const syncObserved = () => {
      if (resized) {
        for (const foot of container.querySelectorAll(PAGE_FOOT_SELECTOR)) {
          if (!observed.has(foot)) {
            observed.add(foot);
            resized.observe(foot);
          }
        }
      }
      setClearance(footClearanceIn(container));
    };
    resized?.observe(container);
    syncObserved();
    const mutated =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(syncObserved);
    mutated?.observe(container, { childList: true, subtree: true, attributes: true });
    return () => {
      resized?.disconnect();
      mutated?.disconnect();
    };
  }, [anchor, enabled]);
  return clearance;
}

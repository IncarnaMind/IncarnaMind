import { type RefObject, useLayoutEffect, useState } from "react";
import { pillClearance, useUndoPillBands } from "./undoPill";

/** Marks a tab or viewer's bottom foot bar so floating toasts and pills always stand above it (#4853). */
export const PAGE_FOOT_SELECTOR = "[data-page-foot], [data-deck-ask-foot]";

/** Content subtrees where typing and list edits happen: never observed for foot changes (#4863). */
const SKIP_SUBTREE_SELECTOR =
  ".mind-scroller, .ProseMirror, [contenteditable], .review-slot, [data-testid='all-page'], .viewer-backdrop, .viewer-grid-scroll";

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

/** Clamps a floating bar's `bottom` offset so a tall foot never pushes it past `container`'s top. */
export function clampedFootBottom(
  clearance: number,
  gap: number,
  containerHeight: number,
  floatingHeight: number,
): number {
  if (clearance <= 0) return 0;
  const wanted = clearance + gap;
  if (containerHeight <= 0) return wanted;
  const ceiling = Math.max(gap, Math.floor(containerHeight - floatingHeight - gap));
  return Math.min(wanted, ceiling);
}

/**
 * Walks only the structural shell of `container` (stopping before editor/scroller subtrees) to
 * collect the feet and the ancestor elements above them so typing, pastes and list changes inside
 * a Note never trigger a MutationObserver or layout measurement (#4863).
 */
function collectFootShell(
  container: HTMLElement,
  keptParents: Set<HTMLElement>,
): { feet: Set<HTMLElement>; ancestors: Set<HTMLElement> } {
  const feet = new Set<HTMLElement>();
  const ancestors = new Set<HTMLElement>([container]);

  const walk = (node: HTMLElement) => {
    for (const child of Array.from(node.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.matches(PAGE_FOOT_SELECTOR)) {
        feet.add(child);
        for (
          let up: HTMLElement | null = child.parentElement;
          up && up !== container;
          up = up.parentElement
        ) {
          ancestors.add(up);
          keptParents.add(up);
        }
        continue;
      }
      if (child.matches(SKIP_SUBTREE_SELECTOR)) continue;
      ancestors.add(child);
      walk(child);
    }
  };
  walk(container);

  // Drop parents of tabs that closed; keep connected parents whose foot went away so a returning foot is seen.
  for (const parent of [...keptParents]) {
    if (!parent.isConnected || !container.contains(parent)) keptParents.delete(parent);
    else ancestors.add(parent);
  }
  return { feet, ancestors };
}

/**
 * Watches only page feet and their structural shell ancestors inside `container`, unobserving
 * closed tabs and removed feet automatically (#4863).
 */
export function watchPageFeet(
  container: HTMLElement,
  onMeasure: () => void,
  extraResizeTargets: () => readonly Element[] = () => [],
): () => void {
  const observedResize = new Set<Element>();
  const keptParents = new Set<HTMLElement>();
  let observedMutateKey = "";
  const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onMeasure);
  const mutated =
    typeof MutationObserver === "undefined" ? null : new MutationObserver(() => sync());

  const sync = () => {
    const { feet, ancestors } = collectFootShell(container, keptParents);
    if (resized) {
      const nextResize = new Set<Element>([container, ...extraResizeTargets(), ...feet]);
      for (const el of [...observedResize]) {
        if (!nextResize.has(el) || !el.isConnected) {
          resized.unobserve(el);
          observedResize.delete(el);
        }
      }
      for (const el of nextResize) {
        if (el.isConnected && !observedResize.has(el)) {
          resized.observe(el);
          observedResize.add(el);
        }
      }
    }
    if (mutated) {
      // Re-attach only when the watched shell set changes (e.g. a foot/tab mounted or closed).
      const nextAncestors = [...ancestors].filter((el) => el.isConnected);
      const nextFeet = [...feet].filter((el) => el.isConnected);
      const nextAttrAncestors = new Set<Element>(
        nextAncestors.filter((el) => el === container || keptParents.has(el)),
      );
      const key = `${nextAncestors.length}:${nextFeet.length}:${nextAttrAncestors.size}`;
      const needsReattach =
        observedMutateKey === "" ||
        key !== observedMutateKey ||
        nextAncestors.some((el) => !watchedSet.has(el)) ||
        nextFeet.some((el) => !watchedFeet.has(el)) ||
        [...nextAttrAncestors].some((el) => !watchedAttrAncestors.has(el));
      if (needsReattach) {
        mutated.disconnect();
        watchedSet.clear();
        watchedFeet.clear();
        watchedAttrAncestors.clear();
        for (const el of nextAncestors) {
          const watchAttrs = nextAttrAncestors.has(el);
          mutated.observe(
            el,
            watchAttrs
              ? { childList: true, attributes: true, attributeFilter: ["hidden", "style", "class"] }
              : { childList: true },
          );
          watchedSet.add(el);
          if (watchAttrs) watchedAttrAncestors.add(el);
        }
        for (const foot of nextFeet) {
          mutated.observe(foot, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["hidden", "style", "class"],
          });
          watchedFeet.add(foot);
        }
        observedMutateKey = key;
      }
    }
    onMeasure();
  };

  const watchedSet = new Set<Element>();
  const watchedFeet = new Set<Element>();
  const watchedAttrAncestors = new Set<Element>();
  sync();
  return () => {
    resized?.disconnect();
    mutated?.disconnect();
    observedResize.clear();
    watchedSet.clear();
    watchedFeet.clear();
    watchedAttrAncestors.clear();
    keptParents.clear();
  };
}

/** `el`'s left in the card as laid out: a slide's transform must not count. */
function leftInCard(el: HTMLElement): number {
  let left = 0;
  let at: Element | null = el;
  while (at instanceof HTMLElement && !at.classList.contains("app-card")) {
    left += at.offsetLeft;
    at = at.offsetParent;
  }
  return left;
}

/**
 * Live clamped `bottom` offset (px, or 0 when neither is there) that keeps a message above any
 * visible page foot and above the undo pill where the two would meet.
 */
export function useMessageClearance(
  anchor: RefObject<HTMLElement | null>,
  enabled: boolean,
  gap = 12,
): number {
  const [bottom, setBottom] = useState(0);
  const pill = useUndoPillBands((state) => state.pill);
  useLayoutEffect(() => {
    const floating = anchor.current;
    const container = floating?.parentElement;
    if (!enabled || !floating || !container) {
      setBottom(0);
      return;
    }
    const measure = () => {
      const box = container.getBoundingClientRect();
      const message = floating.firstElementChild;
      const card = container.closest(".app-card");
      let clearance = footClearanceIn(container);
      if (pill && card && message instanceof HTMLElement) {
        const left = leftInCard(message);
        const above = pillClearance(pill, { left, right: left + message.offsetWidth });
        clearance = Math.max(clearance, above - (card.getBoundingClientRect().bottom - box.bottom));
      }
      const next = clampedFootBottom(
        clearance,
        gap,
        box.height,
        floating.getBoundingClientRect().height,
      );
      setBottom((current) => (current === next ? current : next));
    };
    return watchPageFeet(container, measure, () => [floating, ...floating.children]);
  }, [anchor, enabled, gap, pill]);
  return bottom;
}

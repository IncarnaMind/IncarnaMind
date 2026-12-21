import { type RefObject, useEffect, useRef } from "react";

/**
 * Tracks a folded Note box's height passively via ResizeObserver so expanding upward holds its
 * slot height without forcing synchronous layout on every render (#1741).
 */
export function useFoldedHeight(
  foot: RefObject<HTMLDivElement | null>,
  floating: boolean,
): RefObject<number | null> {
  const folded = useRef<number | null>(null);
  useEffect(() => {
    const el = foot.current;
    if (floating || !el) return;
    if (typeof ResizeObserver !== "function") {
      folded.current = el.offsetHeight;
      return;
    }
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0]?.blockSize;
      folded.current = box !== undefined ? Math.round(box) : el.offsetHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [foot, floating]);
  return folded;
}

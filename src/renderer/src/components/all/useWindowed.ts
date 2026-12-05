import { type RefObject, useLayoutEffect, useState } from "react";

export interface Windowed {
  /** The first and one past the last line drawn. */
  from: number;
  to: number;
  /** How many items share a line: the grid's columns, 1 in the list. */
  columns: number;
}

/** Lines drawn above and below the scroller's view, so a quick scroll never shows a gap. */
const MARGIN = 4;

/**
 * Which lines of a long list or grid to draw: those in the scroller's view, and a few more.
 * Each line is `lineHeight` tall; a grid lays out as many columns of at least `minWidth` (with
 * `gap` between) as its width fits. A Library of thousands draws a screenful (#4169).
 */
export function useWindowed(
  scroller: RefObject<HTMLElement | null>,
  body: RefObject<HTMLElement | null>,
  lines: (columns: number) => number,
  lineHeight: number,
  grid: { minWidth: number; gap: number } | null,
): Windowed {
  const [shown, setShown] = useState<Windowed>({ from: 0, to: 0, columns: 1 });
  useLayoutEffect(() => {
    const scrolling = scroller.current;
    const inner = body.current;
    if (!scrolling || !inner) return;
    const measure = () => {
      const width = inner.clientWidth;
      const columns = grid
        ? Math.max(1, Math.floor((width + grid.gap) / (grid.minWidth + grid.gap)))
        : 1;
      const top = Math.max(0, scrolling.scrollTop - inner.offsetTop);
      const count = lines(columns);
      const from = Math.max(0, Math.floor(top / lineHeight) - MARGIN);
      const to = Math.min(count, Math.ceil((top + scrolling.clientHeight) / lineHeight) + MARGIN);
      setShown((was) =>
        was.from === from && was.to === to && was.columns === columns ? was : { from, to, columns },
      );
    };
    measure();
    scrolling.addEventListener("scroll", measure, { passive: true });
    const resized = new ResizeObserver(measure);
    resized.observe(scrolling);
    resized.observe(inner);
    return () => {
      scrolling.removeEventListener("scroll", measure);
      resized.disconnect();
    };
  }, [scroller, body, lines, lineHeight, grid]);
  return shown;
}

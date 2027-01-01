import { type RefObject, useRef, useState } from "react";
import { scrollToElement } from "./viewScroll";

/** How far below the view's top a heading is still the one being read, in CSS pixels. */
const READING_LINE = 48;

/** The outline's entry for the heading in view, of `headings` by their keys, in order. */
export function useHeadingInView(
  scroller: RefObject<HTMLElement | null>,
  headings: () => Iterable<readonly [key: number, element: Element]>,
) {
  const [current, setCurrent] = useState<number | null>(null);
  // A heading gone to near the end can't reach the top: it stays current until the view moves on.
  const wentTo = useRef<number | null>(null);
  return {
    current,
    setCurrent,
    goTo(heading: number, offset: number) {
      const container = scroller.current;
      const element = [...headings()].find(([key]) => key === heading)?.[1];
      if (!container || !element) return;
      scrollToElement(container, element, offset);
      wentTo.current = container.scrollTop;
      setCurrent(heading);
    },
    onScroll() {
      const container = scroller.current;
      if (!container || container.scrollTop === wentTo.current) return;
      wentTo.current = null;
      const line = container.getBoundingClientRect().top + READING_LINE;
      let inView: number | null = null;
      for (const [key, element] of headings()) {
        if (element.getBoundingClientRect().top <= line) inView = key;
      }
      setCurrent(inView);
    },
  };
}

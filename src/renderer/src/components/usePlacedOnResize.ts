import { useEffect, useRef } from "react";

/** What the window's new size moves, such as a row of buttons that folds, has settled by then. */
const SETTLED_MS = 150;

/** Places what is open again as the window changes size, so none of it is left outside. */
export function usePlacedOnResize(open: boolean, place: () => void): void {
  const placing = useRef(place);
  placing.current = place;
  useEffect(() => {
    if (!open) return;
    let settled = 0;
    const onResize = () => {
      placing.current();
      window.clearTimeout(settled);
      settled = window.setTimeout(() => placing.current(), SETTLED_MS);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(settled);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);
}

import { type RefObject, useEffect } from "react";

/** Esc closes what is `open` when nothing has the focus: it went with a menu that closed (#5175). */
export function useLostEscape(open: RefObject<boolean>, close: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !open.current) return;
      if (document.activeElement !== document.body) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);
}

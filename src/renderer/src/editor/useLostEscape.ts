import { type RefObject, useEffect } from "react";

/**
 * Esc closes what is `open` even after focus left it (to body or another control), unless an
 * inner popover/submenu handled Esc first or a modal dialog is open on top.
 */
export function useLostEscape(open: RefObject<boolean>, close: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !open.current) {
        return;
      }
      if (document.querySelector("dialog[open]") !== null) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);
}

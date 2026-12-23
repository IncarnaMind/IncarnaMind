import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

const isDisabled = (element: Element) => element instanceof HTMLButtonElement && element.disabled;

/**
 * Keeps the focus among the controls in `row` as they change: when the one that has it goes away,
 * `take` puts it on another, and when it was only disabled for a moment it gets it back. A focus
 * the User moved somewhere else stays there.
 */
export function useFocusKept(row: RefObject<HTMLElement | null>, take: () => void): void {
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onFocus = ({ target }: FocusEvent) => {
      last.current = target instanceof HTMLElement && row.current?.contains(target) ? target : null;
    };
    const onBlur = ({ target }: FocusEvent) => {
      // A control that is removed blurs too, still in the page until the change is done.
      queueMicrotask(() => {
        if (last.current !== target || document.activeElement === target) return;
        if (last.current?.isConnected && !isDisabled(last.current)) last.current = null;
      });
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    return () => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
    };
  }, [row]);
  useLayoutEffect(() => {
    const had = last.current;
    if (!had || document.activeElement !== document.body) return;
    if (!had.isConnected) {
      last.current = null;
      take();
    } else if (!isDisabled(had)) had.focus();
  });
}

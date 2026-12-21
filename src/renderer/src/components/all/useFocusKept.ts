import { useEffect, useLayoutEffect, useRef } from "react";
import type { AllItem } from "../../allItems";

export const openerOf = (root: ParentNode | null, key: string) =>
  root?.querySelector<HTMLElement>(`[data-item="${CSS.escape(key)}"] [data-all-open]`) ?? null;

/**
 * The focus in an item, its ⋯ button or its menu is the item's: when the item goes, deleted from
 * its menu or by ⌘⌫, the focus goes on to the next item shown (the one before it at the end), or
 * to All's filter with none left, never to the page's body (#1311).
 */
export function useFocusKept(shown: readonly AllItem[], scroller: HTMLElement | null): void {
  const held = useRef<string | null>(null);
  const before = useRef(shown);
  const frame = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  useEffect(() => {
    if (!scroller) return;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const inside = target !== null && scroller.contains(target);
      held.current = inside
        ? (target.closest<HTMLElement>("[data-item]")?.dataset.item ?? null)
        : null;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [scroller]);

  useLayoutEffect(() => {
    const was = before.current;
    before.current = shown;
    const key = held.current;
    if (key === null || shown.some((each) => each.key === key)) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const at = was.findIndex((each) => each.key === key);
    if (at < 0) return;
    const left = new Set(shown.map((each) => each.key));
    const next =
      was.slice(at + 1).find((each) => left.has(each.key)) ??
      was
        .slice(0, at)
        .reverse()
        .find((each) => left.has(each.key));
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    // Once its line is drawn: the item after a deleted one can be made on the next frame.
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const current = document.activeElement;
      if (current !== null && current !== document.body) return;
      const target = next
        ? openerOf(scroller, next.key)
        : (scroller
            ?.closest("main")
            ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null);
      target?.focus();
    });
  }, [shown, scroller]);
}

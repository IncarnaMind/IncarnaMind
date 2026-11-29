import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * Approach band above the upward panel's top row: matches the largest single growth jump measured
 * during a Word file hand-over (82 px when the saved-file card and next step render, #3795), so a
 * pointer descending from the Note onto the header cannot be overtaken by an arriving step or card.
 */
export const APPROACH_BAND_PX = 82;

export interface HoldSignals {
  pointerNear: boolean;
  menuOpen: boolean;
  headFocused: boolean;
}

export interface PanelBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Whether `point` lies over `panel` or in the `bandPx` approach band above its top row. */
export function isPointerNearPanel(
  point: { x: number; y: number } | null,
  panel: PanelBounds | null,
  bandPx = APPROACH_BAND_PX,
): boolean {
  if (!point || !panel) return false;
  return (
    point.x >= panel.left &&
    point.x <= panel.right &&
    point.y >= panel.top - bandPx &&
    point.y <= panel.bottom
  );
}

/** Whether the upward panel holds its current body height (#3795). */
export const shouldHoldUpwardHeight = (signals: HoldSignals): boolean =>
  signals.pointerNear || signals.menuOpen || signals.headFocused;

/**
 * Holds the upward conversation body at its current height while the pointer is over the panel (or
 * in the approach band above its top row), while the top row's menu or History popover is open, or
 * while keyboard focus is in the top row (#3795). Releasing lets the body grow naturally to content.
 */
export function useHeldUpwardHeight(
  active: boolean,
  panelRef: RefObject<HTMLDivElement | null>,
): { heldHeight: number | null; setMenuOpen: (open: boolean) => void } {
  const [heldHeight, setHeldHeight] = useState<number | null>(null);
  const heldRef = useRef<number | null>(null);
  const signalsRef = useRef<HoldSignals>({
    pointerNear: false,
    menuOpen: false,
    headFocused: false,
  });

  const sync = useCallback(() => {
    const panel = panelRef.current;
    if (!active || !panel) {
      if (heldRef.current !== null) {
        heldRef.current = null;
        setHeldHeight(null);
      }
      return;
    }
    if (shouldHoldUpwardHeight(signalsRef.current)) {
      if (heldRef.current === null) {
        const body = panel.querySelector<HTMLElement>('[data-testid="note-conversation-body"]');
        const height = body?.offsetHeight ?? 0;
        if (height > 0) {
          heldRef.current = height;
          setHeldHeight(height);
        }
      }
    } else if (heldRef.current !== null) {
      heldRef.current = null;
      setHeldHeight(null);
    }
  }, [active, panelRef]);

  useLayoutEffect(() => {
    if (!active) {
      signalsRef.current = { pointerNear: false, menuOpen: false, headFocused: false };
      if (heldRef.current !== null) {
        heldRef.current = null;
        setHeldHeight(null);
      }
      return;
    }
    const panel = panelRef.current;
    if (!panel) return;
    const headOf = () => panel.querySelector('[data-testid="note-ask-panel-head"]');
    signalsRef.current.pointerNear = false;
    signalsRef.current.headFocused = Boolean(
      document.activeElement instanceof Node && headOf()?.contains(document.activeElement),
    );
    sync();

    const onPointer = (event: PointerEvent) => {
      const near = isPointerNearPanel(
        { x: event.clientX, y: event.clientY },
        panel.getBoundingClientRect(),
      );
      if (near === signalsRef.current.pointerNear) return;
      signalsRef.current.pointerNear = near;
      sync();
    };
    const onPointerLeave = () => {
      if (!signalsRef.current.pointerNear) return;
      signalsRef.current.pointerNear = false;
      sync();
    };
    const onFocusIn = (event: FocusEvent) => {
      const focused = Boolean(event.target instanceof Node && headOf()?.contains(event.target));
      if (focused === signalsRef.current.headFocused) return;
      signalsRef.current.headFocused = focused;
      sync();
    };
    const onFocusOut = (event: FocusEvent) => {
      const focused = Boolean(
        event.relatedTarget instanceof Node && headOf()?.contains(event.relatedTarget),
      );
      if (focused === signalsRef.current.headFocused) return;
      signalsRef.current.headFocused = focused;
      sync();
    };

    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { capture: true, passive: true });
    document.documentElement?.addEventListener("pointerleave", onPointerLeave);
    panel.addEventListener("focusin", onFocusIn);
    panel.addEventListener("focusout", onFocusOut);
    return () => {
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer, { capture: true });
      document.documentElement?.removeEventListener("pointerleave", onPointerLeave);
      panel.removeEventListener("focusin", onFocusIn);
      panel.removeEventListener("focusout", onFocusOut);
    };
  }, [active, panelRef, sync]);

  const setMenuOpen = useCallback(
    (open: boolean) => {
      if (signalsRef.current.menuOpen === open) return;
      signalsRef.current.menuOpen = open;
      sync();
    },
    [sync],
  );

  return { heldHeight, setMenuOpen };
}

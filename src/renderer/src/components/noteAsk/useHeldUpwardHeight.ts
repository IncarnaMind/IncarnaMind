import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * Approach band above the upward panel's top row: matches the largest single growth jump measured
 * during a Word file hand-over (82 px when the saved-file card and next step render, #3795), so a
 * pointer descending from the Note onto the top row cannot be overtaken by an arriving step or card.
 */
export const APPROACH_BAND_PX = 82;

/**
 * How long a pointer hold lasts after the last move inside the body or approach band (#3795): long
 * enough to bridge pointer settle and the ~125 ms move-to-click gap seen in traces, short enough
 * that a pointer left parked over the body releases so the conversation grows naturally.
 */
export const POINTER_REST_MS = 500;

export interface HoldSignals {
  pointerOnHead: boolean;
  pointerMovingNear: boolean;
  menuOpen: boolean;
  headFocused: boolean;
}

export interface PanelBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Whether `point` lies inside `bounds`. */
export function isPointerOnHead(
  point: { x: number; y: number } | null,
  head: PanelBounds | null,
): boolean {
  if (!point || !head) return false;
  return (
    point.x >= head.left && point.x <= head.right && point.y >= head.top && point.y <= head.bottom
  );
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
  signals.pointerOnHead || signals.pointerMovingNear || signals.menuOpen || signals.headFocused;

/**
 * Holds the upward conversation body at its current height while the pointer rests on the top row,
 * while the pointer moves over the panel or its top approach band (plus `POINTER_REST_MS` after the
 * last move), while the top row's menu or History popover is open, or while keyboard focus is in
 * the top row (#3795). Releasing lets the body grow naturally to content.
 */
export function useHeldUpwardHeight(
  active: boolean,
  panelRef: RefObject<HTMLDivElement | null>,
): { heldHeight: number | null; setMenuOpen: (open: boolean) => void } {
  const [heldHeight, setHeldHeight] = useState<number | null>(null);
  const heldRef = useRef<number | null>(null);
  const restTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signalsRef = useRef<HoldSignals>({
    pointerOnHead: false,
    pointerMovingNear: false,
    menuOpen: false,
    headFocused: false,
  });

  const clearRestTimer = useCallback(() => {
    if (restTimerRef.current !== null) {
      clearTimeout(restTimerRef.current);
      restTimerRef.current = null;
    }
  }, []);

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
      clearRestTimer();
      signalsRef.current = {
        pointerOnHead: false,
        pointerMovingNear: false,
        menuOpen: false,
        headFocused: false,
      };
      if (heldRef.current !== null) {
        heldRef.current = null;
        setHeldHeight(null);
      }
      return;
    }
    const panel = panelRef.current;
    if (!panel) return;
    const headOf = () => panel.querySelector<HTMLElement>('[data-testid="note-ask-panel-head"]');
    signalsRef.current.pointerOnHead = false;
    signalsRef.current.pointerMovingNear = false;
    signalsRef.current.headFocused = Boolean(
      document.activeElement instanceof Node && headOf()?.contains(document.activeElement),
    );
    sync();

    const onPointer = (event: PointerEvent) => {
      const point = { x: event.clientX, y: event.clientY };
      const head = headOf();
      const onHead = isPointerOnHead(point, head ? head.getBoundingClientRect() : null);
      const near = onHead || isPointerNearPanel(point, panel.getBoundingClientRect());
      signalsRef.current.pointerOnHead = onHead;
      if (onHead) {
        clearRestTimer();
        signalsRef.current.pointerMovingNear = false;
      } else if (near) {
        signalsRef.current.pointerMovingNear = true;
        clearRestTimer();
        restTimerRef.current = setTimeout(() => {
          restTimerRef.current = null;
          signalsRef.current.pointerMovingNear = false;
          sync();
        }, POINTER_REST_MS);
      } else {
        clearRestTimer();
        signalsRef.current.pointerMovingNear = false;
      }
      sync();
    };
    const onPointerLeave = () => {
      clearRestTimer();
      if (!signalsRef.current.pointerOnHead && !signalsRef.current.pointerMovingNear) return;
      signalsRef.current.pointerOnHead = false;
      signalsRef.current.pointerMovingNear = false;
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
      clearRestTimer();
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer, { capture: true });
      document.documentElement?.removeEventListener("pointerleave", onPointerLeave);
      panel.removeEventListener("focusin", onFocusIn);
      panel.removeEventListener("focusout", onFocusOut);
    };
  }, [active, panelRef, clearRestTimer, sync]);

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

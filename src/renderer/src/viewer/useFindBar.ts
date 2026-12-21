import {
  createElement,
  type RefObject,
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from "react";
import { useViewerHandle } from "../commands/handles";
import { PdfFindBar } from "./PdfFindBar";

/** Moves `delta` steps from `start` around `total` matches, wrapping cleanly; -1 when empty. */
export function stepMatch(start: number, delta: number, total: number): number {
  if (total <= 0) return -1;
  const base = Math.min(Math.max(start, 0), total - 1);
  return (((base + delta) % total) + total) % total;
}

/**
 * Holds steps (Enter, Shift+Enter, arrows) pressed while Find has not yet caught up with the
 * typed query, so they apply right after the new query sets its first place instead of stepping
 * an older query or being discarded.
 */
export function useFindSteps() {
  const wanted = useRef("");
  const settled = useRef<string | null>(null);
  const pending = useRef(0);

  const expect = useCallback((query: string) => {
    wanted.current = query;
    pending.current = 0;
  }, []);

  const reset = useCallback(() => {
    settled.current = null;
    pending.current = 0;
  }, []);

  const unsettled = useCallback(() => {
    settled.current = null;
  }, []);

  /**
   * Records a step for the typed query if results for it have not settled yet, returning true
   * when held so the caller skips stepping stale matches.
   */
  const holdIfBehind = useCallback((delta: 1 | -1): boolean => {
    if (wanted.current.trim() === "") return true;
    if (settled.current === wanted.current) return false;
    pending.current += delta;
    return true;
  }, []);

  /**
   * Marks `query` as settled and returns any held steps once `query` matches the latest typed
   * query (leaving steps held while an intermediate deferred query commits).
   */
  const settle = useCallback((query: string): number => {
    settled.current = query;
    if (query !== wanted.current) return 0;
    const steps = pending.current;
    pending.current = 0;
    return steps;
  }, []);

  return useMemo(
    () => ({ expect, reset, unsettled, holdIfBehind, settle }),
    [expect, reset, unsettled, holdIfBehind, settle],
  );
}

/**
 * The find bar a viewer shows (#1464): ⌘F, ⌘K and the toolbar open it, Esc closes it and gives
 * the focus back where it was. `navSeq` changes each time the view should bring the current match
 * into view: at opening, at a step and at a new query.
 */
export function useFindBar({
  tabId,
  active = true,
  focusAfter,
}: {
  tabId?: string | null;
  /** False while the viewer shows no words of its own: ⌘F is left to what it shows instead. */
  active?: boolean;
  /** Focused at closing when the element that had the focus at opening is gone. */
  focusAfter: RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focusRequest, setFocusRequest] = useState(0);
  const [navSeq, setNavSeq] = useState(0);
  const searched = useDeferredValue(query);
  const returnFocus = useRef<HTMLElement | null>(null);
  const navigate = useCallback(() => setNavSeq((count) => count + 1), []);
  const steps = useFindSteps();

  const onQueryChange = useCallback(
    (next: string) => {
      steps.expect(next);
      setQuery(next);
    },
    [steps],
  );

  const openFind = useCallback(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !focused.closest(".find-bar")) {
      returnFocus.current = focused;
    }
    setOpen(true);
    setFocusRequest((count) => count + 1);
    navigate();
  }, [navigate]);

  const closeFind = useCallback(() => {
    steps.reset();
    setOpen(false);
    const back = returnFocus.current;
    returnFocus.current = null;
    requestAnimationFrame(() => {
      if (back?.isConnected) back.focus({ preventScroll: true });
      else focusAfter.current?.focus({ preventScroll: true });
    });
  }, [focusAfter, steps]);

  const handle = useMemo(() => ({ open: openFind }), [openFind]);
  useViewerHandle("find", active ? handle : null, tabId);

  return {
    open,
    query,
    /** The query the matches are for: it lags the field while the User types fast. */
    searched,
    navSeq,
    navigate,
    steps,
    toggle: () => (open ? closeFind() : openFind()),
    /** The bar, while it is open: drawn at the top of the pane, under the quote steps' line. */
    bar: (
      count: number,
      current: number,
      onStep: (delta: 1 | -1) => void,
      searching = query !== searched,
    ) =>
      open
        ? createElement(PdfFindBar, {
            testIdPrefix: "viewer-find",
            tabId,
            query,
            count,
            current,
            searching,
            focusRequest,
            onQueryChange,
            onStep,
            onClose: closeFind,
          })
        : null,
  };
}

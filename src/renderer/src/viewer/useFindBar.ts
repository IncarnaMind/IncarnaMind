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
    setOpen(false);
    const back = returnFocus.current;
    returnFocus.current = null;
    requestAnimationFrame(() => {
      if (back?.isConnected) back.focus({ preventScroll: true });
      else focusAfter.current?.focus({ preventScroll: true });
    });
  }, [focusAfter]);

  const handle = useMemo(() => ({ open: openFind }), [openFind]);
  useViewerHandle("find", active ? handle : null, tabId);

  return {
    open,
    query,
    /** The query the matches are for: it lags the field while the User types fast. */
    searched,
    navSeq,
    navigate,
    toggle: () => (open ? closeFind() : openFind()),
    /** The bar, while it is open: drawn at the top of the pane, under the quote steps' line. */
    bar: (count: number, current: number, onStep: (delta: 1 | -1) => void) =>
      open
        ? createElement(PdfFindBar, {
            testIdPrefix: "viewer-find",
            tabId,
            query,
            count,
            current,
            searching: query !== searched,
            focusRequest,
            onQueryChange: setQuery,
            onStep,
            onClose: closeFind,
          })
        : null,
  };
}

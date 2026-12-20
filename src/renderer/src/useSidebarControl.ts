import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { files } from "./core";
import { useAppStore } from "./store";

/**
 * Hiding and showing the sidebar (#219, per window in #3937): ⌘\ (Ctrl+\) and View > Hide Sidebar
 * (the "sidebar.toggle" command; the menu's label follows), the title bar's
 * button, and dragging the divider shut. Each window's choice is remembered in its own layout.
 * While a Document viewer and a Note are both open side-by-side, the sidebar folds away and
 * comes back when the viewer closes (DESIGN.md, D76).
 */
export function useSidebarControl(
  userHidden: boolean,
  viewerBesideNote: boolean,
  beforeSlide: (shows: boolean) => void,
) {
  const setSidebar = useAppStore((state) => state.setSidebar);
  const [foldedForViewer, setFoldedForViewer] = useState(() => viewerBesideNote && !userHidden);
  const wasTwoPane = useRef(viewerBesideNote);

  useLayoutEffect(() => {
    if (wasTwoPane.current === viewerBesideNote) return;
    wasTwoPane.current = viewerBesideNote;
    if (viewerBesideNote) {
      if (!userHidden) {
        beforeSlide(false);
        setFoldedForViewer(true);
      }
    } else if (foldedForViewer) {
      beforeSlide(true);
      setFoldedForViewer(false);
    }
  }, [viewerBesideNote, userHidden, foldedForViewer, beforeSlide]);

  const hidden = userHidden || foldedForViewer;
  const state = useRef({ hidden, userHidden, foldedForViewer });
  state.current = { hidden, userHidden, foldedForViewer };
  const refocus = useRef(false);

  const setHidden = useCallback(
    (next: boolean) => {
      const now = state.current;
      if (next === now.hidden) return;
      // Hiding what holds the focus takes it to the button that shows it again, however the
      // sidebar is hidden: the button, the shortcut, the View menu, or the divider dragged shut.
      if (next && !refocus.current) {
        const active = document.activeElement;
        refocus.current = active instanceof HTMLElement && active.closest("#sidebar") !== null;
      }
      beforeSlide(!next);
      if (!next && now.foldedForViewer) {
        setFoldedForViewer(false);
        if (now.userHidden) void setSidebar({ hidden: false });
        return;
      }
      void setSidebar({ hidden: next });
    },
    [setSidebar, beforeSlide],
  );
  const toggle = useCallback(() => {
    const active = document.activeElement;
    // Keep the focus where it was: on the button the User used, which may move, or in the page.
    refocus.current = active instanceof HTMLElement && active.dataset.testid === "sidebar-toggle";
    setHidden(!state.current.hidden);
  }, [setHidden]);
  const takeRefocus = useCallback(() => {
    const wanted = refocus.current;
    refocus.current = false;
    return wanted;
  }, []);

  // The View menu says Hide or Show to match.
  useEffect(() => files.setSidebarHidden(hidden), [hidden]);

  return { hidden, setHidden, toggle, takeRefocus };
}

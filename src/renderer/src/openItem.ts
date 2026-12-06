import type { AllRef } from "./allItems";
import { useComposer } from "./composer";
import { activeTabOf, focusedGroupOf } from "./layoutSlice";
import { useAppStore } from "./store";
import { focusTabContent, rememberTabReturn } from "./tabFocus";

/**
 * Opens an item in a tab of the focused group, whatever its kind: a Note or meeting, a Document, or
 * a Canvas. One already open anywhere in the window goes to its tab, never a second one (#4169).
 */
export function openItem(ref: AllRef): void {
  const store = useAppStore.getState();
  if (ref.kind === "mind") {
    store.openMind(ref.id);
    return;
  }
  // Opened directly, not from a Citation, so the composer no longer searches the Citation's scope.
  useComposer.setState({ citedSource: null });
  const origin = document.activeElement;
  const item =
    ref.kind === "document"
      ? ({ kind: "document", documentId: ref.id } as const)
      : ({ kind: "canvas", canvasId: ref.id } as const);
  void store
    .changeLayout({ type: "open", item, preview: false, where: { in: "place" } })
    .then((next) => {
      if (ref.kind !== "document" || !next) return;
      const tab = activeTabOf(focusedGroupOf(next));
      if (tab?.item.kind === "document" && tab.item.documentId === ref.id) {
        rememberTabReturn(tab.id, origin);
        focusTabContent(tab.id);
      }
    })
    .catch(store.reportError);
}

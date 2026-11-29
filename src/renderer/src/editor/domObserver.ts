import type { EditorView } from "@tiptap/pm/view";

/**
 * Has ProseMirror read the page now: the changes and the selection it would otherwise take from
 * its next mutation or `selectionchange`.
 */
export function flushDomObserver(view: EditorView): void {
  if (!("domObserver" in view)) return;
  const observer = (view as { domObserver?: unknown }).domObserver;
  if (typeof observer !== "object" || observer === null) return;
  // ProseMirror's flush() is a no-op during its 20ms flushingSoon window; forceFlush() drains it.
  if (
    "forceFlush" in observer &&
    typeof (observer as { forceFlush?: unknown }).forceFlush === "function"
  ) {
    (observer as { forceFlush(): void }).forceFlush();
  }
  if ("flush" in observer && typeof (observer as { flush?: unknown }).flush === "function") {
    (observer as { flush(): void }).flush();
  }
}

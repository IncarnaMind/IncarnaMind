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

/** Returns the page's DOM selection, or null in partial DOM environments without `getSelection`. */
export function domSelectionOf(view: EditorView): Selection | null {
  const doc = view.dom.ownerDocument;
  return typeof doc?.getSelection === "function" ? doc.getSelection() : null;
}

/**
 * Moves the page's collapsed caret while keeping ProseMirror's observer in sync so its focus check
 * does not restore an earlier hidden DOM position.
 */
export function syncDomSelection(view: EditorView, node: Node, offset: number): void {
  const selection = domSelectionOf(view);
  if (!selection) return;
  const observer = "domObserver" in view ? (view as { domObserver?: unknown }).domObserver : null;
  const method = (name: string): (() => void) | null => {
    if (typeof observer !== "object" || observer === null || !(name in observer)) return null;
    const fn = (observer as Record<string, unknown>)[name];
    return typeof fn === "function" ? fn.bind(observer) : null;
  };
  method("disconnectSelection")?.();
  try {
    selection.collapse(node, offset);
  } finally {
    method("setCurSelection")?.();
    method("connectSelection")?.();
  }
}

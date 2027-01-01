import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { endLeavingCopies } from "../motion";
import { focusPageFallback, useFocusReturn } from "./useFocusReturn";

/** The native modal dialogs that are open, the one opened last on top. */
const openModals: HTMLDialogElement[] = [];
const watchers = new Set<() => void>();

/**
 * Notes `element`, a dialog just shown as a modal, as the one on top until it closes, however it
 * closes (Esc does it without going through React). Returns what takes it out again.
 */
function trackModal(element: HTMLDialogElement): () => void {
  openModals.push(element);
  for (const watcher of watchers) watcher();
  const untrack = () => {
    element.removeEventListener("close", untrack);
    const at = openModals.indexOf(element);
    if (at === -1) return;
    openModals.splice(at, 1);
    for (const watcher of watchers) watcher();
  };
  element.addEventListener("close", untrack);
  return untrack;
}

/**
 * The modal dialog on top, or null. Everything outside it is inert, so a line that must stay
 * readable and clickable over a dialog has to be drawn inside it: the top layer alone isn't enough.
 */
export function useTopModal(): HTMLDialogElement | null {
  return useSyncExternalStore(
    (watch) => {
      watchers.add(watch);
      return () => watchers.delete(watch);
    },
    () => openModals.at(-1) ?? null,
  );
}

/**
 * The modal dialog on top now, or null when none is open, or when one this stack doesn't know
 * (the command palette) is open too, since that one may be above it.
 */
export function topModalNow(): HTMLDialogElement | null {
  const shown = document.querySelectorAll("dialog:modal").length;
  return shown === openModals.length ? (openModals.at(-1) ?? null) : null;
}

/** The part of a native <dialog> the Esc rule uses, so a unit test can stand in for one. */
export interface EscCloseDialog {
  open: boolean;
  dispatchEvent(event: Event): boolean;
  addEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
}

/**
 * The browser closes a dialog it shows as a modal on Esc by itself, and says so through a `close`
 * event a task later. An ask to open it again can arrive before that event, writing the `open`
 * the store already holds: nothing re-renders, `showModal()` never runs, and the late close then
 * clears the store. Report the close in the Esc's own task instead, so the ask that follows is a
 * change from closed to open; and stop a close that finds the dialog shown again. A close the
 * browser makes itself has no `cancel` for the store to hear, so the focus is given back here.
 * Returns what stops watching.
 */
export function watchEscClose(element: EscCloseDialog, giveFocusBack: () => void): () => void {
  /** The close this hook reports itself, for the browser's own close that follows an Esc. */
  let ownClose = false;
  const onCancel = (event: Event) => {
    // React's own `onCancel` runs first, on this same element, and says so in `defaultPrevented`.
    if (event.defaultPrevented) return;
    ownClose = true;
    // React must hear the close before an input task can ask for the dialog again, so the ask
    // reaches `showModal()`; a later task would come after the ask and lose it.
    flushSync(() => element.dispatchEvent(new Event("close")));
  };
  const onClose = (event: Event) => {
    // Capture on the way down reaches the dialogs a dialog's page holds: only its own close.
    if (event.target !== element) return;
    if (ownClose) {
      ownClose = false;
      return;
    }
    // Shown again since the browser decided to close it: that close is old news.
    if (element.open) {
      event.stopImmediatePropagation();
      return;
    }
    // Closed by the browser itself, with no `cancel` to report: the effect that gives the focus
    // back when the store closes the dialog never runs for this close.
    giveFocusBack();
  };
  element.addEventListener("cancel", onCancel);
  element.addEventListener("close", onClose, true);
  return () => {
    element.removeEventListener("cancel", onCancel);
    element.removeEventListener("close", onClose, true);
  };
}

/**
 * Keeps a native <dialog> shown as a modal while `open` is true. With
 * `focusDialog`, opening focuses the dialog itself (give it tabIndex={-1})
 * instead of its first control, e.g. so no choice looks picked before the
 * User picks one. `initialFocus` names another control to focus instead.
 */
export function useModal(
  open: boolean,
  {
    focusDialog = false,
    initialFocus,
  }: { focusDialog?: boolean; initialFocus?: RefObject<HTMLElement | null> } = {},
) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opened = useRef(false);
  const focus = useFocusReturn();
  const restoreFocus = useCallback(
    (element: HTMLDialogElement) => {
      if (!opened.current) return;
      if (element.open && element.isConnected) return;
      opened.current = false;
      if (!focus.giveBack(element)) focusPageFallback(element);
    },
    [focus],
  );
  // Not a layout effect: its cleanup runs while the modal is still on the page, where what
  // it opened from is inert and can't take the focus.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // Gone with the thing that showed it, before React takes it off the page: whatever takes
    // the component (Esc's close reaches the store) leaves the focus where it was, as closing
    // it would. Not `close()`: React runs this once more in development, and a close would be
    // the store's answer, taking the dialog with it.
    return () => {
      restoreFocus(element);
    };
  }, [restoreFocus]);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    return watchEscClose(element, () => restoreFocus(element));
  }, [restoreFocus]);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      opened.current = true;
      focus.remember();
      element.showModal();
      endLeavingCopies();
      if (initialFocus) initialFocus.current?.focus();
      else if (focusDialog) element.focus();
    }
    if (!open && element.open) {
      element.close();
      restoreFocus(element);
    }
    if (!open) return;
    // A close the browser made has already untracked it, so an ask that shows it again must
    // track it again: the list holds what is on top now.
    return trackModal(element);
  }, [open, focusDialog, initialFocus, focus, restoreFocus]);
  return dialog;
}

/**
 * Closes a modal dialog on a press on its dimmed area, as the prototype's scrim does (#1360).
 * Only a press that starts there counts, so dragging a selection out of a field keeps the dialog.
 */
export function useBackdropClose(
  dialog: RefObject<HTMLDialogElement | null>,
  close: () => void,
): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const onPress = (event: MouseEvent) => {
      if (event.target !== element) return;
      // The press's own focus change would take the focus off what the close gave it back to,
      // when nothing focusable lies under the pointer.
      event.preventDefault();
      latest.current();
    };
    element.addEventListener("mousedown", onPress);
    return () => element.removeEventListener("mousedown", onPress);
  }, [dialog]);
}

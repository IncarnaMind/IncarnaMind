import { DOMParser } from "linkedom";
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, test, vi } from "vitest";
import {
  type EscCloseDialog,
  useModal,
  watchEscClose,
} from "../../src/renderer/src/components/useModal";

/*
 * What a dialog's own `close` means at the shared Esc rule (#2121). The browser follows the
 * close-watcher rules: Esc on a dialog the app showed itself, or after a cancel already used the
 * activation, closes the dialog without a `cancel` first. That close must reach the dialog's own
 * `onClose` as it always did, and nothing may show the dialog again; only a close that finds the
 * dialog shown again is old news.
 */

/** A dialog standing in for the native one, running capture listeners before bubble ones. */
class FakeDialog implements EscCloseDialog {
  open = true;
  shown = 0;
  private listeners: { type: string; listener: (event: Event) => void; capture: boolean }[] = [];

  addEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void {
    this.listeners.push({ type, listener, capture: options === true });
  }

  removeEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const capture = options === true;
    this.listeners = this.listeners.filter(
      (each) => !(each.type === type && each.listener === listener && each.capture === capture),
    );
  }

  dispatchEvent(event: Event): boolean {
    Object.defineProperty(event, "target", { value: this, configurable: true });
    Object.defineProperty(event, "currentTarget", { value: this, configurable: true });
    let stopped = false;
    const stop = event.stopImmediatePropagation.bind(event);
    Object.defineProperty(event, "stopImmediatePropagation", {
      value: () => {
        stopped = true;
        stop();
      },
      configurable: true,
    });
    const listeners = this.listeners.filter((each) => each.type === event.type);
    for (const each of [
      ...listeners.filter((one) => one.capture),
      ...listeners.filter((one) => !one.capture),
    ]) {
      if (stopped) break;
      each.listener.call(this, event);
    }
    return !event.defaultPrevented;
  }

  showModal(): void {
    this.open = true;
    this.shown += 1;
  }
}

describe("the Esc rule on a native dialog", () => {
  test("a close with no cancel before it closes the dialog's own store, and shows it no more", () => {
    const dialog = new FakeDialog();
    let storeOpen = true;
    dialog.addEventListener("close", () => {
      storeOpen = false;
    });
    const giveFocusBack = vi.fn();
    const stop = watchEscClose(dialog, giveFocusBack);

    // The browser closed it itself, as it does on an Esc without history-action activation.
    dialog.open = false;
    dialog.dispatchEvent(new Event("close"));

    expect(storeOpen).toBe(false);
    expect(dialog.shown).toBe(0);
    // No effect runs when the store closes a dialog the browser already closed: the focus goes
    // back here, with the caret the field had.
    expect(giveFocusBack).toHaveBeenCalledTimes(1);
    stop();
  });

  test("an Esc nothing prevented reports the close while the dialog is still open", () => {
    const dialog = new FakeDialog();
    const closed = { whileOpen: 0 };
    dialog.addEventListener("close", () => {
      if (dialog.open) closed.whileOpen += 1;
    });
    const giveFocusBack = vi.fn();
    const stop = watchEscClose(dialog, giveFocusBack);

    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));

    expect(closed.whileOpen).toBe(1);
    // The close the hook reports finds the dialog open, so the effect that closes it gives the
    // focus back; this must not do it twice.
    expect(giveFocusBack).not.toHaveBeenCalled();
    stop();
  });

  test("a close that finds the dialog shown again is old news", () => {
    const dialog = new FakeDialog();
    let closes = 0;
    dialog.addEventListener("close", () => {
      closes += 1;
    });
    const giveFocusBack = vi.fn();
    const stop = watchEscClose(dialog, giveFocusBack);

    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(closes).toBe(1);

    // The ask that followed the Esc showed it again before the browser's own close was heard.
    dialog.showModal();
    dialog.dispatchEvent(new Event("close"));
    expect(closes).toBe(1);
    expect(giveFocusBack).not.toHaveBeenCalled();
    stop();
  });

  test("an Esc the dialog prevents is left alone", () => {
    const dialog = new FakeDialog();
    dialog.addEventListener("cancel", (event) => event.preventDefault());
    let closes = 0;
    dialog.addEventListener("close", () => {
      closes += 1;
    });
    const giveFocusBack = vi.fn();
    const stop = watchEscClose(dialog, giveFocusBack);

    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));

    expect(closes).toBe(0);
    expect(dialog.open).toBe(true);
    expect(giveFocusBack).not.toHaveBeenCalled();
    stop();
  });

  // protects=useModal calls showModal and attaches the Esc listener synchronously on commit (useLayoutEffect) so an Escape pressed immediately after Settings or any modal dialog renders is never lost before passive effects run (#1741); fails_when=showModal runs in useEffect after paint and the dialog is not yet open when Escape arrives; no_claim=the focus on closing, which e2e/addCommands.spec.ts follows in the app
  test("useModal opens the native dialog and watches Esc synchronously on commit, before passive effects run (#1741)", async () => {
    const dom = new DOMParser().parseFromString(
      "<!doctype html><html><head></head><body></body></html>",
      "text/html",
    );
    const win = dom.defaultView;
    const globals: Record<string, unknown> = {
      document: dom,
      window: win,
      HTMLElement: win.HTMLElement,
      Element: win.Element,
      Event: win.Event,
      Node: win.Node,
      HTMLDialogElement: win.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const [k, v] of Object.entries(globals)) {
      saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
      vi.stubGlobal(k, v);
    }

    const host = document.createElement("div");
    document.body.append(host);
    let shownAtLayout = 0;
    let openAtLayout = false;
    let escClosedBeforePassive = false;
    let closedByStore = 0;
    let closeCalls = 0;
    let shown = 0;
    let dialogEl: HTMLDialogElement | null = null;

    function DialogProbe({ open, onClose }: { open: boolean; onClose: () => void }) {
      const dialog = useModal(open);
      // Runs right after useModal's layout phase, before passive useEffect runs.
      useLayoutEffect(() => {
        const el = dialog.current;
        if (!el || !open) return;
        dialogEl = el;
        shownAtLayout = shown;
        openAtLayout = el.open;
        queueMicrotask(() => {
          if (el.open) {
            el.dispatchEvent(new win.Event("cancel", { cancelable: true }));
            escClosedBeforePassive = closedByStore === 1;
          }
        });
      }, [dialog, open]);
      return createElement("dialog", {
        ref: (el: HTMLDialogElement | null) => {
          (dialog as { current: HTMLDialogElement | null }).current = el;
          if (!el || typeof el.showModal === "function") return;
          let isOpen = false;
          Object.defineProperty(el, "open", {
            get: () => isOpen,
            set: (v: boolean) => {
              isOpen = v;
            },
            configurable: true,
          });
          el.showModal = () => {
            isOpen = true;
            shown += 1;
          };
          el.close = () => {
            isOpen = false;
            closeCalls += 1;
          };
        },
        "data-testid": "settings",
        "data-page": "ai",
        onClose,
      });
    }

    const root = createRoot(host);
    try {
      let open = true;
      const render = () =>
        root.render(
          createElement(DialogProbe, {
            open,
            onClose: () => {
              closedByStore += 1;
              open = false;
              render();
            },
          }),
        );
      await act(async () => {
        render();
      });

      expect(dialogEl).not.toBeNull();

      // Must ALREADY be open as a modal during commit (layout phase), before passive useEffect runs.
      expect(shownAtLayout).toBe(1);
      expect(openAtLayout).toBe(true);
      expect(escClosedBeforePassive).toBe(true);
      expect(closedByStore).toBe(1);
      expect(closeCalls).toBe(1);
    } finally {
      await act(() => {
        root.unmount();
      });
      host.remove();
      vi.unstubAllGlobals();
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(globalThis, k, d);
      }
    }
  });
});

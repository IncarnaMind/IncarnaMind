import {
  autoUpdate,
  computePosition,
  flip,
  type Middleware,
  offset,
  type Placement,
  shift,
  type VirtualElement,
} from "@floating-ui/dom";
import {
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
} from "react";
import { enterFrom, useExitToward } from "../motion";
import { clearOfBadge, clearOfNoteAsk, noteAskBoxOf, noteCardPadding } from "./claimCardPlace";
import { escapeTakesOver } from "./pointerRest";

export function fixedAnchor(element: Element | null): VirtualElement | null {
  const rect = element?.getBoundingClientRect();
  return rect ? { getBoundingClientRect: () => rect } : null;
}

interface PopoverProps extends HTMLAttributes<HTMLDivElement> {
  /** What the popover sits next to. It follows it as the Mind scrolls. */
  anchor: Element | VirtualElement;
  /** The control that opened it when `anchor` is a `VirtualElement`; a press on it isn't outside. */
  trigger?: Element | null;
  placement?: Placement;
  /** Where it goes, if not under (or over) `anchor`, called each time it is placed: a chart's value card (`chartCardPlace`). */
  middleware?: () => Middleware[];
  /** Something else it keeps clear of, placed again as that changes size: a page's check badge. */
  follows?: () => Element | null | undefined;
  /**
   * A menu of a selection follows its words on a scroll or a resize, but not on its own resize
   * or a layout shift: those re-place it in a loop on a busy renderer.
   */
  still?: boolean;
  /**
   * Hung by its bottom edge: a change of its height moves its top and nothing below it, in the
   * frame it happens, before the next placement catches up (the check card's foot, #2313).
   */
  fromBottom?: boolean;
  /**
   * Called on Esc, wherever the focus is, or on a press outside both the
   * popover and `anchor`.
   */
  onDismiss(how: "escape" | "outside"): void;
  /** What gets the focus once the popover shows, e.g. a menu's first item, or a text editor. */
  initialFocus?: RefObject<{ focus(): void } | null>;
  /** Esc puts the focus back on `anchor`, the control that opened it, when that is a control. */
  returnFocus?: boolean;
  children?: ReactNode;
}

/** Records the height the popover was placed at. */
const heightPlaced: Middleware = {
  name: "heightPlaced",
  fn: ({ rects }) => ({ data: { height: rects.floating.height } }),
};

/** Native popovers that are open, in the order they opened. */
const openPopovers: HTMLElement[] = [];
const popoverDismissers = new Map<HTMLElement, () => void>();

/** A native picker portaled out of an editor Popover joins the stack for outside presses and Esc. */
export function registerNativePopover(element: HTMLElement, onOutsideDismiss?: () => void): void {
  if (!openPopovers.includes(element)) openPopovers.push(element);
  if (onOutsideDismiss) popoverDismissers.set(element, onOutsideDismiss);
}

export function unregisterNativePopover(element: HTMLElement): void {
  const index = openPopovers.indexOf(element);
  if (index !== -1) openPopovers.splice(index, 1);
  popoverDismissers.delete(element);
}

/** Closes every open Popover outside `modal` when a modal dialog opens above the page. */
export function dismissPopoversOutside(modal: HTMLElement): void {
  for (const element of [...openPopovers]) {
    if (modal.contains(element)) continue;
    popoverDismissers.get(element)?.();
  }
}

/**
 * A native popover in the top layer, next to `anchor`, for the editor's small
 * menus and fields, and a Citation's card: it grows from `anchor`, and goes
 * back toward it when it closes (`../motion`), each of several open from its
 * own anchor.
 */
export function Popover({
  anchor,
  trigger = null,
  placement = "bottom-start",
  middleware,
  follows,
  still = false,
  fromBottom = false,
  onDismiss,
  initialFocus,
  returnFocus = false,
  children,
  className = "",
  role = "dialog",
  onKeyDown,
  ...props
}: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  // It grows from its anchor once: a new anchor, as a selection is read again, only moves it.
  const entered = useRef(false);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const focusFirst = useRef(initialFocus);
  focusFirst.current = initialFocus;
  const placing = useRef(middleware);
  placing.current = middleware;
  const following = useRef(follows);
  following.current = follows;
  const returning = useRef(returnFocus);
  returning.current = returnFocus;
  const triggerRef = useRef(trigger);
  triggerRef.current = trigger;
  const dismissByEscape = useRef((from: Element | VirtualElement) => {
    escapeTakesOver();
    if (returning.current && from instanceof HTMLElement) from.focus({ preventScroll: true });
    dismiss.current("escape");
  });

  const isMenu = role === "menu";
  // First, so it is copied while it still shows: menus fade out in place; popovers shrink toward their anchor.
  useExitToward(
    ref,
    isMenu ? null : () => (anchor instanceof Element ? anchor : anchor.getBoundingClientRect()),
  );

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.showPopover();
    registerNativePopover(element, () => dismiss.current("outside"));
    return () => {
      unregisterNativePopover(element);
      if (element.matches(":popover-open")) element.hidePopover();
    };
  }, []);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let shown = entered.current;
    const place = () => {
      const defaultPadding = placing.current ? null : noteCardPadding(anchor);
      void computePosition(anchor, element, {
        placement,
        strategy: "fixed",
        middleware: [
          // Nothing hanging from a Note's text covers its check badge (#1686, #3677) or Note input (#3919).
          ...(placing.current?.() ?? [
            offset(4),
            flip({ padding: defaultPadding ?? 8 }),
            shift({ padding: defaultPadding ?? 8 }),
            clearOfBadge(anchor),
            clearOfNoteAsk(anchor),
          ]),
          ...(fromBottom ? [heightPlaced] : []),
        ],
      }).then(({ x, y, middlewareData }) => {
        // With `hide()` among its middleware, it goes while its anchor is scrolled out of view.
        const away = middlewareData.hide?.referenceHidden === true;
        // The height it was placed at, not the one it has now: it can have changed since.
        const placedAt = (middlewareData.heightPlaced as { height: number } | undefined)?.height;
        const left = `${x}px`;
        const top = fromBottom && placedAt !== undefined ? "auto" : `${y}px`;
        const bottom =
          fromBottom && placedAt !== undefined
            ? `${document.documentElement.clientHeight - (y + placedAt)}px`
            : "";
        const wasHidden = element.style.visibility === "hidden";
        const visibility = away ? "hidden" : "visible";
        if (element.style.left !== left) element.style.left = left;
        if (element.style.top !== top) element.style.top = top;
        if (element.style.bottom !== bottom) element.style.bottom = bottom;
        if (element.style.visibility !== visibility) element.style.visibility = visibility;
        if (!shown) {
          // Menus appear at once; non-menu popovers (History, Citation card) grow from their anchor.
          if (!isMenu) {
            enterFrom(element, anchor.getBoundingClientRect(), {
              left: x,
              top: y,
              width: element.offsetWidth,
              height: element.offsetHeight,
            });
          }
          focusFirst.current?.current?.focus();
        } else if (wasHidden && !away) {
          focusFirst.current?.current?.focus();
        }
        shown = true;
        entered.current = true;
      });
    };
    let frame = 0;
    let firstPlaced = false;
    const schedulePlace = () => {
      if (!firstPlaced) {
        firstPlaced = true;
        place();
        return;
      }
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    const stopFollowing = autoUpdate(
      anchor,
      element,
      schedulePlace,
      still ? { elementResize: false, layoutShift: false } : undefined,
    );
    const followed = following.current?.();
    const askBox = noteAskBoxOf(anchor);
    const resized = followed || askBox ? new ResizeObserver(schedulePlace) : null;
    if (followed) resized?.observe(followed);
    if (askBox && askBox !== followed) resized?.observe(askBox);
    const openedLater = () => openPopovers.slice(openPopovers.indexOf(element) + 1);
    /**
     * Whether an event happened in a popover opened after this one, such as
     * the card of a Citation in a footnote's text: from inside this one, so
     * not outside it.
     */
    const inLater = (target: EventTarget | null) =>
      target instanceof Node && openedLater().some((later) => later.contains(target));
    const dismissOnPressOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || element.contains(target) || inLater(target)) return;
      if (anchor instanceof Element && anchor.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      const dialog = target instanceof Element ? target.closest("dialog[open]") : null;
      if (dialog && !dialog.contains(element)) return;
      dismiss.current("outside");
    };
    // Esc while the focus is elsewhere, e.g. still in the editor or on the
    // button that opened it. Captured, and marked handled, before the
    // Document viewer's own Esc sees it; inside, `onKeyDown` handles it.
    const dismissOnEscape = (event: KeyboardEvent) => {
      // A Chinese input method's Esc takes back its composition, not what is open here.
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      // One that is only shown goes, and leaves Esc to what it lies over.
      if (element.hasAttribute("inert")) {
        dismiss.current("escape");
        return;
      }
      // Wherever the focus is, Esc closes the innermost: a submenu opened with the mouse has none (#5175).
      if (openedLater().some((later) => !later.hasAttribute("inert"))) return;
      // Esc in a dialog on top closes that dialog, the innermost thing open, not this popover behind it.
      const dialog = event.target instanceof Element ? event.target.closest("dialog[open]") : null;
      if (dialog && !dialog.contains(element)) return;
      if (event.target instanceof Node && element.contains(event.target)) return;
      event.preventDefault();
      dismissByEscape.current(anchor);
    };
    document.addEventListener("pointerdown", dismissOnPressOutside, true);
    document.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      cancelAnimationFrame(frame);
      stopFollowing();
      resized?.disconnect();
      document.removeEventListener("pointerdown", dismissOnPressOutside, true);
      document.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, [anchor, placement, still, fromBottom, isMenu]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it has a role, a dialog's unless the caller gives another (e.g. menu).
    <div
      ref={ref}
      popover="manual"
      role={role}
      {...props}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          // Handled here, so Esc doesn't also close the Document viewer.
          event.preventDefault();
          dismissByEscape.current(anchor);
        }
      }}
      className={`editor-popover ${className}`}
    >
      {children}
    </div>
  );
}

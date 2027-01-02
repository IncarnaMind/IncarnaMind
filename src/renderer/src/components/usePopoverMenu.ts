import {
  type KeyboardEvent,
  type PointerEvent,
  type ToggleEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { startsWith } from "../matcher";
import { exit } from "../motion";
import {
  fitMenuHeight,
  isPopoverOpen,
  markPointerLast,
  openMenuFromRightClick,
  placeMenu,
  placeSubmenu,
  wasPointerLast,
} from "./popoverMenuPlace";
import {
  closeSubmenusBut,
  isCrossingToOther,
  isStationaryShift,
  markMenuMutated,
  markSubmenuEntered,
  menuPointerHandlers,
  openSubmenus,
  type Point,
  recordApex,
  registerSubmenuOpener,
  stopMenuCrossing,
} from "./submenuSlide";
import {
  clearClosingMenu,
  focusPageFallback,
  noteClosingMenu,
  registerMenuOpener,
  useFocusReturn,
} from "./useFocusReturn";
import { usePlacedOnResize } from "./usePlacedOnResize";

export { openMenuFromRightClick };

/** Menu items of every kind: plain, radio and checkbox. */
const ITEMS = '[role^="menuitem"]';
/** Letters typed this close together jump to a name; a pause starts a new one. */
export const TYPE_AHEAD_MS = 600;

const itemsOf = (menu: HTMLElement | null) =>
  Array.from(menu?.querySelectorAll<HTMLElement>(ITEMS) ?? []);

/** Everything Tab reaches in the menu, in reading order: its items and any field it holds. */
const tabbablesOf = (menu: HTMLElement | null) =>
  Array.from(
    menu?.querySelectorAll<HTMLElement>(
      `${ITEMS}, input:not([disabled]), select:not([disabled]), textarea:not([disabled])`,
    ) ?? [],
  ).filter((each) => each.checkVisibility());

/** The checked item, or the first; with `first`, the first whatever is checked. */
function firstItem(menu: HTMLElement | null, first = false): HTMLElement | undefined {
  const all = itemsOf(menu);
  const checked = first
    ? undefined
    : all.find((each) => each.getAttribute("aria-checked") === "true");
  return checked ?? all[0];
}

function focusFirst(menu: HTMLElement | null, first = false): void {
  firstItem(menu, first)?.focus();
}

function itemForKey(key: string, all: readonly HTMLElement[]): HTMLElement | undefined {
  const index = all.indexOf(document.activeElement as HTMLElement);
  switch (key) {
    case "ArrowDown":
      return all[(index + 1) % all.length];
    case "ArrowUp":
      return all[(index - 1 + all.length) % all.length];
    case "Home":
      return all[0];
    case "End":
      return all.at(-1);
    default:
      return undefined;
  }
}

/**
 * The item whose name starts with the letters typed so far, as in every list on the computer.
 *
 * A new name is looked for from the row after the one in focus and round, so pressing a letter
 * again on its own moves to the next name starting with it; letters typed within a pause add to
 * the name being typed and look again from the first row. A Space within that pause is part of
 * the name when a name goes on with it ("untitled s" reaches "Untitled something"), and presses
 * the row in focus otherwise. A field the menu holds keeps its own keys.
 *
 * Only letters that reached a name are kept: any other key that moves the focus ends the name
 * (see `onKeyDown`), and letters no name takes end it too, so a Space after either presses the
 * row in focus.
 */
function typedTo(
  event: KeyboardEvent,
  menu: HTMLElement | null,
  typed: { current: { text: string; at: number } },
): HTMLElement | undefined {
  const target = event.target;
  const key = event.key;
  if (
    key.length !== 1 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.nativeEvent.isComposing ||
    (target instanceof Element &&
      target.closest('input, textarea, select, [contenteditable="true"]'))
  ) {
    return undefined;
  }
  const now = performance.now();
  const last = typed.current.text;
  const fresh = now - typed.current.at <= TYPE_AHEAD_MS;
  // A Space of its own is the row's own key; within a name it is a letter.
  if (key === " " && !fresh) return undefined;
  const repeating = fresh && last.length === 1 && key === last;
  const extending = fresh && last !== "" && !repeating;
  const text = extending ? last + key : key;
  typed.current = { text, at: now };
  const items = itemsOf(menu);
  const focused = items.indexOf(document.activeElement as HTMLElement);
  const from = extending ? 0 : focused + 1;
  const around = [...items.slice(from), ...items.slice(0, from)];
  // The app's one way to jump to a name by its first letters, as the sidebar's tree does: a
  // Chinese name by its pinyin or initials too.
  const item = around.find((each) => startsWith(text, (each.textContent ?? "").trim()));
  // Letters no name takes end the name, so the Space after them presses the row in focus.
  if (item === undefined) typed.current = { text: "", at: 0 };
  // The first letters of a name are never a stray key: the menu keeps them for the next one.
  if (item !== undefined) event.preventDefault();
  return item;
}

/**
 * Marks the item the browser focuses as the popover shows. Opened from the
 * keyboard, the menu renders just before it shows, when nothing in it can take
 * the focus, and its `toggle` event comes only after a frame: a key pressed in
 * between went to the button (#584).
 */
function autofocusFirst(menu: HTMLElement | null, first = false): void {
  clearAutofocus(menu);
  firstItem(menu, first)?.setAttribute("autofocus", "");
}

function clearAutofocus(menu: HTMLElement | null): void {
  for (const marked of menu?.querySelectorAll("[autofocus]") ?? []) {
    marked.removeAttribute("autofocus");
  }
}

/**
 * A menu that opens from a button as a popover, so it sits above everything
 * and a click outside or Esc closes it (Esc closes only the menu, not the
 * Document viewer too). It shows below the button, or above it if the window
 * is too short, growing from the button and, closed, shrinking back toward it
 * (`../motion`); opening focuses the checked item (or the first), and the
 * arrow keys, Home and End move between items. The menu may render its items
 * only while `open`, and may get them a moment later (a list that loads): it
 * is then placed again, and the checked item takes the focus, unless the
 * User has already pressed a key or the pointer in the menu.
 *
 * Spread `buttonProps` on the button and `menuProps` on the menu's element,
 * which also takes `role="menu"`, an `aria-label` and `menuClass` (./ui).
 * `around` names what the button sits in, which the menu then opens above or
 * below rather than covering it (e.g. the composer, for its model chip).
 * `focus: "first"` focuses the first item even when one is checked: for a
 * menu of actions with a switch among them, rather than a choice of options.
 * `align: "end"` lines its right edge up with the button's, for a button at
 * the right of what it sits in. `side: "above"` opens it above the button, for one at the foot
 * of what it sits in, falling back below it only when the window has no room above.
 * `show` opens it without a click; `quiet` leaves the focus where the User is,
 * for a menu that opens by itself while they may be typing.
 */
export function usePopoverMenu({
  around,
  focus = "checked",
  align = "start",
  side = "below",
}: {
  around?: (button: HTMLElement) => HTMLElement | null;
  focus?: "checked" | "first";
  align?: "start" | "end";
  side?: "below" | "above";
} = {}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const skipExit = useRef(false);
  const closingByCode = useRef(false);
  const [open, setOpen] = useState(false);
  const [openSeq, setOpenSeq] = useState(0);
  const outer = useRef(around);
  outer.current = around;
  const first = focus === "first";
  /** Whether the User has pressed a key or the pointer in the menu since it opened. */
  const touched = useRef(false);
  const pointer = useRef<ReturnType<typeof menuPointerHandlers> | null>(null);
  if (!pointer.current) {
    pointer.current = menuPointerHandlers(
      () => menu.current,
      () => {
        touched.current = true;
      },
    );
  }
  /** Where the User was when the menu opened, to give the focus back to. */
  const focusReturn = useFocusReturn();
  /** Esc asked for the focus back: it is given once the popover has closed (see `onToggle`). */
  const returnWanted = useRef(false);
  /** Opened by `show` with `quiet`: it takes no focus. */
  const quiet = useRef(false);

  const place = useCallback(() => {
    const anchor = button.current;
    placeMenu(anchor, menu.current, (anchor && outer.current?.(anchor)) ?? null, align, side);
  }, [align, side]);

  // Once rendered with its items, and before it is drawn: placed. Menus appear at once (DESIGN.md, Motion).
  // biome-ignore lint/correctness/useExhaustiveDependencies: openSeq re-runs placement when a second right-click reopens the same menu at a new point.
  useLayoutEffect(() => {
    if (!open) {
      delete button.current?.dataset.menuAt;
      menu.current?.removeAttribute("data-menu-corner");
      return;
    }
    place();
    if (quiet.current) return;
    if (menu.current?.matches(":popover-open")) focusFirst(menu.current, first);
    else autofocusFirst(menu.current, first);
  }, [open, openSeq, first, place]);

  useEffect(() => {
    if (!open) pointer.current?.reset();
  }, [open]);

  // Esc closes it even with nothing in it to take the focus, as a menu that says it has nothing
  // to show: the browser's own close request only reaches a popover the focus is in. It runs
  // before the page's own handlers, so a menu over the composer takes the key and the composer
  // keeps what it was doing (a plan being asked again); a key an IME is composing never closes it.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      // A dialog over the menu is what Esc closes first.
      if (document.querySelector("dialog:modal") !== null) return;
      const element = menu.current;
      if (!element?.matches(":popover-open")) return;
      // In the menu or in one of its submenus, its own keys answer: a submenu closes first.
      const target = event.target;
      if (
        target instanceof Node &&
        (element.contains(target) ||
          openSubmenus(element).some(({ submenu }) => submenu.contains(target)))
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      returnWanted.current = true;
      element.hidePopover();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  // Items that come after it opened, such as models still being listed then: a menu already
  // showing keeps the place the User is aiming in and only fits its new height; one not yet
  // showing is placed again. The checked item takes the focus as it would have had it been there.
  useEffect(() => {
    const element = menu.current;
    if (!open || !element) return;
    const observer = new MutationObserver(() => {
      markMenuMutated(element);
      if (element.matches(":popover-open")) {
        if (align === "end" && !touched.current) place();
        else fitMenuHeight(element);
      } else place();
      if (
        !touched.current &&
        element.matches(":popover-open") &&
        openSubmenus(element).length === 0
      )
        focusFirst(element, first);
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [open, first, align, place]);

  usePlacedOnResize(open, () => {
    const anchor = button.current;
    // Its button folded away with the new size: there is nothing left to hang from.
    if (!anchor?.checkVisibility() && !anchor?.dataset.menuAt) menu.current?.hidePopover();
    else place();
  });

  /** The letters typed since the last pause, to jump to an item by its name. */
  const typed = useRef({ text: "", at: 0 });

  const onKeyDown = (event: KeyboardEvent) => {
    touched.current = true;
    menu.current?.removeAttribute("data-pointer-open");
    if (event.key === "Escape") {
      // Handled here, so the Document viewer's Esc doesn't close it too.
      event.preventDefault();
      returnWanted.current = true;
      menu.current?.hidePopover();
      return;
    }
    if (event.key === "Tab") {
      // A menu closes only when Tab leaves it: from its last item, or its first with Shift. So the
      // field a menu holds stays reachable, and Esc then belongs to the card or page behind it.
      const tabbables = tabbablesOf(menu.current);
      const leaving = event.shiftKey
        ? document.activeElement === tabbables[0]
        : document.activeElement === tabbables.at(-1);
      if (leaving) menu.current?.hidePopover();
      return;
    }
    const bare = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    const next = bare ? itemForKey(event.key, itemsOf(menu.current)) : undefined;
    // The focus left the row the letters reached, so the name ends: a Space now presses the row.
    if (next !== undefined) typed.current = { text: "", at: 0 };
    const item = next ?? typedTo(event, menu.current, typed);
    if (!item) return;
    event.preventDefault();
    item.focus();
    closeSubmenusBut(menu.current, item);
  };

  const show = useCallback((options: { quiet?: boolean } = {}) => {
    const element = menu.current;
    if (!element || element.matches(":popover-open")) return;
    quiet.current = options.quiet ?? false;
    // An item marked to take the focus when it last opened would take it now.
    if (quiet.current) clearAutofocus(element);
    element.showPopover();
  }, []);

  return {
    open,
    show,
    close: (options?: { instant?: boolean }) => {
      if (!isPopoverOpen(menu.current)) return;
      if (options?.instant) skipExit.current = true;
      closingByCode.current = true;
      menu.current?.hidePopover();
    },
    buttonProps: {
      ref: button,
      popoverTarget: id,
      "aria-haspopup": "menu" as const,
      "aria-expanded": open,
    },
    menuProps: {
      ref: menu,
      id,
      popover: "auto" as const,
      // Before it shows, so a menu that renders its items only while open has them when it paints.
      // Closing, a still copy fades out in place so the menu itself is gone at once.
      onBeforeToggle: (event: ToggleEvent<HTMLDivElement>) => {
        if (event.newState === "closed") {
          const skip = skipExit.current;
          const byCode = closingByCode.current;
          skipExit.current = false;
          closingByCode.current = false;
          if (returnWanted.current) clearClosingMenu();
          else if (byCode) noteClosingMenu(menu.current);
          if (!skip && menu.current) exit(menu.current, {});
        }
        // Untouched from the moment it opens, not from a render after: keys can come first.
        if (event.newState === "closed") quiet.current = false;
        if (event.newState === "open") {
          touched.current = quiet.current;
          returnWanted.current = false;
          typed.current = { text: "", at: 0 };
          if (menu.current) registerMenuOpener(menu.current, () => button.current);
          focusReturn.remember();
          // Opened with the pointer, its first item takes the focus but shows it only once a key
          // is pressed (DESIGN.md, Menus; #3761).
          menu.current?.toggleAttribute("data-pointer-open", wasPointerLast());
          setOpenSeq((count) => count + 1);
        }
        setOpen(event.newState === "open");
      },
      // Now it shows, where it was placed: it can take the focus, unless the User has moved it
      // already (the event can come after their first keys), or something in it has it: the
      // browser focuses an item as it shows (`autofocusFirst`), and by this event, a frame
      // later, the focus may have moved on to the menu's field. Closed after Esc, the focus goes
      // back now, not during the key: a focus the browser's own close work runs over takes no text.
      onToggle: (event: ToggleEvent<HTMLDivElement>) => {
        if (event.newState === "closed") {
          if (!returnWanted.current) return;
          returnWanted.current = false;
          // A caller that already gave the focus a place after the close (a row's menu back to
          // its row) keeps it; only a focus on the page or still in the popover is returned.
          if (!focusReturn.giveBack(menu.current, button.current)) focusPageFallback(menu.current);
          return;
        }
        if (touched.current) return;
        if (menu.current?.contains(document.activeElement)) return;
        focusFirst(menu.current, first);
      },
      onFocusCapture: () => {
        if (!wasPointerLast()) menu.current?.removeAttribute("data-pointer-open");
      },
      onKeyDown,
      onPointerDown: (event: PointerEvent) => pointer.current?.onPointerDown(event),
      onPointerOver: (event: PointerEvent) => pointer.current?.onPointerOver(event),
      onPointerMove: (event: PointerEvent) => pointer.current?.onPointerMove(event),
    },
  };
}

/**
 * A submenu of an item in a `usePopoverMenu` menu, such as Export's More
 * formats. It opens beside its item as the pointer comes onto it, on a
 * click, or with →, Enter or Space, which also focus its first item; ← and
 * Esc close it, back on its item. In it, ↑↓, Home and End move between
 * items. Moving to another item of the menu, with the pointer or the keys,
 * closes it, and so does closing the menu.
 *
 * Spread `itemProps` on its item, a `<button>` in the menu, and `menuProps`
 * on the submenu's element, outside the menu's, which also takes
 * `role="menu"`, an `aria-label` and `menuClass` (./ui).
 */
export function useSubmenu() {
  const id = useId();
  const item = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const skipExit = useRef(false);
  const closingByCode = useRef(false);
  const [open, setOpen] = useState(false);

  const show = (focus: boolean) => {
    const submenu = menu.current;
    if (!submenu) return;
    if (focus) autofocusFirst(submenu, true);
    else clearAutofocus(submenu);
    // Its item names it as its source, so it opens nested in the menu rather than closing it.
    if (!submenu.matches(":popover-open"))
      submenu.showPopover({ source: item.current ?? undefined });
    if (focus) focusFirst(submenu, true);
  };
  const hide = (options?: { instant?: boolean }) => {
    if (!isPopoverOpen(menu.current)) return;
    if (options?.instant) skipExit.current = true;
    menu.current?.hidePopover();
  };

  const placeBeside = () => placeSubmenu(item.current, menu.current);

  usePlacedOnResize(open, placeBeside);

  const openerRef = useRef<(point?: Point) => void>(() => undefined);
  openerRef.current = (point) => {
    markPointerLast();
    show(false);
    const trigger = item.current;
    const host = trigger?.closest<HTMLElement>('[role="menu"]');
    if (host && trigger && point) recordApex(host, trigger, point);
  };
  const unregister = useRef<(() => void) | null>(null);
  const itemRef = useCallback((node: HTMLButtonElement | null) => {
    unregister.current?.();
    unregister.current = null;
    item.current = node;
    if (node) unregister.current = registerSubmenuOpener(node, (point) => openerRef.current(point));
  }, []);

  return {
    open,
    close: (options?: { instant?: boolean }) => {
      if (!isPopoverOpen(menu.current)) return;
      closingByCode.current = true;
      hide(options);
    },
    itemProps: {
      ref: itemRef,
      role: "menuitem" as const,
      "aria-haspopup": "menu" as const,
      "aria-expanded": open,
      popoverTarget: id,
      // Shown already by the pointer coming onto it, a click mustn't close it again.
      popoverTargetAction: "show" as const,
      onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => {
        const trigger = item.current;
        const host = trigger?.closest<HTMLElement>('[role="menu"]') ?? null;
        const point = { x: event.clientX, y: event.clientY };
        if (
          host &&
          trigger &&
          (isStationaryShift(host, point) || isCrossingToOther(host, trigger, point))
        )
          return;
        markPointerLast();
        show(false);
        if (host && trigger) recordApex(host, trigger, point);
      },
      onFocusCapture: () => {
        if (!wasPointerLast()) menu.current?.removeAttribute("data-pointer-open");
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        if (event.key !== "ArrowRight" && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        show(true);
      },
    },
    menuProps: {
      ref: menu,
      id,
      popover: "auto" as const,
      onPointerEnter: () => {
        markSubmenuEntered(item.current?.closest<HTMLElement>('[role="menu"]') ?? null);
      },
      onBeforeToggle: (event: ToggleEvent<HTMLDivElement>) => {
        setOpen(event.newState === "open");
        if (event.newState === "open") {
          if (menu.current) registerMenuOpener(menu.current, () => item.current);
          menu.current?.toggleAttribute("data-pointer-open", wasPointerLast());
          placeBeside();
        } else {
          stopMenuCrossing(item.current?.closest<HTMLElement>('[role="menu"]') ?? null);
          const skip = skipExit.current;
          const byCode = closingByCode.current;
          skipExit.current = false;
          closingByCode.current = false;
          if (byCode) noteClosingMenu(menu.current);
          if (!skip && menu.current) exit(menu.current, {});
        }
      },
      onFocusCapture: () => {
        if (!wasPointerLast()) menu.current?.removeAttribute("data-pointer-open");
      },
      onKeyDown: (event: KeyboardEvent) => {
        menu.current?.removeAttribute("data-pointer-open");
        const bare = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
        if (event.key === "Escape" || (bare && event.key === "ArrowLeft")) {
          // Only the submenu closes, not the menu it is in.
          event.preventDefault();
          event.stopPropagation();
          hide();
          item.current?.focus();
          return;
        }
        const next = bare ? itemForKey(event.key, itemsOf(menu.current)) : undefined;
        if (!next) return;
        event.preventDefault();
        next.focus();
      },
    },
  };
}

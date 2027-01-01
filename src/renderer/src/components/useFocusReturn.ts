import { useCallback, useMemo, useRef } from "react";

/** An element that can take focus (HTML control or focusable SVG mark such as a chart bar). */
export type FocusableElement = HTMLElement | SVGElement;

/** What had the focus as an overlay opened, to give it back when the overlay closes. */
export interface Remembered {
  readonly element: FocusableElement;
  /**
   * Where a text field's caret was. Chromium gives the element the focus back
   * over an overlay's close, but neither the caret, nor the editing it needs:
   * the keys reach the field and no `input` fires until the selection is set
   * again, so the word typed next went nowhere (#2107).
   */
  readonly caret: readonly [number, number] | null;
}

/** How an overlay gives the focus back when it closes. */
export interface FocusReturn {
  /** Notes what has the focus now, with its caret, as the overlay opens. */
  remember(): void;
  /**
   * Gives the focus back to what had it when the overlay opened, once the
   * overlay has closed. A place something else has given the focus since keeps
   * it, and so does anything still inside the closing overlay's.
   * `fallback` is where to go when what the overlay opened from has gone.
   * Says whether the focus went anywhere.
   */
  giveBack(overlay: Element | null, fallback?: FocusableElement | null): boolean;
}

const CLOSING_MENU_MS = 500;
const SAFE_FOCUSABLE =
  'button:not([disabled]):not([tabindex="-1"]), a[href]:not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';
const HARMFUL_TEST_ID =
  /(?:^|-)(?:close|delete|remove|dismiss|discard|clear|empty|stop|disconnect|unpin)(?:$|-)|\.(?:delete|remove)$/;
const HARMFUL_LABEL = /^(?:Close|Delete|Remove|关闭|删除|移除)\b/i;

const menuOpeners = new WeakMap<HTMLElement, () => HTMLElement | null>();
let recentMenuOpener: { element: HTMLElement; at: number } | null = null;
let stopRecentMenuWatch: (() => void) | null = null;

function unwatchRecentMenu(): void {
  stopRecentMenuWatch?.();
  stopRecentMenuWatch = null;
}

/** Records the control that opened a popover menu or submenu, so overlays opened from it return there. */
export function registerMenuOpener(menu: HTMLElement, opener: () => HTMLElement | null): void {
  menuOpeners.set(menu, opener);
}

/** Walks up enclosing registered menus to the control outside them that opened the chain. */
export function resolveMenuOpener(start: FocusableElement): HTMLElement | null {
  let current: FocusableElement | null = start;
  let resolved: HTMLElement | null = null;
  const seen = new Set<HTMLElement>();
  while (current) {
    const menu: HTMLElement | null = current.closest?.<HTMLElement>('[role="menu"]') ?? null;
    if (!menu || seen.has(menu)) break;
    seen.add(menu);
    const opener: HTMLElement | null = menuOpeners.get(menu)?.() ?? null;
    if (!opener) break;
    resolved = opener;
    current = opener;
  }
  return resolved;
}

/** Holds a closing menu's opener briefly for an overlay opened right after the menu closes. */
export function noteClosingMenu(menu: HTMLElement | null): void {
  if (!menu) return;
  const opener = resolveMenuOpener(menu);
  if (!opener) return;
  unwatchRecentMenu();
  recentMenuOpener = { element: opener, at: Date.now() };
  if (typeof document.addEventListener === "function") {
    const onFocusIn = (event: Event) => {
      const target = event.target;
      if (target === document.body) return;
      if (isFocusableElement(target) && target.closest?.('[role="menu"]') != null) return;
      clearClosingMenu();
    };
    document.addEventListener("focusin", onFocusIn, true);
    stopRecentMenuWatch = () => document.removeEventListener("focusin", onFocusIn, true);
  }
}

export function clearClosingMenu(): void {
  unwatchRecentMenu();
  recentMenuOpener = null;
}

const isFocusableElement = (node: unknown): node is FocusableElement =>
  node instanceof HTMLElement ||
  (typeof SVGElement !== "undefined" &&
    node instanceof SVGElement &&
    typeof node.focus === "function");

const caretOf = (field: FocusableElement): readonly [number, number] | null => {
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return null;
  const start = field.selectionStart;
  const end = field.selectionEnd;
  // Null for the kinds of field with no selection, such as an email address.
  return start === null || end === null ? null : [start, end];
};

const usable = (element: FocusableElement | null): element is FocusableElement => {
  if (
    element === null ||
    element === document.body ||
    !element.isConnected ||
    element.hasAttribute("aria-hidden")
  ) {
    return false;
  }
  if (element.closest?.('[aria-hidden="true"], [inert]') != null) return false;
  if (typeof element.checkVisibility === "function") {
    return element.checkVisibility({ opacityProperty: false, visibilityProperty: true });
  }
  return true;
};

/** The element that had the focus as an overlay opened, and the caret it had. */
export function rememberFocus(): Remembered | null {
  const focused = isFocusableElement(document.activeElement) ? document.activeElement : null;
  if (focused && focused !== document.body) {
    const opener = resolveMenuOpener(focused);
    clearClosingMenu();
    if (opener) return usable(opener) ? { element: opener, caret: caretOf(opener) } : null;
    return { element: focused, caret: caretOf(focused) };
  }
  const held = recentMenuOpener;
  clearClosingMenu();
  if (held && Date.now() - held.at <= CLOSING_MENU_MS && usable(held.element)) {
    return { element: held.element, caret: caretOf(held.element) };
  }
  return focused ? { element: focused, caret: caretOf(focused) } : null;
}

const inClosedLayer = (element: Element): boolean => {
  try {
    return element.closest?.("dialog:not([open]), [popover]:not(:popover-open)") != null;
  } catch {
    return element.closest?.("dialog:not([open])") != null;
  }
};

const isHarmfulFallback = (element: HTMLElement): boolean => {
  if (typeof element.matches === "function") {
    if (element.matches('input, textarea, [contenteditable="true"], [data-testid="mind-editor"]')) {
      return true;
    }
  }
  if (element.closest?.('[data-testid="mind-editor"]') != null) return true;
  if (typeof element.getAttribute === "function") {
    if (
      element.getAttribute("role") === "tab" &&
      element.getAttribute("aria-selected") !== "true"
    ) {
      return true;
    }
    const label = element.getAttribute("aria-label") ?? "";
    if (label && HARMFUL_LABEL.test(label)) return true;
  }
  if (element.classList?.contains("tab-close")) return true;
  const testId = element.dataset?.testid ?? "";
  if (testId && HARMFUL_TEST_ID.test(testId)) return true;
  return element.dataset?.destructive === "true";
};

const tryFocus = (candidate: HTMLElement | null, overlay: Element | null): boolean => {
  if (
    !candidate ||
    overlay?.contains(candidate) ||
    inClosedLayer(candidate) ||
    !usable(candidate)
  ) {
    return false;
  }
  if (isHarmfulFallback(candidate)) return false;
  candidate.focus();
  return document.activeElement === candidate;
};

const firstSafeIn = (region: Element | null, overlay: Element | null): boolean => {
  if (!region || typeof region.querySelectorAll !== "function") return false;
  for (const candidate of region.querySelectorAll<HTMLElement>(SAFE_FOCUSABLE)) {
    if (tryFocus(candidate, overlay)) return true;
  }
  return false;
};

/**
 * Moves focus to a safe visible control when an overlay's opener is gone: inside an open dialog
 * underneath if one exists, otherwise the shown tab of the focused tab group, otherwise the first
 * non-destructive, non-text control in view (never a close/delete button, another tab, or Note text).
 */
export function focusPageFallback(overlay: Element | null): boolean {
  if (typeof document.querySelector !== "function") return false;
  if (typeof document.querySelectorAll === "function") {
    const openDialogs = [...document.querySelectorAll<HTMLElement>("dialog[open]")].reverse();
    for (const dialog of openDialogs) {
      if (dialog === overlay || overlay?.contains(dialog)) continue;
      if (firstSafeIn(dialog, overlay)) return true;
    }
  }
  const shownTab =
    document.querySelector<HTMLElement>(
      '[data-testid="tab-group"][data-focused] [role="tab"][aria-selected="true"]',
    ) ?? document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  if (tryFocus(shownTab, overlay)) return true;
  const regions = [
    document.querySelector('[data-testid="tab-group"][data-focused]'),
    document.querySelector("main"),
    document.body,
  ];
  for (const region of regions) {
    if (firstSafeIn(region, overlay)) return true;
  }
  return false;
}

/** Returns focus to a check card's strip button on Escape when focus was in the card, on body, or on the tab strip. */
export function returnCheckCardFocus(
  how: "escape" | "outside",
  anchor: HTMLElement | null,
  after?: () => void,
): void {
  if (how === "escape") {
    const active = document.activeElement;
    if (
      active === document.body ||
      active?.closest(".check-card") ||
      active?.closest('[data-testid="tab-strip"]')
    ) {
      const button = anchor?.querySelector<HTMLElement>("button:not([disabled])");
      if (button) button.focus();
      else focusPageFallback(null);
    }
  }
  after?.();
}

/**
 * Gives the focus back to what had it as an overlay opened, as the overlay
 * closes: the one rule for the command palette, the popover menus and ⋯ menus,
 * the dialogs and the pickers beside a row. Says whether it went anywhere, so
 * a caller can send it somewhere of its own when the place it was is gone.
 */
export function giveFocusBack(
  remembered: Remembered | null,
  overlay: Element | null,
  fallback: FocusableElement | null = null,
): boolean {
  const focused = isFocusableElement(document.activeElement) ? document.activeElement : null;
  // Somewhere else that isn't the overlay's own: whatever gave it there keeps it. Not an
  // aria-hidden element, which the browser may drop the focus onto as the overlay closes.
  if (
    focused !== null &&
    focused !== document.body &&
    !focused.hasAttribute("aria-hidden") &&
    focused !== remembered?.element &&
    overlay?.contains(focused) !== true
  ) {
    return true;
  }
  const target = remembered?.element ?? null;
  let to: FocusableElement | null = null;
  if (usable(target)) to = target;
  else if (usable(fallback)) to = fallback;
  if (!to) return false;
  if (focused !== to) to.focus();
  const caret = target === to ? (remembered?.caret ?? null) : null;
  if (caret !== null && (to instanceof HTMLInputElement || to instanceof HTMLTextAreaElement)) {
    to.setSelectionRange(caret[0], caret[1]);
  }
  return true;
}

/** Keeps what an overlay takes the focus from, to give it back when the overlay closes. */
export function useFocusReturn(): FocusReturn {
  const remembered = useRef<Remembered | null>(null);
  const remember = useCallback(() => {
    remembered.current = rememberFocus();
  }, []);
  const giveBack = useCallback(
    (overlay: Element | null, fallback: FocusableElement | null = null) =>
      giveFocusBack(remembered.current, overlay, fallback),
    [],
  );
  return useMemo(() => ({ remember, giveBack }), [remember, giveBack]);
}

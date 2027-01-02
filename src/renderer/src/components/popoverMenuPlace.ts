import { windowButtonsReach } from "../windowButtons";

const GAP_PX = 4;
const EDGE_PX = 8;
/** The top band's height, which a menu over the window buttons stays below. */
const BAND_PX = 44;
/** Less room than this beside a row, and a scrolling menu would show too little to use. */
const MIN_BESIDE_ROW_PX = 120;

/** Whether the User last pressed the pointer rather than a key, for a menu that opens now. */
let pointerLast = false;
/** Active right mouse button pointer id, captured on the menu while held so release never dismisses it (#4236). */
let heldRightPointer: number | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(
    "pointerdown",
    (event) => {
      pointerLast = true;
      if (event.button === 2) heldRightPointer = event.pointerId;
    },
    true,
  );
  const clearRight = (event: globalThis.PointerEvent) => {
    if (event.pointerId === heldRightPointer) heldRightPointer = null;
  };
  window.addEventListener("pointerup", clearRight, true);
  window.addEventListener("pointercancel", clearRight, true);
  window.addEventListener("blur", () => (heldRightPointer = null));
  window.addEventListener("mousedown", () => (pointerLast = true), true);
  window.addEventListener("keydown", () => (pointerLast = false), true);
}

export const wasPointerLast = () => pointerLast;
export const markPointerLast = () => {
  pointerLast = true;
};

/** Where a menu opened with a right-click or a key was asked for, if it was. */
function pointOf(button: HTMLElement | null): { x: number; y: number; above: number } | null {
  const at = button?.dataset.menuAt?.split(",").map(Number);
  return at?.length === 3 && at.every(Number.isFinite)
    ? { x: at[0] ?? 0, y: at[1] ?? 0, above: at[2] ?? 0 }
    : null;
}

/**
 * Below the button, or above it if the window is too short; with `side` "above", above it, or
 * below if the window is too short for that. A popover that isn't showing yet isn't laid out
 * (it has no size), so it is laid out for a moment to measure it as it will show.
 */
export function placeMenu(
  button: HTMLElement | null,
  menu: HTMLElement | null,
  around: HTMLElement | null,
  align: "start" | "end",
  side: "below" | "above",
): void {
  const point = pointOf(button);
  const atPoint = point !== null;
  const atPointer = atPoint && point.above === point.y;
  const box = point
    ? new DOMRect(point.x, point.above, 0, point.y - point.above)
    : button?.getBoundingClientRect();
  if (!box || !menu) return;
  menu.style.removeProperty("max-height");
  menu.removeAttribute("data-menu-corner");
  for (const corner of ["top-left", "bottom-left", "top-right", "bottom-right"]) {
    menu.style.removeProperty(`border-${corner}-radius`);
  }
  const hidden = !menu.matches(":popover-open");
  if (hidden) menu.style.display = "block";
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  if (hidden) menu.style.removeProperty("display");
  // Above or below what the button sits in, if given, so the menu doesn't cover it, its
  // right edge by the button's.
  const outer = around?.getBoundingClientRect();
  const anchor = outer
    ? { left: box.right + GAP_PX - width, top: outer.top, bottom: outer.bottom }
    : align === "end" && !atPoint
      ? { left: box.right - width, top: box.top, bottom: box.bottom }
      : box;
  // At the pointer the menu overlaps it by 1px, so letting go of the button lands inside the menu
  // and doesn't dismiss it. Near the right edge it flips to the pointer's left so no item sits under it.
  const gap = atPoint ? -1 : GAP_PX;
  const rawLeft =
    atPointer && anchor.left - 1 + width > window.innerWidth - EDGE_PX
      ? anchor.left + 1 - width
      : anchor.left - (atPoint ? 1 : 0);
  const left = Math.max(EDGE_PX, Math.min(rawLeft, window.innerWidth - width - EDGE_PX));
  const below = anchor.bottom + gap;
  // The window buttons are covered by a menu that reaches them, so it stays under the band (#1517).
  const buttons = windowButtonsReach();
  const overButtons = left < buttons.left || left + width > window.innerWidth - buttons.right;
  const floor = overButtons ? BAND_PX : EDGE_PX;
  const roomBelow = window.innerHeight - EDGE_PX - below;
  const roomAbove = anchor.top - gap - floor;
  // When a point-opened menu fits neither side whole, keep it on the larger side and scroll so it
  // neither covers the row (keyboard, #1517) nor places an item under the right-click pointer (#4236).
  const besidePoint =
    atPoint &&
    height > roomBelow &&
    height > roomAbove &&
    Math.max(roomBelow, roomAbove) >= MIN_BESIDE_ROW_PX;
  let top: number;
  let room: number;
  if (besidePoint) {
    const downward = roomBelow >= roomAbove;
    top = downward ? below : floor;
    room = downward ? roomBelow : roomAbove;
  } else {
    const above = Math.max(EDGE_PX, anchor.top - gap - height);
    const wanted =
      side === "above" && height <= roomAbove ? above : height > roomBelow ? above : below;
    // Neither below nor above fits: the menu sits as high as the window lets all of it show.
    top = Math.max(floor, Math.min(wanted, window.innerHeight - EDGE_PX - height));
    room = window.innerHeight - EDGE_PX - top;
  }
  if (height > room) menu.style.maxHeight = `${room}px`;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  if (atPointer) {
    const shownHeight = Math.min(height, room);
    const vertical =
      top + shownHeight <= point.y + 2 ? "bottom" : top >= point.y - 2 ? "top" : null;
    const horizontal = point.x <= left + 8 ? "left" : point.x >= left + width - 8 ? "right" : null;
    if (vertical && horizontal) {
      const corner = `${vertical}-${horizontal}`;
      menu.dataset.menuCorner = corner;
      menu.style.setProperty(`border-${corner}-radius`, "0px");
    }
  }
}

/**
 * Fits a menu already showing to the window, keeping the place it was put in: moving it while
 * the User is on their way to an item puts another item under the pointer.
 */
export function fitMenuHeight(menu: HTMLElement): void {
  menu.style.removeProperty("max-height");
  const placed = Number.parseFloat(menu.style.top);
  const top = Number.isFinite(placed) ? placed : menu.getBoundingClientRect().top;
  const room = window.innerHeight - EDGE_PX - top;
  if (menu.offsetHeight > room) menu.style.maxHeight = `${Math.max(0, room)}px`;
}

/** Places a submenu synchronously beside its row: right-start, flipped left near the right edge, clamped in view. */
export function placeSubmenu(anchor: HTMLElement | null, submenu: HTMLElement | null): void {
  if (!anchor || !submenu) return;
  const hidden = !submenu.matches(":popover-open");
  if (hidden) submenu.style.display = "block";
  const width = submenu.offsetWidth;
  const height = submenu.offsetHeight;
  if (hidden) submenu.style.removeProperty("display");
  const box = anchor.getBoundingClientRect();
  const rightX = box.right + GAP_PX;
  const leftX = box.left - GAP_PX - width;
  const rawX = rightX + width <= window.innerWidth - EDGE_PX || leftX < EDGE_PX ? rightX : leftX;
  const x = Math.max(EDGE_PX, Math.min(rawX, window.innerWidth - EDGE_PX - width));
  const y = Math.max(EDGE_PX, Math.min(box.top - GAP_PX, window.innerHeight - EDGE_PX - height));
  submenu.style.left = `${x}px`;
  submenu.style.top = `${y}px`;
}

/**
 * Opens a menu from its ⋯ button for a right-click, so the right-click menu
 * and the ⋯ menu are one. With `at` it opens at once at that point, and, if it doesn't fit below,
 * above `at.above` (the top of the row a key opened it on, so it doesn't cover the row). Without,
 * it opens under the button: at once, or, with a mouse button still held (`buttons`), once it is
 * let go, as letting go outside the menu would close it.
 */
export function openMenuFromRightClick(
  button: HTMLButtonElement,
  buttons: number,
  at?: { x: number; y: number; above?: number },
): void {
  // The popover itself, not aria-expanded, which lags a render behind a menu that was just dismissed.
  const popover = button.popoverTargetElement as HTMLElement | null;
  const expanded = popover?.matches(":popover-open") ?? false;
  if (at) {
    if (expanded) {
      if (at.above !== undefined) return;
      popover?.hidePopover();
    }
    // Where the menu opens instead of under the button; cleared when it closes.
    button.dataset.menuAt = `${at.x},${at.y},${at.above ?? at.y}`;
    button.click();
    if ((buttons & 2) !== 0 && heldRightPointer !== null && popover?.matches(":popover-open")) {
      try {
        popover.setPointerCapture(heldRightPointer);
      } catch {
        // Synthetic right-click events carry no active pointer to capture.
      }
    }
    return;
  }
  if (expanded) return;
  if (buttons === 0) button.click();
  else {
    const open = () => {
      if (button.isConnected) button.click();
    };
    window.addEventListener("pointerup", () => setTimeout(open), { once: true });
  }
}

/** Whether a popover element is currently open (safe in DOM shims that lack `:popover-open`). */
export function isPopoverOpen(element: HTMLElement | null): boolean {
  if (!element) return false;
  try {
    return element.matches(":popover-open");
  } catch {
    return false;
  }
}

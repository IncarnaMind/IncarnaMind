export interface Point {
  x: number;
  y: number;
}

/** How far behind where the pointer last was (and past the submenu's ends) the way reaches, for a hand's wobble. */
const PAD_PX = 8;

const side = (point: Point, a: Point, b: Point) =>
  (point.x - b.x) * (a.y - b.y) - (a.x - b.x) * (point.y - b.y);

/**
 * Whether `point` is on the way from `apex`, where the pointer last was on a
 * submenu's item, to the submenu `box`: inside the triangle between them and
 * the box's near edge, which a diagonal slide to a lower or upper choice
 * crosses the rows beside the item in.
 */
export function isSlidingTo(
  point: Point,
  apex: Point,
  box: { left: number; right: number; top: number; bottom: number },
): boolean {
  const toTheRight = apex.x < (box.left + box.right) / 2;
  const edge = toTheRight ? box.left : box.right;
  const from = { x: apex.x + (toTheRight ? -PAD_PX : PAD_PX), y: apex.y };
  const top = { x: edge, y: box.top - PAD_PX };
  const bottom = { x: edge, y: box.bottom + PAD_PX };
  const signs = [side(point, from, top), side(point, top, bottom), side(point, bottom, from)];
  return !(signs.some((each) => each < 0) && signs.some((each) => each > 0));
}

/** A row crossed on the way to an open submenu takes over once the pointer has rested on it this long. */
const SLIDE_REST_MS = 300;
const SLIDE_REST_STEPS = 6;

/**
 * Calls `then` after that rest; returns what stops it. The rest is counted in steps: a window held
 * up hears no moves of the pointer, so however long the hold, it counts as one step (#1741).
 */
export function onceRested(then: () => void): () => void {
  let left = SLIDE_REST_STEPS;
  const timer = window.setInterval(() => {
    left -= 1;
    if (left > 0) return;
    window.clearInterval(timer);
    then();
  }, SLIDE_REST_MS / SLIDE_REST_STEPS);
  return () => window.clearInterval(timer);
}

interface SlideState {
  apex: { trigger: Element; point: Point } | null;
  lastPointer: Point | null;
  mutated: boolean;
  stopCrossing: (() => void) | null;
}

const menuStates = new WeakMap<HTMLElement, SlideState>();
const submenuOpeners = new WeakMap<Element, (point?: Point) => void>();

const stateOf = (menu: HTMLElement): SlideState => {
  let state = menuStates.get(menu);
  if (!state) {
    state = { apex: null, lastPointer: null, mutated: false, stopCrossing: null };
    menuStates.set(menu, state);
  }
  return state;
};

export function openSubmenus(
  menu: HTMLElement | null,
): { trigger: HTMLElement; submenu: HTMLElement }[] {
  return Array.from(
    menu?.querySelectorAll<HTMLButtonElement>('[aria-haspopup="menu"]') ?? [],
  ).flatMap((trigger) => {
    const submenu = trigger.popoverTargetElement;
    return submenu instanceof HTMLElement && submenu.matches(":popover-open")
      ? [{ trigger, submenu }]
      : [];
  });
}

export function closeSubmenusBut(menu: HTMLElement | null, item: Element): void {
  for (const { trigger, submenu } of openSubmenus(menu)) {
    if (trigger !== item) submenu.hidePopover();
  }
}

export function registerSubmenuOpener(trigger: Element, open: (point?: Point) => void): () => void {
  submenuOpeners.set(trigger, open);
  return () => {
    if (submenuOpeners.get(trigger) === open) submenuOpeners.delete(trigger);
  };
}

export function openRegisteredSubmenu(row: Element, point?: Point): void {
  submenuOpeners.get(row)?.(point);
}

export function recordApex(menu: HTMLElement, trigger: Element, point: Point): void {
  const state = stateOf(menu);
  state.apex = { trigger, point };
  state.lastPointer = point;
  state.mutated = false;
}

export function recordPointer(menu: HTMLElement, point: Point): void {
  const state = stateOf(menu);
  if (state.lastPointer && state.lastPointer.x === point.x && state.lastPointer.y === point.y) {
    return;
  }
  state.lastPointer = point;
  state.mutated = false;
}

export function markMenuMutated(menu: HTMLElement): void {
  stateOf(menu).mutated = true;
}

/** Whether an event arrived at the same point after a DOM shift put another row under a still pointer. */
export function isStationaryShift(menu: HTMLElement, point: Point): boolean {
  const state = menuStates.get(menu);
  if (!state?.mutated || !state.lastPointer) return false;
  return state.lastPointer.x === point.x && state.lastPointer.y === point.y;
}

export function isCrossingToOther(menu: HTMLElement, item: Element | null, point: Point): boolean {
  const apex = menuStates.get(menu)?.apex;
  if (!apex) return false;
  return openSubmenus(menu).some(
    ({ trigger, submenu }) =>
      trigger !== item &&
      apex.trigger === trigger &&
      isSlidingTo(point, apex.point, submenu.getBoundingClientRect()),
  );
}

export function setCrossingStop(menu: HTMLElement, stop: (() => void) | null): void {
  const state = stateOf(menu);
  state.stopCrossing?.();
  state.stopCrossing = stop;
}

export function stopMenuCrossing(menu: HTMLElement | null): void {
  if (!menu) return;
  const state = menuStates.get(menu);
  if (!state) return;
  state.stopCrossing?.();
  state.stopCrossing = null;
}

/** Called once the pointer reaches an open submenu: the slide succeeded, so returning to another parent row switches immediately. */
export function markSubmenuEntered(menu: HTMLElement | null): void {
  if (!menu) return;
  const state = menuStates.get(menu);
  if (!state) return;
  state.stopCrossing?.();
  state.stopCrossing = null;
  state.apex = null;
}

export function clearSlideState(menu: HTMLElement | null): void {
  if (!menu) return;
  stopMenuCrossing(menu);
  menuStates.delete(menu);
}

const MENU_ITEMS = '[role^="menuitem"]';

/** Pointer handlers on a parent menu that guard open submenus during diagonal travel. */
export function menuPointerHandlers(getMenu: () => HTMLElement | null, onInteract: () => void) {
  let crossingRow: Element | null = null;
  const stopCrossing = () => {
    stopMenuCrossing(getMenu());
    crossingRow = null;
  };
  const keepWhileCrossing = (row: Element, point: Point) => {
    const host = getMenu();
    if (!host) return;
    crossingRow = row;
    setCrossingStop(
      host,
      onceRested(() => {
        crossingRow = null;
        setCrossingStop(host, null);
        // Only take over when the pointer is still resting on this row and another submenu is still open.
        if (!row.matches(":hover")) return;
        const open = openSubmenus(host);
        if (open.length === 0 || open.some(({ submenu }) => submenu.matches(":hover"))) return;
        closeSubmenusBut(host, row);
        openRegisteredSubmenu(row, point);
      }),
    );
  };
  return {
    onPointerDown(event: { target: EventTarget | null; clientX: number; clientY: number }) {
      onInteract();
      const host = getMenu();
      const item = event.target instanceof Element ? event.target.closest(MENU_ITEMS) : null;
      if (host && item && item.getAttribute("aria-haspopup") === "menu") {
        recordApex(host, item, { x: event.clientX, y: event.clientY });
        stopCrossing();
      }
    },
    onPointerOver(event: { target: EventTarget | null; clientX: number; clientY: number }) {
      const host = getMenu();
      const item = event.target instanceof Element ? event.target.closest(MENU_ITEMS) : null;
      if (!host || !item) return;
      const point = { x: event.clientX, y: event.clientY };
      if (isStationaryShift(host, point)) return;
      if (openSubmenus(host).some(({ trigger }) => trigger === item)) {
        recordApex(host, item, point);
        stopCrossing();
        return;
      }
      if (isCrossingToOther(host, item, point)) keepWhileCrossing(item, point);
      else {
        stopCrossing();
        closeSubmenusBut(host, item);
      }
    },
    onPointerMove(event: { target: EventTarget | null; clientX: number; clientY: number }) {
      const host = getMenu();
      if (!host) return;
      const point = { x: event.clientX, y: event.clientY };
      if (isStationaryShift(host, point)) return;
      recordPointer(host, point);
      const item = event.target instanceof Element ? event.target.closest(MENU_ITEMS) : null;
      const open = openSubmenus(host);
      if (open.some(({ trigger }) => trigger === item)) {
        if (item) recordApex(host, item, point);
        stopCrossing();
      } else if (open.length > 0 && (crossingRow || item)) {
        const row = item ?? crossingRow;
        if (row && isCrossingToOther(host, item, point)) keepWhileCrossing(row, point);
        else if (item) {
          stopCrossing();
          closeSubmenusBut(host, item);
          openRegisteredSubmenu(item, point);
        }
      }
    },
    reset() {
      crossingRow = null;
      clearSlideState(getMenu());
    },
  };
}

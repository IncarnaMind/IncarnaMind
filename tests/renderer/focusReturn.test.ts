import { beforeAll, beforeEach, expect, test } from "vitest";
import {
  clearClosingMenu,
  focusPageFallback,
  giveFocusBack,
  noteClosingMenu,
  type Remembered,
  registerMenuOpener,
  rememberFocus,
} from "../../src/renderer/src/components/useFocusReturn";

/** A node of the page, as little of one as giving the focus back reads. */
class FakeElement {
  isConnected = true;
  focused = 0;
  holds = new Set<unknown>();
  hidden = new Set<string>();
  menuParent: FakeElement | null = null;
  closedPopover = false;
  queryList: FakeElement[] = [];

  contains(node: unknown): boolean {
    return this.holds.has(node);
  }

  hasAttribute(name: string): boolean {
    return this.hidden.has(name);
  }

  closest(selector: string): FakeElement | null {
    if (selector === '[role="menu"]') return this.menuParent;
    if (selector.includes("popover") && this.closedPopover) return this;
    return null;
  }

  querySelectorAll(): FakeElement[] {
    return this.queryList;
  }

  focus(): void {
    this.focused += 1;
    page.activeElement = this;
  }
}

class FakeField extends FakeElement {
  selectionStart: number | null = 2;
  selectionEnd: number | null = 5;
  readonly ranges: [number, number][] = [];

  setSelectionRange(start: number, end: number): void {
    this.ranges.push([start, end]);
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

class FakeSvgElement {
  isConnected = true;
  focused = 0;
  hidden = new Set<string>();

  hasAttribute(name: string): boolean {
    return this.hidden.has(name);
  }

  closest(): null {
    return null;
  }

  focus(): void {
    this.focused += 1;
    page.activeElement = this;
  }
}

const page = {
  activeElement: null as unknown,
  body: new FakeElement(),
  querySelector: (_selector: string): FakeElement | null => null,
};

/** The node a fake stands in for, which it isn't. */
const node = <T>(fake: FakeElement): T => fake as unknown as T;

/** What an overlay took the focus from, as the helper remembers it. */
const asRemembered = (
  element: FakeElement,
  caret: readonly [number, number] | null = null,
): Remembered => ({ element: node<HTMLElement>(element), caret });

beforeAll(() => {
  Object.assign(globalThis, {
    document: page,
    HTMLElement: FakeElement,
    SVGElement: FakeSvgElement,
    HTMLInputElement: FakeField,
    HTMLTextAreaElement: FakeField,
  });
});

beforeEach(() => {
  page.activeElement = page.body;
  page.body.queryList = [];
  page.querySelector = () => null;
  clearClosingMenu();
});

test("focus goes back where it was, with the caret it had", () => {
  const field = new FakeField();
  page.activeElement = field;
  const where = rememberFocus();
  expect(where?.element).toBe(field);
  expect(where?.caret).toEqual([2, 5]);

  // Chromium gave the focus back but left the caret at the start, and the keys go nowhere.
  field.selectionStart = 0;
  field.selectionEnd = 0;
  giveFocusBack(where, null);
  expect(page.activeElement).toBe(field);
  expect(field.ranges).toEqual([[2, 5]]);
});

test("a place something else has given the focus since keeps it", () => {
  const field = new FakeField();
  const row = new FakeElement();
  const fromField = asRemembered(field, [2, 5]);

  page.activeElement = row;
  expect(giveFocusBack(fromField, null)).toBe(true);
  expect(row.focused).toBe(0);
  expect(page.activeElement).toBe(row);
  expect(field.ranges).toEqual([]);
});

test("with nowhere to give the focus to, it says so, so a caller sends it somewhere of its own", () => {
  const gone = new FakeField();
  gone.isConnected = false;
  const hidden = new FakeElement();
  hidden.hidden.add("aria-hidden");
  expect(giveFocusBack(asRemembered(gone, [2, 5]), null, node<HTMLElement>(hidden))).toBe(false);
  expect(page.activeElement).toBe(page.body);
});

test("a focus still inside the closing overlay goes back where it was", () => {
  const field = new FakeField();
  const overlay = new FakeElement();
  const item = new FakeElement();
  overlay.holds.add(item);
  page.activeElement = item;
  giveFocusBack(asRemembered(field, [2, 5]), node<Element>(overlay));
  expect(page.activeElement).toBe(field);
});

test("a menu that opened with nothing to go back to goes to its button", () => {
  const button = new FakeElement();
  giveFocusBack(null, null, node<HTMLElement>(button));
  expect(page.activeElement).toBe(button);
});

test("an aria-hidden element is never given the focus", () => {
  const button = new FakeElement();
  button.hidden.add("aria-hidden");
  giveFocusBack(null, null, node<HTMLElement>(button));
  expect(button.focused).toBe(0);
  expect(page.activeElement).toBe(page.body);

  const field = new FakeField();
  field.hidden.add("aria-hidden");
  const fallback = new FakeElement();
  giveFocusBack(asRemembered(field, [2, 5]), null, node<HTMLElement>(fallback));
  expect(page.activeElement).toBe(fallback);
});

test("a focus the browser dropped on an aria-hidden element is no place to keep", () => {
  // Closing a popover hands the focus back to its invoker, which may have become the invisible
  // anchor in the band: the focus goes where the overlay's own rule says instead.
  const anchor = new FakeElement();
  anchor.hidden.add("aria-hidden");
  const field = new FakeField();
  page.activeElement = anchor;
  expect(giveFocusBack(asRemembered(field, [2, 5]), null)).toBe(true);
  expect(page.activeElement).toBe(field);
});

test("an element that has gone is not given the focus", () => {
  const field = new FakeField();
  field.isConnected = false;
  const fallback = new FakeElement();
  giveFocusBack(asRemembered(field, [2, 5]), null, node<HTMLElement>(fallback));
  expect(page.activeElement).toBe(fallback);
  expect(field.ranges).toEqual([]);
});

test("the page itself is not a place to give the focus", () => {
  const fallback = new FakeElement();
  giveFocusBack(asRemembered(page.body), null, node<HTMLElement>(fallback));
  expect(page.activeElement).toBe(fallback);
});

test("a field with no selection takes the focus without one", () => {
  const field = new FakeField();
  field.selectionStart = null;
  field.selectionEnd = null;
  page.activeElement = field;
  expect(rememberFocus()?.caret).toBeNull();

  page.activeElement = page.body;
  giveFocusBack(asRemembered(field), null);
  expect(page.activeElement).toBe(field);
  expect(field.ranges).toEqual([]);
});

test("something that takes no caret is only given the focus", () => {
  const row = new FakeElement();
  page.activeElement = row;
  expect(rememberFocus()?.caret).toBeNull();
  page.activeElement = page.body;
  giveFocusBack(asRemembered(row), null);
  expect(page.activeElement).toBe(row);
  expect(row.focused).toBe(1);
});

test("what has the focus is nothing to remember when it isn't an element of the page", () => {
  page.activeElement = { name: "not an element" };
  expect(rememberFocus()).toBeNull();
});

test("an overlay opened from a menu or submenu remembers the control that opened the menu", () => {
  const plusButton = new FakeElement();
  const menu = new FakeElement();
  menu.menuParent = menu;
  const moreItem = new FakeElement();
  moreItem.menuParent = menu;
  const submenu = new FakeElement();
  submenu.menuParent = submenu;
  const webPageItem = new FakeElement();
  webPageItem.menuParent = submenu;

  registerMenuOpener(node<HTMLElement>(menu), () => node<HTMLElement>(plusButton));
  registerMenuOpener(node<HTMLElement>(submenu), () => node<HTMLElement>(moreItem));

  // Direct focus inside submenu resolves up through More to the + button.
  page.activeElement = webPageItem;
  expect(rememberFocus()?.element).toBe(plusButton);

  // Menu closed by code right before the dialog opens (focus fell to body): still resolves to +.
  noteClosingMenu(node<HTMLElement>(submenu));
  page.activeElement = page.body;
  expect(rememberFocus()?.element).toBe(plusButton);
  // Consumed once remembered so later overlays don't inherit a stale menu opener.
  expect(rememberFocus()?.element).toBe(page.body);

  // If focus moves to a new element outside the menu (e.g. a newly opened Note), the held menu opener is cleared.
  const listeners = new Set<(event: Event) => void>();
  const doc = page as unknown as {
    addEventListener?: (type: string, fn: (event: Event) => void) => void;
    removeEventListener?: (type: string, fn: (event: Event) => void) => void;
  };
  doc.addEventListener = (type, fn) => {
    if (type === "focusin") listeners.add(fn);
  };
  doc.removeEventListener = (type, fn) => {
    if (type === "focusin") listeners.delete(fn);
  };
  try {
    noteClosingMenu(node<HTMLElement>(menu));
    const editor = new FakeElement();
    for (const fn of [...listeners]) fn({ target: editor } as unknown as Event);
    page.activeElement = page.body;
    expect(rememberFocus()?.element).toBe(page.body);
    expect(listeners.size).toBe(0);
  } finally {
    delete doc.addEventListener;
    delete doc.removeEventListener;
  }
});

test("focusPageFallback picks a visible control outside the overlay and skips hidden or closed-popover nodes", () => {
  const overlay = new FakeElement();
  const insideOverlay = new FakeElement();
  overlay.holds.add(insideOverlay);
  const ariaHidden = new FakeElement();
  ariaHidden.hidden.add("aria-hidden");
  const inClosedPopover = new FakeElement();
  inClosedPopover.closedPopover = true;
  const visibleControl = new FakeElement();

  const main = new FakeElement();
  main.queryList = [insideOverlay, ariaHidden, inClosedPopover, visibleControl];
  page.querySelector = (selector) => (selector === "main" ? main : null);

  expect(focusPageFallback(node<Element>(overlay))).toBe(true);
  expect(page.activeElement).toBe(visibleControl);
});

test("a focusable SVG element (such as a chart value rect) is remembered and receives focus back", () => {
  const rect = new FakeSvgElement();
  page.activeElement = rect;
  const where = rememberFocus();
  expect(where?.element).toBe(rect);
  expect(where?.caret).toBeNull();

  // After a dialog closes, focus returns to the SVG rect instead of falling back to the page.
  page.activeElement = page.body;
  expect(giveFocusBack(where, null)).toBe(true);
  expect(page.activeElement).toBe(rect);
  expect(rect.focused).toBe(1);

  // If the browser already placed focus on an SVG element outside the overlay, keep it there.
  page.activeElement = rect;
  expect(giveFocusBack(null, null)).toBe(true);
  expect(page.activeElement).toBe(rect);
  expect(rect.focused).toBe(1);
});

test("focusPageFallback prefers the shown tab among three tabs and skips close, delete, unselected tab, and Note text controls", () => {
  class TaggedElement extends FakeElement {
    attrs = new Map<string, string>();
    dataset: Record<string, string> = {};
    classes = new Set<string>();
    tag = "button";
    classList = { contains: (name: string) => this.classes.has(name) };

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }

    matches(selector: string): boolean {
      if (selector.includes("textarea") && this.tag === "textarea") return true;
      if (selector.includes("contenteditable") && this.attrs.get("contenteditable") === "true") {
        return true;
      }
      return false;
    }
  }

  const closeAll = new TaggedElement();
  closeAll.dataset.testid = "tab-close";
  closeAll.classes.add("tab-close");
  const tab1 = new TaggedElement();
  tab1.attrs.set("role", "tab");
  tab1.attrs.set("aria-selected", "false");
  const tab2 = new TaggedElement();
  tab2.attrs.set("role", "tab");
  tab2.attrs.set("aria-selected", "false");
  const tab3 = new TaggedElement();
  tab3.attrs.set("role", "tab");
  tab3.attrs.set("aria-selected", "true");

  const focusedGroup = new TaggedElement();
  focusedGroup.queryList = [closeAll, tab1, tab2, tab3];

  page.querySelector = (selector) => {
    if (selector === '[data-testid="tab-group"][data-focused] [role="tab"][aria-selected="true"]') {
      return tab3;
    }
    if (selector === '[data-testid="tab-group"][data-focused]') return focusedGroup;
    return null;
  };
  expect(focusPageFallback(null)).toBe(true);
  expect(page.activeElement).toBe(tab3);

  // Without a tab strip (e.g. a standalone page or dialog), close/delete/Note-text controls are skipped.
  const closeBtn = new TaggedElement();
  closeBtn.dataset.testid = "settings-close";
  const deleteBtn = new TaggedElement();
  deleteBtn.dataset.testid = "deleted-delete";
  const noteEditor = new TaggedElement();
  noteEditor.attrs.set("contenteditable", "true");
  const safeBtn = new TaggedElement();
  safeBtn.dataset.testid = "settings-nav-general";

  const main = new TaggedElement();
  main.queryList = [closeBtn, deleteBtn, noteEditor, safeBtn];
  page.activeElement = page.body;
  page.querySelector = (selector) => (selector === "main" ? main : null);
  expect(focusPageFallback(null)).toBe(true);
  expect(page.activeElement).toBe(safeBtn);
});

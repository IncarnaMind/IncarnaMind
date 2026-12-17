/**
 * The room a Note's open tab keeps for change cards beside its text (#4291): made by a request
 * sent there, or once by the first card; kept while the Note stays open in its tab; given up only
 * while a review pane shows, or when the tab closes or shows another Note.
 */
import type { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { LayoutTab, WindowLayout } from "../../src/core/api";

const page = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
const view = page.defaultView;
const observers = new Set<() => void>();
class FakeObserver {
  constructor(private readonly changed: () => void) {}
  observe() {
    observers.add(this.changed);
  }
  unobserve() {}
  disconnect() {
    observers.delete(this.changed);
  }
}
/** What ResizeObserver does once it observes, and on any resize after. */
const observersRun = () =>
  act(() => {
    for (const changed of observers) changed();
  });
for (const [key, value] of Object.entries({
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Node: view.Node,
  ResizeObserver: FakeObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const moves: { from: number; to: number }[] = [];
/** Where a spring still shows the text, as its transform does, until it comes to rest. */
const spring: { at: number | null } = { at: null };
vi.mock("../../src/renderer/src/motion", () => ({
  move: (_element: HTMLElement, from: { left: number }, to: { left: number }) => {
    moves.push({ from: from.left, to: to.left });
    spring.at = from.left;
  },
}));

const { keepCardRoomOnSend, pruneCardRooms, useCardRoom, useChangeCardRoom } = await import(
  "../../src/renderer/src/editor/cardRoom"
);

/** Where the page puts the text: centred in the column, less the shift, as `.mind-measure` does. */
const COLUMN = { left: 0, right: 1200 };
const TEXT_LEFT = 260;
const TEXT_WIDTH = 680;
/** At 1200 px the text has a 260 px margin and needs 72 px more for a 332 px card margin. */
const WIDE_SHIFT = 72;

function notePage(columnRight = COLUMN.right) {
  const tabPage = document.createElement("div");
  tabPage.className = "mind-tab-page";
  const column = document.createElement("div");
  column.className = "mind-column";
  const measure = document.createElement("div");
  measure.className = "mind-measure";
  const frame = document.createElement("div");
  frame.className = "mind-editor-frame";
  const dom = document.createElement("div");
  frame.append(dom);
  measure.append(frame);
  column.append(measure);
  tabPage.append(column);
  document.body.append(tabPage);
  const shift = () =>
    Number.parseFloat(tabPage.style.getPropertyValue("--change-card-shift") || "0") || 0;
  const laidLeft = () => Math.max(40, TEXT_LEFT - shift());
  const textBox = () => {
    const left = spring.at ?? laidLeft();
    return { left, right: left + TEXT_WIDTH, top: 0, bottom: 600, width: TEXT_WIDTH, height: 600 };
  };
  const columnBox = {
    ...COLUMN,
    right: columnRight,
    top: 0,
    bottom: 600,
    width: columnRight,
    height: 600,
  };
  Object.defineProperty(column, "getBoundingClientRect", { value: () => columnBox });
  Object.defineProperty(column, "offsetLeft", { get: () => 0 });
  Object.defineProperty(column, "offsetWidth", { get: () => columnRight });
  Object.defineProperty(column, "offsetParent", { get: () => null });
  Object.defineProperty(frame, "offsetLeft", { get: laidLeft });
  Object.defineProperty(frame, "offsetWidth", { get: () => TEXT_WIDTH });
  Object.defineProperty(frame, "offsetParent", { get: () => null });
  Object.defineProperty(frame, "getBoundingClientRect", { value: textBox });
  Object.defineProperty(measure, "getBoundingClientRect", { value: textBox });
  const editor = { view: { dom } } as unknown as Editor;
  return { tabPage, editor, shift, framed: () => frame.dataset.marginCards === "true" };
}

interface Props {
  editor: Editor;
  tabId: string | undefined;
  cards: boolean;
  reviewing?: boolean;
}

let root: Root | null = null;
let beside = false;
function Room({ editor, tabId, cards, reviewing = false }: Props) {
  beside = useChangeCardRoom(editor, "m1", tabId, cards, reviewing);
  return null;
}
function draw(props: Props) {
  if (!root) root = createRoot(document.createElement("div"));
  act(() => root?.render(createElement(Room, props)));
}

const tab = (id: string, mindId: string): LayoutTab =>
  ({ id, item: { kind: "mind", mindId }, preview: false, pinned: false }) as LayoutTab;
const layoutOf = (groups: { id: string; tabs: LayoutTab[]; active: string }[], focused: string) =>
  ({
    focusedGroupId: focused,
    groups: groups.map((group) => ({
      id: group.id,
      tabs: group.tabs,
      activeTabId: group.active,
      width: 1 / groups.length,
    })),
  }) as unknown as WindowLayout;

beforeEach(() => {
  moves.length = 0;
  spring.at = null;
  observers.clear();
  useCardRoom.setState({ kept: {}, waiting: [] });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("the room for change cards beside a Note (#4291)", () => {
  // protects=a request sent in a Note makes the room at once and the change landing, Undo and the last card going never move the text (#4291); fails_when=the text moves when a card arrives or goes after a request was sent here
  test("a request sent here makes the room at once, and cards coming and going never move the text", () => {
    const note = notePage();
    draw({ editor: note.editor, tabId: "t1", cards: false });
    expect(note.shift()).toBe(0);

    keepCardRoomOnSend(layoutOf([{ id: "g1", tabs: [tab("t1", "m1")], active: "t1" }], "g1"), "m1");
    draw({ editor: note.editor, tabId: "t1", cards: false });
    expect(note.shift()).toBe(WIDE_SHIFT);

    draw({ editor: note.editor, tabId: "t1", cards: true });
    expect(note.shift()).toBe(WIDE_SHIFT);
    expect(beside).toBe(true);
    draw({ editor: note.editor, tabId: "t1", cards: false });
    draw({ editor: note.editor, tabId: "t1", cards: true });
    draw({ editor: note.editor, tabId: "t1", cards: false });
    expect(note.shift()).toBe(WIDE_SHIFT);
    expect(note.framed()).toBe(true);
    expect(moves).toEqual([]);
  });

  // protects=a card arriving with no request sent here springs the text over once, and the room is then kept (#4291); fails_when=the text jumps with no spring, or moves back when the card goes
  test("a card with no request sent here makes the room once, by a spring, and keeps it", () => {
    const note = notePage();
    draw({ editor: note.editor, tabId: "t1", cards: false });
    draw({ editor: note.editor, tabId: "t1", cards: true });
    expect(note.shift()).toBe(WIDE_SHIFT);
    expect(moves).toEqual([{ from: TEXT_LEFT, to: TEXT_LEFT - WIDE_SHIFT }]);

    draw({ editor: note.editor, tabId: "t1", cards: false });
    draw({ editor: note.editor, tabId: "t1", cards: true });
    expect(note.shift()).toBe(WIDE_SHIFT);
    expect(moves).toHaveLength(1);
  });

  // protects=a measure while the text is still springing over takes where it is laid out, not where the spring shows it, as in a second window on the Note that sent nothing (#4291); fails_when=the spring's displacement counts as more shortage and the text settles past the room the cards need
  test("a measure during the spring keeps the room the cards need, no more", () => {
    const note = notePage();
    draw({ editor: note.editor, tabId: "t1", cards: false });
    draw({ editor: note.editor, tabId: "t1", cards: true });
    expect(spring.at).toBe(TEXT_LEFT);
    observersRun();
    expect(note.shift()).toBe(WIDE_SHIFT);
    spring.at = null;
    observersRun();
    expect(note.shift()).toBe(WIDE_SHIFT);
    expect(moves).toHaveLength(1);
  });

  // protects=a Note opened with cards waiting is drawn with the room in place, with no motion (#4291); fails_when=opening such a Note springs the text
  test("a Note opened with cards waiting has the room in place, with no motion", () => {
    const note = notePage();
    draw({ editor: note.editor, tabId: "t1", cards: true });
    expect(note.shift()).toBe(WIDE_SHIFT);
    expect(moves).toEqual([]);
  });

  // protects=a review pane gives the room up while it shows and puts it back at once after (#4291); fails_when=the shift is left on under a review pane or springs back after it
  test("a review pane gives the room up while it shows, and it comes back at once", () => {
    const note = notePage();
    draw({ editor: note.editor, tabId: "t1", cards: true });
    draw({ editor: note.editor, tabId: "t1", cards: true, reviewing: true });
    expect(note.shift()).toBe(0);
    draw({ editor: note.editor, tabId: "t1", cards: false, reviewing: false });
    expect(note.shift()).toBe(WIDE_SHIFT);
    expect(moves).toEqual([]);
  });

  // protects=a window too narrow for cards beside the text stays as it is today (#4291); fails_when=a kept room shifts the text in a narrow window
  test("a window too narrow for cards beside the text stays as it is", () => {
    const note = notePage(900);
    keepCardRoomOnSend(layoutOf([{ id: "g1", tabs: [tab("t1", "m1")], active: "t1" }], "g1"), "m1");
    draw({ editor: note.editor, tabId: "t1", cards: true });
    expect(note.shift()).toBe(0);
    expect(beside).toBe(false);
    draw({ editor: note.editor, tabId: "t1", cards: false });
    expect(note.shift()).toBe(0);
  });

  // protects=outside a tab the room goes with the last card, as before (#4291); fails_when=a Note outside any tab keeps a shift with no card
  test("outside a tab, the room goes with the last card", () => {
    const note = notePage();
    draw({ editor: note.editor, tabId: undefined, cards: true });
    draw({ editor: note.editor, tabId: undefined, cards: false });
    expect(note.shift()).toBe(0);
  });

  // protects=the tab a request was sent from keeps the room, else the tab the User is in, else every tab showing the Note, else the next tab to open it; a closed tab or one showing another Note gives it up (#4291); fails_when=a room is kept for the wrong tab, never adopted, or outlives its tab
  test("which tab keeps the room, and when it is given up", () => {
    const twoGroups = layoutOf(
      [
        { id: "g1", tabs: [tab("t1", "m1")], active: "t1" },
        { id: "g2", tabs: [tab("t2", "m1"), tab("t3", "m2")], active: "t3" },
      ],
      "g1",
    );
    keepCardRoomOnSend(twoGroups, "m1", "t2");
    expect(Object.keys(useCardRoom.getState().kept)).toEqual(["t2:m1"]);
    keepCardRoomOnSend(twoGroups, "m1");
    expect(Object.keys(useCardRoom.getState().kept)).toEqual(["t2:m1", "t1:m1"]);

    useCardRoom.setState({ kept: {}, waiting: [] });
    keepCardRoomOnSend({ ...twoGroups, focusedGroupId: "g2" }, "m1");
    expect(Object.keys(useCardRoom.getState().kept)).toEqual(["t1:m1", "t2:m1"]);

    keepCardRoomOnSend(twoGroups, "m9");
    expect(useCardRoom.getState().waiting).toEqual(["m9"]);
    const note = notePage();
    function Opened() {
      useChangeCardRoom(note.editor, "m9", "t9", false, false);
      return null;
    }
    root = createRoot(document.createElement("div"));
    act(() => root?.render(createElement(Opened)));
    expect(note.shift()).toBe(WIDE_SHIFT);
    expect(useCardRoom.getState().waiting).toEqual([]);
    expect(useCardRoom.getState().kept["t9:m9"]).toBe(true);

    pruneCardRooms(
      layoutOf([{ id: "g1", tabs: [tab("t1", "m2"), tab("t9", "m9")], active: "t1" }], "g1"),
    );
    expect(Object.keys(useCardRoom.getState().kept)).toEqual(["t9:m9"]);
  });
});

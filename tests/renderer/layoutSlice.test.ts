import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { DEFAULT_ASSISTANT, type LayoutChange, type WindowLayout } from "../../src/core/api";
import type { LayoutSlice } from "../../src/renderer/src/layoutSlice";

/*
 * The core's answers are ordered by hand here, as a slow computer delivers them: a tab
 * operation's answer can come after the assistant was placed again, and must not put the
 * assistant's width back.
 */

interface Asked {
  change: LayoutChange;
  answer: (layout: WindowLayout) => void;
}

const asked: Asked[] = [];
const reads: ((layout: WindowLayout) => void)[] = [];
const bridge = {
  changeLayout: vi.fn(
    (_windowId: string, change: LayoutChange) =>
      new Promise<WindowLayout>((resolve) => asked.push({ change, answer: resolve })),
  ),
  getLayout: vi.fn(() => new Promise<WindowLayout>((resolve) => reads.push(resolve))),
};

const layoutOf = (width: number, tabIds: string[]): WindowLayout => ({
  groups: [
    {
      id: "group",
      tabs: tabIds.map((id) => ({
        id,
        item: { kind: "library" },
        preview: false,
        pinned: false,
        place: null,
        opened: 0,
      })),
      activeTabId: tabIds[0] ?? null,
      width: 1,
    },
  ],
  focusedGroupId: "group",
  reopenable: 0,
  conversationId: null,
  assistant: { ...DEFAULT_ASSISTANT, width },
});

const tabIdsOf = (layout: WindowLayout | null) =>
  layout?.groups.flatMap((group) => group.tabs.map((tab) => tab.id));

let store: UseBoundStore<StoreApi<LayoutSlice>>;
let widths: number[];
let stopWatching: () => void;

beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: { titleBar: "inset" },
  };
  const { createLayoutSlice } = await import("../../src/renderer/src/layoutSlice");
  store = create<LayoutSlice>()((set, get) =>
    createLayoutSlice(set, get, (error) => {
      throw error;
    }),
  );
});

afterAll(() => {
  (globalThis as unknown as { window?: unknown }).window = undefined;
});

beforeEach(() => {
  asked.length = 0;
  reads.length = 0;
  store.setState({ layout: layoutOf(320, ["a", "b"]) });
  widths = [];
  stopWatching = store.subscribe((state) => {
    const width = state.layout?.assistant.width;
    if (width !== undefined && width !== widths.at(-1)) widths.push(width);
  });
});

afterEach(() => stopWatching());

/** The core's n-th request answered with this. */
const answer = (n: number, layout: WindowLayout) => (asked[n] as Asked).answer(layout);

describe("a tab operation's answer", () => {
  test("keeps the assistant's width from the placings made since, and takes the tabs", async () => {
    const { placeAssistant, changeLayout } = store.getState();
    const placings = [placeAssistant({ width: 330 })];
    const closing = changeLayout({ type: "close", tabId: "b" });
    placings.push(placeAssistant({ width: 340 }), placeAssistant({ width: 350 }));
    expect(asked.map((each) => each.change.type)).toEqual([
      "assistant",
      "close",
      "assistant",
      "assistant",
    ]);

    answer(0, layoutOf(330, ["a", "b"]));
    answer(1, layoutOf(330, ["a"]));
    const closed = await closing;
    expect(tabIdsOf(store.getState().layout), "the tabs follow the answer").toEqual(["a"]);
    expect(store.getState().layout?.assistant.width, "the width stays at the last press").toBe(350);
    expect(closed?.assistant.width).toBe(350);

    answer(2, layoutOf(340, ["a"]));
    answer(3, layoutOf(350, ["a"]));
    await Promise.all(placings);
    expect(widths, "the width never steps back").toEqual([330, 340, 350]);
    expect(tabIdsOf(store.getState().layout)).toEqual(["a"]);
  });

  test("does not put the width back when it comes after every answer to a placing", async () => {
    const { placeAssistant, changeLayout } = store.getState();
    const closing = changeLayout({ type: "close", tabId: "b" });
    const placings = [placeAssistant({ width: 330 }), placeAssistant({ width: 340 })];

    answer(1, layoutOf(330, ["a", "b"]));
    answer(2, layoutOf(340, ["a", "b"]));
    await Promise.all(placings);
    answer(0, layoutOf(320, ["a"]));
    await closing;
    expect(store.getState().layout?.assistant.width).toBe(340);
    expect(tabIdsOf(store.getState().layout)).toEqual(["a"]);
    expect(widths).toEqual([330, 340]);
  });

  test("is taken whole when the assistant was not placed meanwhile", async () => {
    const closing = store.getState().changeLayout({ type: "close", tabId: "b" });
    answer(0, layoutOf(400, ["a"]));
    await closing;
    expect(store.getState().layout).toEqual(layoutOf(400, ["a"]));
  });
});

describe("a read of the layout", () => {
  test("keeps the assistant where it was placed while it was read, and takes the tabs", async () => {
    const { loadLayout, placeAssistant } = store.getState();
    const loading = loadLayout();
    const placing = placeAssistant({ width: 360 });
    reads[0]?.(layoutOf(320, ["a"]));
    await loading;

    expect(tabIdsOf(store.getState().layout), "the tabs follow the read").toEqual(["a"]);
    expect(store.getState().layout?.assistant.width, "the width stays at the press").toBe(360);
    answer(0, layoutOf(360, ["a"]));
    await placing;
    expect(widths, "the width never steps back").toEqual([360]);
  });

  test("is taken whole when the assistant was not placed meanwhile", async () => {
    const loading = store.getState().loadLayout();
    reads[0]?.(layoutOf(400, ["a"]));
    await loading;

    expect(store.getState().layout).toEqual(layoutOf(400, ["a"]));
  });
});

describe("switching to an already-open tab (#3828)", () => {
  const threeTabs = (activeTabId: string): WindowLayout => ({
    groups: [
      {
        id: "group",
        tabs: [
          {
            id: "lib",
            item: { kind: "library" },
            preview: false,
            pinned: false,
            place: null,
            opened: 0,
          },
          {
            id: "home",
            item: { kind: "home" },
            preview: false,
            pinned: false,
            place: null,
            opened: 0,
          },
          {
            id: "note",
            item: { kind: "mind", mindId: "m1" },
            preview: false,
            pinned: false,
            place: null,
            opened: 0,
          },
        ],
        activeTabId,
        width: 1,
      },
    ],
    focusedGroupId: "group",
    reopenable: 0,
    conversationId: null,
    assistant: { ...DEFAULT_ASSISTANT, width: 320 },
  });

  test("reveals an already-open Library tab synchronously before the core answers, and reverts to the confirmed layout if refused", async () => {
    store.setState({ layout: threeTabs("note") });

    const opening = store.getState().changeLayout({
      type: "open",
      item: { kind: "library" },
      where: { in: "place" },
    });
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("lib");
    answer(0, threeTabs("lib"));
    await opening;
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("lib");

    // Overlapping optimistic switches: if the second refuses while the first is still pending,
    // rollback restores the last confirmed layout rather than the unconfirmed first switch.
    store.setState({ layout: threeTabs("note") });
    const first = store
      .getState()
      .changeLayout(
        { type: "open", item: { kind: "library" }, where: { in: "place" } },
        { quiet: true },
      );
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("lib");
    bridge.changeLayout.mockRejectedValueOnce(new Error("refused"));
    const second = await store
      .getState()
      .changeLayout(
        { type: "open", item: { kind: "home" }, where: { in: "place" } },
        { quiet: true },
      );
    expect(second).toBeNull();
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("note");
    answer(1, threeTabs("lib"));
    await first;
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("note");
  });

  test("when two switches overlap and the first is refused while the second is in flight, the second's confirmed answer wins", async () => {
    store.setState({ layout: threeTabs("note") });

    let rejectFirst: ((error: Error) => void) | undefined;
    bridge.changeLayout.mockImplementationOnce(
      () =>
        new Promise<WindowLayout>((_, reject) => {
          rejectFirst = reject;
        }),
    );
    const first = store
      .getState()
      .changeLayout(
        { type: "open", item: { kind: "library" }, where: { in: "place" } },
        { quiet: true },
      );
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("lib");

    const second = store
      .getState()
      .changeLayout(
        { type: "open", item: { kind: "home" }, where: { in: "place" } },
        { quiet: true },
      );
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("home");

    rejectFirst?.(new Error("refused"));
    expect(await first).toBeNull();
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("home");

    answer(0, threeTabs("home"));
    await second;
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("home");
  });

  test("when two switches overlap and the first succeeds before the second is refused, rollback restores the first's confirmed answer", async () => {
    store.setState({ layout: threeTabs("note") });

    const first = store
      .getState()
      .changeLayout(
        { type: "open", item: { kind: "library" }, where: { in: "place" } },
        { quiet: true },
      );
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("lib");

    let rejectSecond: ((error: Error) => void) | undefined;
    bridge.changeLayout.mockImplementationOnce(
      () =>
        new Promise<WindowLayout>((_, reject) => {
          rejectSecond = reject;
        }),
    );
    const second = store
      .getState()
      .changeLayout(
        { type: "open", item: { kind: "home" }, where: { in: "place" } },
        { quiet: true },
      );
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("home");

    answer(0, threeTabs("lib"));
    await first;
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("home");

    rejectSecond?.(new Error("refused"));
    expect(await second).toBeNull();
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("lib");
  });
});

describe("an older answer while a newer change shows nothing at once (#1741)", () => {
  const showing = (tabId: string): WindowLayout => {
    const layout = layoutOf(320, ["a", "b"]);
    return { ...layout, groups: layout.groups.map((group) => ({ ...group, activeTabId: tabId })) };
  };

  test("is shown, then the newer answer, so what follows the shown tab sees each tab the core showed", async () => {
    store.setState({ layout: showing("a") });
    const shown: (string | null | undefined)[] = [];
    const stop = store.subscribe((state) => {
      const tab = state.layout?.groups[0]?.activeTabId;
      if (tab !== shown.at(-1)) shown.push(tab);
    });
    const { changeLayout } = store.getState();
    // A row's Note opened, then ⌃Tab to the tab shown already, before the open is answered.
    const opening = changeLayout({
      type: "open",
      item: { kind: "mind", mindId: "m" },
      where: { in: "place" },
    });
    const showingAgain = changeLayout({ type: "show", tabId: "a" });
    expect(asked.map((each) => each.change.type)).toEqual(["open", "show"]);

    answer(0, showing("b"));
    await opening;
    expect(store.getState().layout?.groups[0]?.activeTabId).toBe("b");
    answer(1, showing("a"));
    await showingAgain;
    stop();
    expect(shown).toEqual(["b", "a"]);
  });

  test("skips a superseded Document open answer while a newer open of the same Document is in flight (#1741)", async () => {
    const docAt = (pageFrom: number, opened: number): WindowLayout => ({
      groups: [
        {
          id: "group",
          tabs: [
            {
              id: "doc",
              item: { kind: "document", documentId: "manual" },
              preview: true,
              pinned: false,
              place: { pageFrom },
              opened,
            },
          ],
          activeTabId: "doc",
          width: 1,
        },
      ],
      focusedGroupId: "group",
      reopenable: 0,
      conversationId: null,
      assistant: { ...DEFAULT_ASSISTANT, width: 320 },
    });
    store.setState({ layout: docAt(1, 1) });
    const pages: (number | undefined)[] = [];
    const stop = store.subscribe((state) => {
      const page = state.layout?.groups[0]?.tabs[0]?.place?.pageFrom;
      if (page !== pages.at(-1)) pages.push(page);
    });
    const { changeLayout } = store.getState();
    const first = changeLayout({
      type: "open",
      item: { kind: "document", documentId: "manual" },
      place: { pageFrom: 25 },
      preview: true,
      where: { in: "beside" },
    });
    const second = changeLayout({
      type: "open",
      item: { kind: "document", documentId: "manual" },
      place: { pageFrom: 35 },
      preview: true,
      where: { in: "beside" },
    });

    answer(0, docAt(25, 2));
    await first;
    expect(store.getState().layout?.groups[0]?.tabs[0]?.place?.pageFrom).toBe(1);
    answer(1, docAt(35, 3));
    await second;
    stop();
    expect(pages).toEqual([35]);
  });

  test("restores the earlier confirmed Document open if the superseding open is refused (#1741)", async () => {
    const docAt = (pageFrom: number, opened: number): WindowLayout => ({
      groups: [
        {
          id: "group",
          tabs: [
            {
              id: "doc",
              item: { kind: "document", documentId: "manual" },
              preview: true,
              pinned: false,
              place: { pageFrom },
              opened,
            },
          ],
          activeTabId: "doc",
          width: 1,
        },
      ],
      focusedGroupId: "group",
      reopenable: 0,
      conversationId: null,
      assistant: { ...DEFAULT_ASSISTANT, width: 320 },
    });
    store.setState({ layout: docAt(1, 1) });
    const first = store.getState().changeLayout(
      {
        type: "open",
        item: { kind: "document", documentId: "manual" },
        place: { pageFrom: 25 },
        preview: true,
        where: { in: "beside" },
      },
      { quiet: true },
    );
    let rejectSecond: ((error: Error) => void) | undefined;
    bridge.changeLayout.mockImplementationOnce(
      () =>
        new Promise<WindowLayout>((_, reject) => {
          rejectSecond = reject;
        }),
    );
    const second = store.getState().changeLayout(
      {
        type: "open",
        item: { kind: "document", documentId: "manual" },
        place: { pageFrom: 35 },
        preview: true,
        where: { in: "beside" },
      },
      { quiet: true },
    );

    answer(0, docAt(25, 2));
    await first;
    expect(store.getState().layout?.groups[0]?.tabs[0]?.place?.pageFrom).toBe(1);
    rejectSecond?.(new Error("refused"));
    expect(await second).toBeNull();
    expect(store.getState().layout?.groups[0]?.tabs[0]?.place?.pageFrom).toBe(25);
  });
});

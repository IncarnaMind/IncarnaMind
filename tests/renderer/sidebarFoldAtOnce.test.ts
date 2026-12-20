import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_ASSISTANT, type LayoutChange, type WindowLayout } from "../../src/core/api";
import { isViewerBesideNote, predictViewerBesideNote } from "../../src/shared/sidebarFold";

const methods = new Map<string, ReturnType<typeof vi.fn>>();
const listeners = new Map<string, ((payload: unknown) => void)[]>();
const bridge = new Proxy(
  {
    on(event: string, listener: (payload: unknown) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return () => undefined;
    },
  },
  {
    get(target, name: string) {
      if (name === "on") return target.on;
      let fn = methods.get(name);
      if (!fn) {
        fn = vi.fn(async () => undefined);
        methods.set(name, fn);
      }
      return fn;
    },
  },
);

const method = (name: string) => {
  (bridge as unknown as Record<string, unknown>)[name];
  return methods.get(name) as ReturnType<typeof vi.fn>;
};

const noteOnlyLayout = (): WindowLayout => ({
  focusedGroupId: "g-note",
  groups: [
    {
      id: "g-note",
      width: 1,
      activeTabId: "t-note",
      tabs: [
        {
          id: "t-note",
          item: { kind: "mind", mindId: "m-1" },
          pinned: false,
          preview: false,
          place: null,
          opened: 1,
        },
      ],
    },
  ],
  assistant: DEFAULT_ASSISTANT,
  reopenable: 0,
  conversationId: null,
  sidebarHidden: false,
  sidebarWidth: 248,
});

const viewerBesideLayout = (): WindowLayout => ({
  focusedGroupId: "g-note",
  groups: [
    {
      id: "g-doc",
      width: 0.5,
      activeTabId: "t-doc",
      tabs: [
        {
          id: "t-doc",
          item: { kind: "document", documentId: "d-1" },
          pinned: false,
          preview: true,
          place: null,
          opened: 1,
        },
      ],
    },
    {
      id: "g-note",
      width: 0.5,
      activeTabId: "t-note",
      tabs: [
        {
          id: "t-note",
          item: { kind: "mind", mindId: "m-1" },
          pinned: false,
          preview: false,
          place: null,
          opened: 1,
        },
      ],
    },
  ],
  assistant: DEFAULT_ASSISTANT,
  reopenable: 0,
  conversationId: null,
  sidebarHidden: false,
  sidebarWidth: 248,
});

let useAppStore: typeof import("../../src/renderer/src/store").useAppStore;
const originalWindow = globalThis.window;

beforeAll(async () => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      innerWidth: 1440,
      innerHeight: 900,
      location: { search: "" },
      incarnamind: bridge,
      incarnamindFiles: { titleBar: "standard", setSidebarHidden: () => undefined },
    },
  });
  Object.defineProperty(globalThis, "incarnamind", { configurable: true, value: bridge });
  Object.defineProperty(globalThis, "incarnamindFiles", {
    configurable: true,
    value: { titleBar: "standard", setSidebarHidden: () => undefined },
  });
  ({ useAppStore } = await import("../../src/renderer/src/store"));
});

afterAll(() => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
});

beforeEach(() => {
  methods.clear();
  useAppStore.setState({
    layout: noteOnlyLayout(),
    optimisticViewerBesideNote: null,
  });
});

function effectiveViewerBesideNote(): boolean {
  const { layout, optimisticViewerBesideNote } = useAppStore.getState();
  if (optimisticViewerBesideNote !== null) return optimisticViewerBesideNote;
  return layout ? isViewerBesideNote(layout, false) : false;
}

describe("optimistic sidebar fold and unfold (D76)", () => {
  test("opening a Document beside a Note folds the sidebar before core.changeLayout resolves", async () => {
    let resolveIpc!: (layout: WindowLayout) => void;
    method("changeLayout").mockImplementation(
      () =>
        new Promise<WindowLayout>((resolve) => {
          resolveIpc = resolve;
        }),
    );

    expect(effectiveViewerBesideNote()).toBe(false);
    const pending = useAppStore
      .getState()
      .openDocument(
        { documentId: "d-1", pageFrom: 1, pageTo: 1 },
        { as: "citation", from: "g-note" },
      );

    // Fold must already be applied synchronously while core.changeLayout IPC is still held open.
    expect(useAppStore.getState().optimisticViewerBesideNote).toBe(true);
    expect(effectiveViewerBesideNote()).toBe(true);
    expect(method("changeLayout")).toHaveBeenCalledTimes(1);

    resolveIpc(viewerBesideLayout());
    await pending;

    expect(useAppStore.getState().optimisticViewerBesideNote).toBe(null);
    expect(effectiveViewerBesideNote()).toBe(true);
  });

  test("closing the Document viewer unfolds the sidebar before core.changeLayout resolves", async () => {
    useAppStore.setState({ layout: viewerBesideLayout(), optimisticViewerBesideNote: null });
    let resolveIpc!: (layout: WindowLayout) => void;
    method("changeLayout").mockImplementation(
      () =>
        new Promise<WindowLayout>((resolve) => {
          resolveIpc = resolve;
        }),
    );

    expect(effectiveViewerBesideNote()).toBe(true);
    const pending = useAppStore.getState().changeLayout({ type: "close", tabId: "t-doc" });

    // Unfold must already be applied synchronously while core.changeLayout IPC is still held open.
    expect(useAppStore.getState().optimisticViewerBesideNote).toBe(false);
    expect(effectiveViewerBesideNote()).toBe(false);

    resolveIpc(noteOnlyLayout());
    await pending;

    expect(useAppStore.getState().optimisticViewerBesideNote).toBe(null);
    expect(effectiveViewerBesideNote()).toBe(false);
  });

  test("failed layout save logs with context, does not undo the fold or unfold, and restart restores saved layout", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      method("changeLayout").mockRejectedValueOnce(new Error("SQLITE_BUSY"));

      const result = await useAppStore
        .getState()
        .openDocument({ documentId: "d-1" }, { as: "citation", from: "g-note" });
      expect(result).toBeNull();
      expect(effectiveViewerBesideNote()).toBe(true);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("optimistic sidebar fold"),
        expect.any(Error),
      );

      // On restart, loadLayout reads the saved layout from core as the single source of truth.
      method("getLayout").mockResolvedValueOnce(noteOnlyLayout());
      await useAppStore.getState().loadLayout();
      expect(useAppStore.getState().optimisticViewerBesideNote).toBe(null);
      expect(effectiveViewerBesideNote()).toBe(false);

      // Same for unfold failure: keep unfolded on screen and log with context.
      useAppStore.setState({ layout: viewerBesideLayout(), optimisticViewerBesideNote: null });
      method("changeLayout").mockRejectedValueOnce(new Error("SQLITE_READONLY"));
      const closeResult = await useAppStore
        .getState()
        .changeLayout({ type: "close", tabId: "t-doc" });
      expect(closeResult).toBeNull();
      expect(effectiveViewerBesideNote()).toBe(false);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("optimistic sidebar unfold"),
        expect.any(Error),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("predictViewerBesideNote handles open, close, closeGroup, behind, and merged mode accurately", () => {
    const noteOnly = noteOnlyLayout();
    const beside = viewerBesideLayout();

    const openSide: LayoutChange = {
      type: "open",
      item: { kind: "document", documentId: "d-1" },
      where: { in: "side", from: "g-note" },
    };
    expect(predictViewerBesideNote(noteOnly, openSide, false)).toBe(true);
    expect(predictViewerBesideNote(noteOnly, openSide, true)).toBe(false);
    expect(predictViewerBesideNote(noteOnly, { ...openSide, behind: true }, false)).toBeNull();

    expect(predictViewerBesideNote(beside, { type: "close", tabId: "t-doc" }, false)).toBe(false);
    expect(predictViewerBesideNote(beside, { type: "closeGroup", groupId: "g-doc" }, false)).toBe(
      false,
    );
    expect(predictViewerBesideNote(beside, { type: "close", tabId: "t-note" }, false)).toBe(false);
  });
});

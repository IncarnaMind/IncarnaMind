import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_ASSISTANT, type LayoutChange, type WindowLayout } from "../../src/core/api";
import { isSourceBeside, predictSourceBeside } from "../../src/shared/sidebarFold";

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
let useSidebarControl: typeof import("../../src/renderer/src/useSidebarControl").useSidebarControl;
let createRoot: typeof import("react-dom/client").createRoot;
const originalWindow = globalThis.window;
const originalDocument = globalThis.document;

beforeAll(async () => {
  const dom = new DOMParser().parseFromString(
    "<!doctype html><html><body></body></html>",
    "text/html",
  );
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom });
  Object.defineProperty(globalThis, "HTMLElement", {
    configurable: true,
    value: dom.defaultView?.HTMLElement ?? globalThis.HTMLElement,
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      innerWidth: 1440,
      innerHeight: 900,
      location: { search: "" },
      document: dom,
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
  ({ useSidebarControl } = await import("../../src/renderer/src/useSidebarControl"));
  ({ createRoot } = await import("react-dom/client"));
});

afterAll(() => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  Object.defineProperty(globalThis, "document", { configurable: true, value: originalDocument });
});

beforeEach(() => {
  methods.clear();
  useAppStore.setState({
    layout: noteOnlyLayout(),
    optimisticSourceBeside: null,
  });
});

function effectiveViewerBesideNote(): boolean {
  const { layout, optimisticSourceBeside } = useAppStore.getState();
  if (optimisticSourceBeside !== null) return optimisticSourceBeside;
  return layout ? isSourceBeside(layout, false) : false;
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
    expect(useAppStore.getState().optimisticSourceBeside).toBe(true);
    expect(effectiveViewerBesideNote()).toBe(true);
    expect(method("changeLayout")).toHaveBeenCalledTimes(1);

    resolveIpc(viewerBesideLayout());
    await pending;

    expect(useAppStore.getState().optimisticSourceBeside).toBe(null);
    expect(effectiveViewerBesideNote()).toBe(true);
  });

  test("closing the Document viewer unfolds the sidebar before core.changeLayout resolves", async () => {
    useAppStore.setState({ layout: viewerBesideLayout(), optimisticSourceBeside: null });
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
    expect(useAppStore.getState().optimisticSourceBeside).toBe(false);
    expect(effectiveViewerBesideNote()).toBe(false);

    resolveIpc(noteOnlyLayout());
    await pending;

    expect(useAppStore.getState().optimisticSourceBeside).toBe(null);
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
      expect(useAppStore.getState().optimisticSourceBeside).toBe(null);
      expect(effectiveViewerBesideNote()).toBe(false);

      // Same for unfold failure: keep unfolded on screen and log with context.
      useAppStore.setState({ layout: viewerBesideLayout(), optimisticSourceBeside: null });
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

  test("predictSourceBeside handles open, close, closeGroup, behind, and merged mode accurately", () => {
    const noteOnly = noteOnlyLayout();
    const beside = viewerBesideLayout();

    const openSide: LayoutChange = {
      type: "open",
      item: { kind: "document", documentId: "d-1" },
      where: { in: "side", from: "g-note" },
    };
    expect(predictSourceBeside(noteOnly, openSide, false)).toBe(true);
    expect(predictSourceBeside(noteOnly, openSide, true)).toBe(false);
    // Opening behind in a new side group still activates the sole tab in that new group,
    // whereas opening behind in the same group keeps the Note active.
    expect(predictSourceBeside(noteOnly, { ...openSide, behind: true }, false)).toBe(true);
    expect(
      predictSourceBeside(
        noteOnly,
        { type: "open", item: { kind: "document", documentId: "d-1" }, behind: true },
        false,
      ),
    ).toBe(false);
    expect(predictSourceBeside(noteOnly, { type: "reopen" }, false)).toBeNull();

    expect(predictSourceBeside(beside, { type: "close", tabId: "t-doc" }, false)).toBe(false);
    expect(predictSourceBeside(beside, { type: "closeGroup", groupId: "g-doc" }, false)).toBe(
      false,
    );
    expect(predictSourceBeside(beside, { type: "close", tabId: "t-note" }, false)).toBe(false);
  });

  // protects=a source beside a checked file folds the sidebar, as it does beside a Note, and closing
  // it brings the sidebar back; fails_when=only a Note counts, or a lone Document does; no_claim=the
  // slide itself.
  test("a source beside a checked Document folds the sidebar until it closes", () => {
    const beside = viewerBesideLayout();
    const checked: WindowLayout = {
      ...beside,
      groups: beside.groups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) =>
          tab.item.kind === "mind"
            ? { ...tab, item: { kind: "document" as const, documentId: "d-draft" } }
            : tab,
        ),
      })),
    };
    expect(isSourceBeside(checked, false)).toBe(true);
    expect(isSourceBeside(checked, true)).toBe(false);
    expect(predictSourceBeside(checked, { type: "close", tabId: "t-doc" }, false)).toBe(false);
  });

  test("earlier open resolving after a newer switch-away does not revert the optimistic unfold", async () => {
    const noteAndLibrary: WindowLayout = {
      ...noteOnlyLayout(),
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
            {
              id: "t-lib",
              item: { kind: "library" },
              pinned: false,
              preview: false,
              place: null,
              opened: 1,
            },
          ],
        },
      ],
    };
    useAppStore.setState({ layout: noteAndLibrary, optimisticSourceBeside: null });
    const resolvers: ((layout: WindowLayout) => void)[] = [];
    method("changeLayout").mockImplementation(
      () =>
        new Promise<WindowLayout>((resolve) => {
          resolvers.push(resolve);
        }),
    );

    const openPending = useAppStore
      .getState()
      .openDocument({ documentId: "d-1" }, { as: "citation", from: "g-note" });
    expect(effectiveViewerBesideNote()).toBe(true);

    const showPending = useAppStore.getState().changeLayout({ type: "show", tabId: "t-lib" });
    expect(effectiveViewerBesideNote()).toBe(false);

    // Earlier open resolves first: must NOT clear the newer optimistic unfold.
    resolvers[0]?.(viewerBesideLayout());
    await openPending;
    expect(effectiveViewerBesideNote()).toBe(false);

    // Newer show resolves: clears optimistic state and stays unfolded.
    const [firstGroup] = noteAndLibrary.groups;
    expect(firstGroup).toBeDefined();
    if (!firstGroup) return;
    resolvers[1]?.({
      ...noteAndLibrary,
      groups: [{ ...firstGroup, activeTabId: "t-lib" }],
    });
    await showPending;
    expect(useAppStore.getState().optimisticSourceBeside).toBe(null);
    expect(effectiveViewerBesideNote()).toBe(false);
  });

  test("useSidebarControl folds and unfolds in the DOM before core.changeLayout resolves", async () => {
    const slides: boolean[] = [];
    function SidebarHarness() {
      const layout = useAppStore((s) => s.layout);
      const optimistic = useAppStore((s) => s.optimisticSourceBeside);
      const sourceBeside =
        optimistic !== null ? optimistic : layout ? isSourceBeside(layout, false) : false;
      const sidebar = useSidebarControl(layout?.sidebarHidden ?? false, sourceBeside, (shows) => {
        slides.push(shows);
      });
      return createElement("div", {
        "data-testid": "workbench",
        "data-sidebar-hidden": sidebar.hidden ? "true" : undefined,
      });
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(SidebarHarness));
      });
      const workbench = () => host.querySelector('[data-testid="workbench"]');
      expect(workbench()?.getAttribute("data-sidebar-hidden")).toBeNull();

      let resolveOpen!: (layout: WindowLayout) => void;
      method("changeLayout").mockImplementationOnce(
        () =>
          new Promise<WindowLayout>((resolve) => {
            resolveOpen = resolve;
          }),
      );

      let openPromise!: Promise<WindowLayout | null>;
      await act(async () => {
        openPromise = useAppStore
          .getState()
          .openDocument({ documentId: "d-1" }, { as: "citation", from: "g-note" });
      });

      // DOM must already be folded while core.changeLayout IPC is still pending.
      expect(workbench()?.getAttribute("data-sidebar-hidden")).toBe("true");
      expect(slides).toEqual([false]);

      await act(async () => {
        resolveOpen(viewerBesideLayout());
        await openPromise;
      });
      expect(workbench()?.getAttribute("data-sidebar-hidden")).toBe("true");
      // Confirming the layout must NOT trigger a second slide.
      expect(slides).toEqual([false]);

      let resolveClose!: (layout: WindowLayout) => void;
      method("changeLayout").mockImplementationOnce(
        () =>
          new Promise<WindowLayout>((resolve) => {
            resolveClose = resolve;
          }),
      );

      let closePromise!: Promise<WindowLayout | null>;
      await act(async () => {
        closePromise = useAppStore.getState().changeLayout({ type: "close", tabId: "t-doc" });
      });

      // DOM must already be unfolded while close IPC is still pending.
      expect(workbench()?.getAttribute("data-sidebar-hidden")).toBeNull();
      expect(slides).toEqual([false, true]);

      await act(async () => {
        resolveClose(noteOnlyLayout());
        await closePromise;
      });
      expect(workbench()?.getAttribute("data-sidebar-hidden")).toBeNull();
      expect(slides).toEqual([false, true]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});

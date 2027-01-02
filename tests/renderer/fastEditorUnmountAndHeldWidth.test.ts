import { DOMParser } from "linkedom";
import { act, createElement, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useFastEditorUnmount } from "../../src/renderer/src/editor/fastEditorUnmount";

let root: Root | null = null;
let container: HTMLElement;

beforeEach(() => {
  vi.resetModules();
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  const bridge = new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name) =>
        name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    navigator: { languages: ["en-US"], platform: "MacIntel", userAgent: "node" },
    IS_REACT_ACT_ENVIRONMENT: true,
    incarnamind: bridge,
    incarnamindFiles: bridge,
  })) {
    vi.stubGlobal(name, value);
  }
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  container.remove();
  vi.unstubAllGlobals();
});

describe("useFastEditorUnmount", () => {
  test("marks an undestroyed editor keepAlive on layout unmount before child unmount runs", async () => {
    const fakeEditor = { isDestroyed: false, keepAlive: undefined as boolean | undefined };
    let childSawKeepAlive: boolean | undefined;

    function Child() {
      useLayoutEffect(
        () => () => {
          childSawKeepAlive = fakeEditor.keepAlive;
        },
        [],
      );
      return createElement("div");
    }

    function Parent() {
      useFastEditorUnmount(fakeEditor as never);
      return createElement(Child);
    }

    await act(() => {
      root?.render(createElement(Parent));
    });
    expect(fakeEditor.keepAlive).toBe(false);

    await act(() => {
      root?.render(null);
    });
    expect(fakeEditor.keepAlive).toBe(true);
    expect(childSawKeepAlive).toBe(true);
  });
});

describe("CheckButton useHeldWidth dependencies", () => {
  test("does not re-measure getBoundingClientRect on unrelated re-renders with identical view props", async () => {
    const { CheckButton } = await import("../../src/renderer/src/editor/CheckButton");
    const baseView = {
      kind: "checking" as const,
      mark: "running" as const,
      tone: "neutral" as const,
      words: "Checking 10/100…",
      count: null,
      short: null,
      title: "Checking 10/100…",
      widest: "Checking 100/100…",
      fresh: true,
      outdated: false,
      disabled: false,
    };
    const onPress = vi.fn();
    const onStop = vi.fn();

    await act(() => {
      root?.render(
        createElement(CheckButton, {
          view: baseView,
          open: false,
          onPress,
          onStop,
          place: "line",
        }),
      );
    });

    const span = container.querySelector<HTMLElement>('[data-testid="note-check-line"]');
    expect(span).not.toBeNull();
    const rectSpy = vi.spyOn(span as HTMLElement, "getBoundingClientRect").mockReturnValue({
      width: 140,
      height: 24,
      top: 0,
      left: 0,
      bottom: 24,
      right: 140,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    await act(() => {
      root?.render(
        createElement(CheckButton, {
          view: { ...baseView },
          open: false,
          onPress,
          onStop,
          place: "line",
        }),
      );
    });
    expect(rectSpy).toHaveBeenCalledTimes(0);

    await act(() => {
      root?.render(
        createElement(CheckButton, {
          view: { ...baseView, words: "Checking 20/100…" },
          open: false,
          onPress,
          onStop,
          place: "line",
        }),
      );
    });
    expect(rectSpy).toHaveBeenCalledTimes(1);
  });

  test("skips synchronous getBoundingClientRect on subsequent running progress ticks once width is held and ResizeObserver is active", async () => {
    const { CheckButton } = await import("../../src/renderer/src/editor/CheckButton");
    const callbacks: ResizeObserverCallback[] = [];
    const OriginalRO = globalThis.ResizeObserver;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 148,
      height: 24,
      top: 0,
      left: 0,
      bottom: 24,
      right: 148,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const baseView = {
      kind: "checking" as const,
      mark: "running" as const,
      tone: "neutral" as const,
      words: "Checking 1/500…",
      count: null,
      short: null,
      title: "Checking 1/500…",
      widest: "Checking 500/500…",
      fresh: true,
      outdated: false,
      disabled: false,
    };
    const onPress = vi.fn();
    const onStop = vi.fn();
    try {
      await act(() => {
        root?.render(
          createElement(CheckButton, {
            view: baseView,
            open: false,
            onPress,
            onStop,
            place: "line",
          }),
        );
      });
      const initialCalls = rectSpy.mock.calls.length;
      expect(initialCalls).toBe(1);

      for (const words of ["Checking 2/500…", "Checking 3/500…", "Checking 10/500…"]) {
        await act(() => {
          root?.render(
            createElement(CheckButton, {
              view: { ...baseView, words },
              open: false,
              onPress,
              onStop,
              place: "line",
            }),
          );
        });
      }
      expect(rectSpy.mock.calls.length).toBe(initialCalls);

      // ResizeObserver growth still widens --note-check-held without a synchronous layout read.
      const span = container.querySelector<HTMLElement>('[data-testid="note-check-line"]');
      await act(() => {
        callbacks[0]?.(
          [
            {
              borderBoxSize: [{ inlineSize: 162, blockSize: 24 }],
              contentRect: { width: 162 } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
      });
      expect(span?.style.getPropertyValue("--note-check-held")).toBe("162px");

      // Finishing the run (kind/onStop change) still measures once synchronously.
      await act(() => {
        root?.render(
          createElement(CheckButton, {
            view: { ...baseView, kind: "checked", mark: "checked", words: "Checked" },
            open: false,
            onPress,
            onStop: null,
            place: "line",
          }),
        );
      });
      expect(rectSpy.mock.calls.length).toBe(initialCalls + 1);
    } finally {
      rectSpy.mockRestore();
      globalThis.ResizeObserver = OriginalRO;
    }
  });
});

describe("useMountedTurns progressive older-turn mounting", () => {
  test("mounts newest 4 turns and jumped-to turn immediately, then promotes older turns in idle batches", async () => {
    const { useMountedTurns } = await import(
      "../../src/renderer/src/components/noteAsk/useMountedTurns"
    );
    const turns = Array.from({ length: 12 }, (_, index) => ({
      id: `turn-${index + 1}`,
      outcome: "landed",
      checkDoc: null,
    }));
    const snapshots: Array<boolean[]> = [];

    function Harness({ at }: { at: string | null }) {
      const { isMounted } = useMountedTurns("conv-1:mind-1", turns as never, at);
      snapshots.push(turns.map((turn, index) => isMounted(turn as never, index)));
      return createElement("div");
    }

    await act(() => {
      root?.render(createElement(Harness, { at: "turn-2" }));
    });
    // Initial render: newest 4 (indices 8..11) + jumped-to turn-2 (index 1) mounted at once.
    expect(snapshots[0]).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
    ]);

    // After idle slices settle, every older turn is promoted.
    for (let step = 0; step < 5; step += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    }
    expect(snapshots.at(-1)).toEqual(Array(12).fill(true));
  });

  test("keeps previously mounted turns mounted when a conversation grows from 6 to 7 turns", async () => {
    const { useMountedTurns } = await import(
      "../../src/renderer/src/components/noteAsk/useMountedTurns"
    );
    const makeTurns = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `turn-${index + 1}`,
        outcome: "landed",
        checkDoc: null,
      }));
    const snapshots: Array<boolean[]> = [];

    function Harness({ list }: { list: ReturnType<typeof makeTurns> }) {
      const { isMounted } = useMountedTurns("conv-grow:mind-1", list as never, null);
      snapshots.push(list.map((turn, index) => isMounted(turn as never, index)));
      return createElement("div");
    }

    const six = makeTurns(6);
    await act(() => {
      root?.render(createElement(Harness, { list: six }));
    });
    expect(snapshots.at(-1)).toEqual(Array(6).fill(true));

    const seven = makeTurns(7);
    await act(() => {
      root?.render(createElement(Harness, { list: seven }));
    });
    // None of the 6 turns already drawn in full may revert to static.
    expect(snapshots.at(-1)).toEqual(Array(7).fill(true));
  });

  test("keeps a jumped-to old turn mounted after jumping to another old turn", async () => {
    const { useMountedTurns } = await import(
      "../../src/renderer/src/components/noteAsk/useMountedTurns"
    );
    const turns = Array.from({ length: 12 }, (_, index) => ({
      id: `turn-${index + 1}`,
      outcome: "landed",
      checkDoc: null,
    }));
    const snapshots: Array<boolean[]> = [];

    function Harness({ at }: { at: string | null }) {
      const { isMounted } = useMountedTurns("conv-jump:mind-1", turns as never, at);
      snapshots.push(turns.map((turn, index) => isMounted(turn as never, index)));
      return createElement("div");
    }

    await act(() => {
      root?.render(createElement(Harness, { at: "turn-2" }));
    });
    expect(snapshots.at(-1)?.[1]).toBe(true);

    await act(() => {
      root?.render(createElement(Harness, { at: "turn-5" }));
    });
    // Both turn-2 (mounted before) and turn-5 (jumped to now) remain mounted in full.
    expect(snapshots.at(-1)?.[1]).toBe(true);
    expect(snapshots.at(-1)?.[4]).toBe(true);
  });
});

describe("StaticReply placeholder and IntersectionObserver promotion", () => {
  test("renders an invisible aria-hidden pre-wrap placeholder and promotes via observeTurn", async () => {
    const { StaticReply } = await import("../../src/renderer/src/components/noteAsk/StaticReply");
    const observed: Array<{ turnId: string; el: HTMLElement }> = [];
    const unobserved: string[] = [];
    const observeTurn = (turnId: string, el: HTMLElement) => {
      observed.push({ turnId, el });
      return () => unobserved.push(turnId);
    };
    const sample = "Line one\n\nLine two";

    await act(() => {
      root?.render(createElement(StaticReply, { text: sample, turnId: "turn-3", observeTurn }));
    });

    const placeholder = container?.querySelector<HTMLElement>('[data-static-reply="true"]');
    expect(placeholder).not.toBeNull();
    expect(placeholder?.getAttribute("aria-hidden")).toBe("true");
    expect(placeholder?.style.visibility).toBe("hidden");
    expect(placeholder?.style.whiteSpace).toBe("pre-wrap");
    expect(placeholder?.textContent).toBe(sample);
    expect(observed).toHaveLength(1);
    expect(observed[0]?.turnId).toBe("turn-3");

    await act(() => {
      root?.unmount();
      root = null;
    });
    expect(unobserved).toEqual(["turn-3"]);
  });
});

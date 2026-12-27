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
});

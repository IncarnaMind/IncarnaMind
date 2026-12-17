import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CheckItem, CheckItemState } from "../../src/core/api";
import type { AllItem } from "../../src/renderer/src/allItems";

const checkStatesMock = vi.fn<(items: readonly CheckItem[]) => Promise<CheckItemState[]>>();
const onMock = vi.fn<(...args: unknown[]) => () => void>(() => () => {});

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    checkStates: (items: readonly CheckItem[]) => checkStatesMock(items),
    on: (...args: unknown[]) => onMock(...args),
  },
}));

const { resetAllCheckStatesCache, useAllCheckStates } = await import(
  "../../src/renderer/src/components/all/useAllCheckStates"
);

function noteItem(id: string): AllItem {
  return {
    key: `mind:${id}`,
    ref: { kind: "mind", id },
    name: `Note ${id}`,
    kind: "note",
    folderId: null,
    linkedFolderId: null,
    placeId: null,
    tagIds: [],
    madeBy: null,
    added: false,
    contentHash: null,
    canvasVersion: null,
    addedAt: "2026-12-01T00:00:00.000Z",
    changedAt: "2026-12-01T00:00:00.000Z",
    meetingMs: null,
    status: null,
  };
}

function checkedState(id: string): CheckItemState {
  return {
    item: { kind: "note", mindId: id },
    targetId: id,
    kind: "checked",
    done: 3,
    total: 3,
    look: 0,
    checkedAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("useAllCheckStates", () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    const document = new DOMParser().parseFromString(
      "<!doctype html><html><body></body></html>",
      "text/html",
    );
    const window = document.defaultView as unknown as Window & typeof globalThis;
    for (const [name, value] of Object.entries({
      document,
      window,
      HTMLElement: window.HTMLElement,
      Element: window.Element,
      Node: window.Node,
      IS_REACT_ACT_ENVIRONMENT: true,
    })) {
      vi.stubGlobal(name, value);
    }
    resetAllCheckStatesCache();
    checkStatesMock.mockReset();
    onMock.mockClear();
    container = globalThis.document.createElement("div");
    globalThis.document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("keeps the last known Check state while an item is redrawn across scroll and remount", async () => {
    vi.useFakeTimers();
    const a = noteItem("a");
    const b = noteItem("b");
    let latest: ReadonlyMap<string, CheckItemState> = new Map();

    function Probe({ drawn }: { drawn: readonly AllItem[] }) {
      latest = useAllCheckStates(drawn);
      return createElement("div", null, latest.get("mind:a")?.kind ?? "none");
    }

    checkStatesMock.mockResolvedValueOnce([checkedState("a")]);
    await act(async () => {
      root.render(createElement(Probe, { drawn: [a] }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.get("mind:a")?.kind).toBe("checked");

    // Scroll away to `b` and quickly back to `a` before the 150 ms settle window fires.
    checkStatesMock.mockResolvedValue([checkedState("b")]);
    await act(async () => {
      root.render(createElement(Probe, { drawn: [b] }));
    });
    await act(async () => {
      root.render(createElement(Probe, { drawn: [a] }));
    });
    expect(latest.get("mind:a")?.kind).toBe("checked");
    expect(container.textContent).toBe("checked");

    // Even a full unmount and remount (switching tabs or Grid/List) never shows `a` unchecked.
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    checkStatesMock.mockReturnValue(new Promise(() => {}));
    await act(async () => {
      root.render(createElement(Probe, { drawn: [a] }));
    });
    expect(latest.get("mind:a")?.kind).toBe("checked");
    expect(container.textContent).toBe("checked");
  });
});

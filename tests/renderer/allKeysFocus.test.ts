/**
 * Rapid keyboard navigation in All's list (#1741):
 *
 * When the target row is already in the DOM, `useAllKeys` focuses its opener synchronously rather
 * than deferring to `requestAnimationFrame`, so back-to-back keys (`Shift+↓`, `Shift+↑`, `↓`) never
 * read the stale focused row before the next frame fires; when a target row is virtualized off-screen,
 * a newer key cancels any pending frame so a stale rAF never steals focus back.
 */
import { DOMParser } from "linkedom";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AllItem } from "../../src/renderer/src/allItems";

const NAMES = ["Currents", "Estuaries", "Harbors", "Tides", "Waves"];

const makeItem = (name: string, index: number): AllItem => ({
  key: `document:doc-${index}`,
  ref: { kind: "document", id: `doc-${index}` },
  name,
  kind: "text",
  folderId: null,
  linkedFolderId: null,
  placeId: null,
  tagIds: [],
  madeBy: null,
  added: true,
  contentHash: `h-${index}`,
  canvasVersion: null,
  addedAt: "2026-01-01T00:00:00Z",
  changedAt: "2026-01-01T00:00:00Z",
  meetingMs: null,
  status: "ready",
});

const ITEMS = NAMES.map(makeItem);

describe("useAllKeys focus timing (#1741)", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  let queuedRafs: Map<number, FrameRequestCallback>;
  let nextRafId: number;

  beforeEach(() => {
    const doc = new DOMParser().parseFromString(
      "<!doctype html><html><body><div id='root'></div></body></html>",
      "text/html",
    );
    const win = doc.defaultView;
    let active: Element | null = doc.body;
    Object.defineProperty(doc, "activeElement", {
      configurable: true,
      get: () => active,
    });
    win.HTMLElement.prototype.focus = function focus() {
      active = this;
    };
    const bridge = new Proxy(
      { on: () => () => undefined },
      {
        get: (each, name) =>
          name in each ? each[name as keyof typeof each] : () => Promise.resolve([]),
      },
    );
    Object.assign(win, { incarnamind: bridge, incarnamindFiles: bridge });
    queuedRafs = new Map();
    nextRafId = 1;
    const raf = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      queuedRafs.set(id, cb);
      return id;
    };
    const cancelRaf = (id: number) => {
      queuedRafs.delete(id);
    };
    const globals: Record<string, unknown> = {
      window: win,
      document: doc,
      HTMLElement: win.HTMLElement,
      HTMLInputElement: win.HTMLInputElement,
      HTMLTextAreaElement: win.HTMLTextAreaElement,
      HTMLSelectElement: win.HTMLSelectElement,
      Element: win.Element,
      Event: win.Event,
      Node: win.Node,
      CSS: { escape: (value: string) => value.replace(/([^\w-])/g, "\\$1") },
      requestAnimationFrame: raf,
      cancelAnimationFrame: cancelRaf,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
    container = doc.getElementById("root") as HTMLElement;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mountHarness(mountedKeys: ReadonlySet<string>) {
    const [{ useAllKeys }, { useSelection, useSelectionOrder }] = await Promise.all([
      import("../../src/renderer/src/components/all/useAllKeys"),
      import("../../src/renderer/src/selection"),
    ]);
    useSelection.setState({
      surface: "library",
      items: [],
      anchor: null,
    });
    function Harness() {
      const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
      useSelectionOrder("library", () => ITEMS.map((each) => each.ref));
      const onKeyDown = useAllKeys(ITEMS, 1, scroller, () => undefined);
      return createElement(
        "div",
        { ref: setScroller, onKeyDown },
        ITEMS.filter((item) => mountedKeys.has(item.key)).map((item) =>
          createElement(
            "div",
            { key: item.key, "data-item": item.key },
            createElement("button", { type: "button", "data-all-open": "true" }, item.name),
          ),
        ),
      );
    }
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(Harness));
    });
    return { useSelection };
  }

  // protects=back-to-back arrow keys in All update focus synchronously before the next animation frame so Shift+↓, Shift+↓, Shift+↑, ↓ lands on row 3 instead of reading a stale activeElement (#1741); fails_when=focusAt waits for requestAnimationFrame on a mounted row
  test("moves focus synchronously across rapid Shift+Arrow and Arrow presses without waiting for rAF", async () => {
    const { useSelection } = await mountHarness(new Set(ITEMS.map((each) => each.key)));
    const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("[data-all-open]")];
    const keydown = (key: string, shiftKey = false) =>
      Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
        key,
        shiftKey,
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        repeat: false,
      });

    const press = (key: string, shiftKey = false) => {
      const target = document.activeElement as HTMLElement;
      target.dispatchEvent(keydown(key, shiftKey));
    };

    buttons()[1]?.focus();
    expect(document.activeElement).toBe(buttons()[1]);

    // Rapid sequence matching e2e/selection.spec.ts:138-150 with zero rAF flushes between keys.
    await act(async () => {
      press("ArrowDown", true);
      press("ArrowDown", true);
      press("ArrowUp", true);
      press("ArrowDown", false);
    });

    expect(document.activeElement?.textContent).toBe("Tides");
    expect(useSelection.getState().items.map((ref) => ref.id)).toEqual(["doc-1", "doc-2"]);
    expect(queuedRafs.size).toBe(0);
  });

  // protects=a later focusAt cancels a pending rAF waiting on an unmounted virtualized row so the stale frame never steals focus back; fails_when=pending rAFs are not cancelled
  test("cancels a pending off-screen focus rAF when a newer key targets a mounted row", async () => {
    await mountHarness(new Set(ITEMS.slice(0, 4).map((each) => each.key)));
    const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("[data-all-open]")];
    buttons()[3]?.focus();

    const dispatchKey = (key: string) => {
      (document.activeElement as HTMLElement).dispatchEvent(
        Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
          key,
          shiftKey: false,
          altKey: false,
          metaKey: false,
          ctrlKey: false,
          repeat: false,
        }),
      );
    };

    await act(async () => {
      dispatchKey("End");
    });
    // Row 4 is not yet mounted, so a single rAF wait is queued.
    expect(queuedRafs.size).toBe(1);

    // Before that rAF fires, the user presses ArrowUp to a mounted row (row 2).
    await act(async () => {
      dispatchKey("ArrowUp");
    });
    expect(document.activeElement?.textContent).toBe("Harbors");
    expect(queuedRafs.size).toBe(0);
  });
});

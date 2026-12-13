import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ItemVersion, ItemVersionList, VersionTarget } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

const mocks = vi.hoisted(() => ({
  listVersions: vi.fn(),
  putBackVersion: vi.fn(),
  reportError: vi.fn(),
  forget: vi.fn(),
  documents: [] as { id: string; kind: string }[],
  lastPopoverAnchor: null as HTMLElement | null,
  popoverCount: 0,
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    listVersions: mocks.listVersions,
    putBackVersion: mocks.putBackVersion,
  },
}));

vi.mock("../../src/renderer/src/i18n", () => ({
  useLanguage: () => "en",
  languageNow: () => "en",
  useT: () => (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate("en", key, params),
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: Object.assign(() => undefined, {
    getState: () => ({
      reportError: mocks.reportError,
      documents: mocks.documents,
    }),
  }),
}));

vi.mock("../../src/renderer/src/viewer/slides/handVersions", () => ({
  forget: (documentId: string) => mocks.forget(documentId),
}));

vi.mock("../../src/renderer/src/components/versions/VersionListPopover", () => ({
  VersionListPopover: ({ anchor, onClose }: { anchor: HTMLElement; onClose(): void }) => {
    mocks.lastPopoverAnchor = anchor;
    mocks.popoverCount += 1;
    return createElement("div", {
      "data-testid": "mock-version-popover",
      "data-anchor-id": anchor.dataset.testid ?? "",
      onClick: onClose,
    });
  },
}));

const AT = "2026-12-06T12:00:00.000Z";
const TARGET: VersionTarget = { kind: "mind", id: "mind-1" };

const VERSION_1: ItemVersion = {
  id: "v-1",
  number: 1,
  name: null,
  createdAt: AT,
  current: false,
  autosave: false,
  canPutBack: true,
  canCompare: true,
  canRename: false,
  actor: { kind: "original" },
  check: null,
};

const VERSION_2: ItemVersion = {
  id: "v-2",
  number: 2,
  name: null,
  createdAt: AT,
  current: true,
  autosave: false,
  canPutBack: false,
  canCompare: false,
  canRename: false,
  actor: { kind: "user" },
  check: null,
};

const LIST: ItemVersionList = {
  target: TARGET,
  storeKind: "mind",
  numbered: true,
  readOnlyHistory: false,
  versions: [VERSION_2, VERSION_1],
};

describe("VersionChip open signal, narrow-strip fallback, and deck put-back undo", () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    mocks.listVersions.mockReset().mockResolvedValue(LIST);
    mocks.putBackVersion.mockReset();
    mocks.reportError.mockReset();
    mocks.forget.mockReset();
    mocks.documents = [];
    mocks.lastPopoverAnchor = null;
    mocks.popoverCount = 0;

    const doc = new DOMParser().parseFromString(
      "<!doctype html><html><body></body></html>",
      "text/html",
    );
    const win = doc.defaultView as unknown as Window & typeof globalThis;
    for (const [name, value] of Object.entries({
      window: win,
      document: doc,
      HTMLElement: win.HTMLElement,
      Element: win.Element,
      Event: win.Event,
      Node: win.Node,
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      },
      IS_REACT_ACT_ENVIRONMENT: true,
    })) {
      vi.stubGlobal(name, value);
    }
    container = doc.createElement("div", {});
    doc.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    const { useVersionView } = await import(
      "../../src/renderer/src/components/versions/useVersions"
    );
    useVersionView.setState({ byTab: {}, openSignal: {} });
    const { useUndo } = await import("../../src/renderer/src/undo");
    useUndo.setState({ done: [], undone: [], aside: [], line: null, running: null, making: 0 });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("consumes the Versions open signal so remounting after switching tabs does not reopen the list", async () => {
    const { VersionChip } = await import("../../src/renderer/src/components/versions/VersionChip");
    const { useVersionView } = await import(
      "../../src/renderer/src/components/versions/useVersions"
    );

    await act(async () => {
      root.render(createElement(VersionChip, { tabId: "tab-1", target: TARGET }));
    });
    expect(container.querySelector('[data-testid="mock-version-popover"]')).toBeNull();

    await act(async () => {
      useVersionView.getState().requestOpen("tab-1");
    });
    expect(container.querySelector('[data-testid="mock-version-popover"]')).not.toBeNull();
    expect(useVersionView.getState().openSignal["tab-1"]).toBeUndefined();

    // Unmount (tab switch / remount) and mount again: the list stays closed until asked again.
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => {
      root.render(createElement(VersionChip, { tabId: "tab-1", target: TARGET }));
    });
    expect(container.querySelector('[data-testid="mock-version-popover"]')).toBeNull();
  });

  test("anchors the popover to the ⋯ menu button when the chip is hidden in a narrow strip or viewer header", async () => {
    const { VersionChip } = await import("../../src/renderer/src/components/versions/VersionChip");
    const { useVersionView } = await import(
      "../../src/renderer/src/components/versions/useVersions"
    );

    const renderWithMenu = async (wrapperClass: string, menuTestId: string, tabId: string) => {
      await act(async () => {
        root.render(
          createElement(
            "div",
            { className: wrapperClass },
            createElement(VersionChip, { tabId, target: TARGET }),
            createElement("button", { type: "button", "data-testid": menuTestId }, "⋯"),
          ),
        );
      });
      const chip = container.querySelector<HTMLElement>('[data-testid="version-chip"]');
      expect(chip).not.toBeNull();
      if (chip) {
        Object.defineProperty(chip, "checkVisibility", {
          configurable: true,
          value: () => false,
        });
      }
      await act(async () => {
        useVersionView.getState().requestOpen(tabId);
      });
      return container
        .querySelector<HTMLElement>('[data-testid="mock-version-popover"]')
        ?.getAttribute("data-anchor-id");
    };

    expect(await renderWithMenu("tab-strip", "page-menu", "tab-note")).toBe("page-menu");
    await act(async () => root.unmount());
    root = createRoot(container);
    expect(await renderWithMenu("viewer-header", "document-file-menu", "tab-doc")).toBe(
      "document-file-menu",
    );
  });

  test("putBackItemVersion runs deck put-back in turn, clears sitting state, and turns a failed deck undo into plain words", async () => {
    const { putBackItemVersion } = await import(
      "../../src/renderer/src/components/versions/useVersions"
    );
    const { makeInTurn, useUndo } = await import("../../src/renderer/src/undo");

    mocks.documents = [{ id: "deck-1", kind: "pptx" }];
    const order: string[] = [];
    let releaseFirstTurn!: () => void;
    const firstTurn = makeInTurn(
      () =>
        new Promise<void>((resolve) => {
          order.push("edit-start");
          releaseFirstTurn = () => {
            order.push("edit-end");
            resolve();
          };
        }),
    );

    mocks.putBackVersion
      .mockImplementationOnce(async () => {
        order.push("putBack");
        return {
          target: { kind: "document", id: "deck-1" },
          beforeVersionId: "kept-before",
          restoredVersionId: "v-1",
          newNumber: 3,
        };
      })
      .mockRejectedValueOnce(new Error("SQLITE_BUSY: raw internal error"));

    const putBackPromise = putBackItemVersion({ kind: "document", id: "deck-1" }, VERSION_1, true);
    await Promise.resolve();
    // Still queued behind the in-flight edit turn.
    expect(order).toEqual(["edit-start"]);
    releaseFirstTurn();
    await firstTurn;
    await putBackPromise;

    expect(order).toEqual(["edit-start", "edit-end", "putBack"]);
    expect(mocks.forget).toHaveBeenCalledWith("deck-1");

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await useUndo.getState().undo();
    errorSpy.mockRestore();

    const line = useUndo.getState().line;
    expect(line?.problem).toBeDefined();
    expect(line?.problem?.reason((key, params) => translate("en", key, params))).toBe(
      translate("en", "viewer.deck.undoRefused"),
    );
  });
});

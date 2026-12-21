import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ItemVersion, ItemVersionList, VersionTarget } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

const mocks = vi.hoisted(() => ({
  putBackVersion: vi.fn(),
  renameVersion: vi.fn(),
  reportError: vi.fn(),
  currentName: null as string | null,
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    putBackVersion: mocks.putBackVersion,
    renameVersion: mocks.renameVersion,
  },
}));

vi.mock("../../src/renderer/src/i18n", () => ({
  useLanguage: () => "en",
  languageNow: () => "en",
  useT: () => (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate("en", key, params),
}));

vi.mock("../../src/renderer/src/motion", () => ({
  enterFrom: () => {},
  useExitToward: () => {},
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: Object.assign(() => undefined, {
    getState: () => ({ reportError: mocks.reportError }),
  }),
}));

const AT_1 = "2026-12-06T12:00:00.000Z";
const AT_2 = "2026-12-06T11:30:00.000Z";
const AT_3 = "2026-12-06T11:15:00.000Z";
const AT_4 = "2026-12-06T11:00:00.000Z";

const NOTE_TARGET: VersionTarget = { kind: "mind", id: "mind-1" };

const makeVersion = (over: Partial<ItemVersion>): ItemVersion => ({
  id: "v-1",
  number: 1,
  name: null,
  createdAt: AT_1,
  current: false,
  autosave: false,
  canPutBack: true,
  canCompare: true,
  canRename: true,
  actor: { kind: "user" },
  check: null,
  ...over,
});

describe("One version list UI components", () => {
  let root: Root;
  let container: HTMLElement;
  let anchor: HTMLButtonElement;
  let focused: HTMLElement | null = null;

  beforeEach(async () => {
    mocks.putBackVersion.mockReset();
    mocks.renameVersion.mockReset();
    mocks.reportError.mockReset();
    mocks.currentName = null;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

    const doc = new DOMParser().parseFromString(
      "<!doctype html><html><body></body></html>",
      "text/html",
    );
    const win = doc.defaultView as unknown as Window & typeof globalThis;
    doc.documentElement.dataset.motion = "off";
    Object.assign(globalThis, {
      document: doc,
      window: win,
      HTMLElement: win.HTMLElement,
      Element: win.Element,
      Node: win.Node,
      Event: win.Event,
      KeyboardEvent: win.KeyboardEvent,
      MouseEvent: win.MouseEvent,
      PointerEvent: win.MouseEvent,
      DOMRect: class {
        constructor(
          public x = 0,
          public y = 0,
          public width = 0,
          public height = 0,
        ) {}
        get left() {
          return this.x;
        }
        get top() {
          return this.y;
        }
        get right() {
          return this.x + this.width;
        }
        get bottom() {
          return this.y + this.height;
        }
      },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      getComputedStyle: () =>
        ({
          display: "block",
          position: "static",
          overflow: "visible",
          overflowX: "visible",
          overflowY: "visible",
          transform: "none",
          getPropertyValue: () => "",
        }) as unknown as CSSStyleDeclaration,
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      },
      cancelAnimationFrame: () => {},
    });

    win.HTMLElement.prototype.showPopover = function showPopover() {
      this.setAttribute("data-popover-open", "true");
    };
    win.HTMLElement.prototype.hidePopover = function hidePopover() {
      this.removeAttribute("data-popover-open");
    };
    win.HTMLElement.prototype.focus = function focus() {
      focused = this;
    };
    win.HTMLElement.prototype.getBoundingClientRect = () =>
      ({ left: 40, top: 40, right: 140, bottom: 64, width: 100, height: 24 }) as DOMRect;
    const rawMatches = win.HTMLElement.prototype.matches;
    Object.defineProperty(win.HTMLElement.prototype, "matches", {
      configurable: true,
      value(this: HTMLElement, selector: string) {
        if (selector === ":popover-open") return this.hasAttribute("data-popover-open");
        return rawMatches.call(this, selector);
      },
    });
    Object.defineProperty(doc, "activeElement", {
      configurable: true,
      get: () => (focused?.isConnected ? focused : doc.body),
    });

    anchor = document.createElement("button");
    document.body.appendChild(anchor);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const { useUndo } = await import("../../src/renderer/src/undo");
    useUndo.setState({ done: [], undone: [] });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    focused = null;
  });

  test("folds consecutive unnamed autosaves and expands them on click without folding AI rows", async () => {
    const { VersionListPopover } = await import(
      "../../src/renderer/src/components/versions/VersionListPopover"
    );
    const list: ItemVersionList = {
      target: NOTE_TARGET,
      storeKind: "mind",
      numbered: true,
      readOnlyHistory: false,
      versions: [
        makeVersion({ id: "v-cur", number: 3, current: true, autosave: false, createdAt: AT_1 }),
        makeVersion({ id: "v-auto-2", number: null, autosave: true, createdAt: AT_2 }),
        makeVersion({ id: "v-auto-1", number: null, autosave: true, createdAt: AT_3 }),
        makeVersion({
          id: "v-ai",
          number: 2,
          autosave: false,
          createdAt: AT_4,
          actor: {
            kind: "ai",
            agent: "Claude Code",
            pairingId: "p-1",
            conversationId: null,
            request: "Add covenants",
          },
          check: { status: "checked" },
        }),
      ],
    };

    const selected: ItemVersion[] = [];
    await act(async () => {
      root.render(
        createElement(VersionListPopover, {
          anchor,
          target: NOTE_TARGET,
          list,
          activeVersionId: null,
          onSelect: (v) => selected.push(v),
          onClose: () => {},
        }),
      );
    });

    // Initially only 2 top-level rows (v-cur + v-ai) and one fold toggle for the 2 autosaves.
    expect(container.querySelectorAll('[data-testid="version-row"]').length).toBe(2);
    const foldToggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="version-fold-toggle"]',
    );
    expect(foldToggle?.textContent).toContain("2 more autosaves");
    expect(container.querySelector('[data-testid="version-check-badge"]')?.textContent).toBe(
      "Checked",
    );
    const aiMeta = container.querySelector('[data-version-id="v-ai"] .version-row-meta');
    expect(aiMeta?.querySelector(".version-row-actor")?.textContent).toContain("Add covenants");
    expect(aiMeta?.querySelector(".version-row-time")?.textContent).toMatch(/^ · /);
    expect(aiMeta?.getAttribute("title")).toBe(aiMeta?.textContent);

    // Clicking the fold toggle reveals both folded autosaves.
    await act(async () => {
      foldToggle?.click();
    });
    expect(container.querySelectorAll('[data-testid="version-row"]').length).toBe(4);
    expect(container.querySelector('[data-testid="version-folded-list"]')).not.toBeNull();

    // Selecting the AI row passes it to onSelect.
    const aiRow = container.querySelector<HTMLButtonElement>(
      '[data-version-id="v-ai"] button.version-row',
    );
    await act(async () => {
      aiRow?.click();
    });
    expect(selected.map((v) => v.id)).toEqual(["v-ai"]);
  });

  test("read-only PDF list shows footer explanation and top bar hides Put back", async () => {
    const { VersionListPopover } = await import(
      "../../src/renderer/src/components/versions/VersionListPopover"
    );
    const { VersionTopBar } = await import(
      "../../src/renderer/src/components/versions/VersionTopBar"
    );
    const pdfVersion = makeVersion({
      id: "hash-old",
      number: null,
      current: false,
      canPutBack: false,
      canCompare: false,
      canRename: false,
      actor: { kind: "disk", citedCount: 2 },
    });
    const pdfList: ItemVersionList = {
      target: { kind: "document", id: "doc-1" },
      storeKind: "document",
      numbered: false,
      readOnlyHistory: true,
      versions: [
        makeVersion({
          id: "hash-cur",
          number: null,
          current: true,
          canPutBack: false,
          canCompare: false,
          canRename: false,
          actor: { kind: "disk", citedCount: 0 },
        }),
        pdfVersion,
      ],
    };

    await act(async () => {
      root.render(
        createElement(VersionListPopover, {
          anchor,
          target: pdfList.target,
          list: pdfList,
          activeVersionId: null,
          onSelect: () => {},
          onClose: () => {},
        }),
      );
    });
    expect(
      container.querySelector('[data-testid="version-readonly-footer"]')?.textContent,
    ).toContain("keep only their text");

    await act(async () => {
      root.render(
        createElement(VersionTopBar, {
          target: pdfList.target,
          version: pdfVersion,
          numbered: false,
          totalVersions: 2,
          comparing: false,
          onToggleCompare: () => {},
          onBack: () => {},
        }),
      );
    });
    expect(container.querySelector('[data-testid="version-bar-put-back"]')).toBeNull();
    expect(container.querySelector('[data-testid="version-bar-compare"]')).toBeNull();
    expect(container.querySelector('[data-testid="version-bar-back"]')).not.toBeNull();
  });

  test("Put back calls core.putBackVersion and pushes an Undo step; rename pushes an Undo step", async () => {
    const { VersionTopBar } = await import(
      "../../src/renderer/src/components/versions/VersionTopBar"
    );
    const { renameItemVersion } = await import(
      "../../src/renderer/src/components/versions/useVersions"
    );
    const { useUndo } = await import("../../src/renderer/src/undo");

    mocks.putBackVersion
      .mockResolvedValueOnce({ beforeVersionId: "before-1", restoredVersionId: "restored-1" })
      .mockResolvedValueOnce({ beforeVersionId: "after-undo-1", restoredVersionId: "before-1" });

    mocks.renameVersion.mockImplementation(
      async (_target: VersionTarget, versionId: string, name: string | null) => {
        const was = mocks.currentName;
        mocks.currentName = name;
        return { versionId, name, was };
      },
    );

    const onBack = vi.fn();
    const version = makeVersion({ id: "v-old", number: 2, current: false, canPutBack: true });
    await act(async () => {
      root.render(
        createElement(VersionTopBar, {
          target: NOTE_TARGET,
          version,
          numbered: true,
          totalVersions: 4,
          comparing: false,
          onToggleCompare: () => {},
          onBack,
        }),
      );
    });

    const putBackBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="version-bar-put-back"]',
    );
    await act(async () => {
      putBackBtn?.click();
      await Promise.resolve();
    });
    expect(mocks.putBackVersion).toHaveBeenCalledWith(NOTE_TARGET, "v-old");
    expect(onBack).toHaveBeenCalledTimes(1);

    // Undo puts back the before-version.
    await useUndo.getState().undo();
    expect(mocks.putBackVersion).toHaveBeenLastCalledWith(NOTE_TARGET, "before-1");

    // Rename + Undo restores the previous name.
    await renameItemVersion(NOTE_TARGET, "v-old", "Before CFO");
    expect(mocks.currentName).toBe("Before CFO");
    await useUndo.getState().undo();
    expect(mocks.currentName).toBeNull();
  });
});

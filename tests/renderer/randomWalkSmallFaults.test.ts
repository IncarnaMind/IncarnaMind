/**
 * Targeted regression tests for UI faults found by seeds 140-179:
 * - Point 1 (Seed 151): noteFootTop measures visible .meeting-foot-over above the Ask box
 * - Point 4 (Seed 161): Enter in ChangeCardFollowUp keeps focus on status, then back to input
 * - Point 5 (Seed 148): opening BlockHandle closes selection-menu; selection-menu stays hidden while block-actions is open
 * - Point 6 (Seed 148): pointerdown/mousedown on SlideEditor hit/edge buttons calls preventDefault so unnamed buttons never focus
 * - Point 7 (Seed 168): opening Settings closes open Popovers outside Settings
 * - Point 8 (Seed 179 small): HomePane scrolls off-screen home-ask-input into view instead of focusing with preventScroll=true
 * - Point 11 (Walk): stepLimitMs scales with character count while FREEZE_LIMIT_MS stays 1000 ms
 */
import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FREEZE_LIMIT_MS, STEP_LIMIT_MS, stepLimitMs } from "../../e2e/stress/walkEngine";

const page = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
Object.defineProperty(page, "implementation", { value: { createHTMLDocument: () => page } });
const view = page.defaultView;
const emptySelection = () => ({
  rangeCount: 0,
  anchorNode: null,
  anchorOffset: 0,
  focusNode: null,
  focusOffset: 0,
  isCollapsed: true,
  removeAllRanges() {},
  addRange() {},
  collapse() {},
  setBaseAndExtent() {},
});
Object.assign(view, { getSelection: emptySelection, reportError: () => undefined });
Object.defineProperty(page, "getSelection", { value: emptySelection, configurable: true });
Object.defineProperty(page, "defaultView", { value: view, configurable: true });

let trackedActiveElement: Element | null = page.body;
Object.defineProperty(page, "activeElement", {
  get: () => (trackedActiveElement?.isConnected ? trackedActiveElement : page.body),
  configurable: true,
});
const origElFocus = (view.HTMLElement.prototype as HTMLElement).focus;
(view.HTMLElement.prototype as HTMLElement).focus = function (options?: FocusOptions) {
  trackedActiveElement = this as unknown as Element;
  return origElFocus?.call(this, options);
};

const methods = new Proxy(
  {
    on: () => () => undefined,
    getAgentSettings: async () => ({ enabled: true, pairings: [], awaitingInstall: [] }),
    listAgentClients: async () => [],
  },
  {
    get: (each, name) =>
      name in each
        ? each[name as keyof typeof each]
        : String(name).startsWith("list")
          ? () => Promise.resolve([])
          : () => Promise.resolve(undefined),
  },
);
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });

const globals: Record<string, unknown> = {
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  MouseEvent: view.MouseEvent ?? view.Event,
  KeyboardEvent: view.KeyboardEvent ?? view.Event,
  CustomEvent: view.CustomEvent,
  Node: view.Node,
  MutationObserver: view.MutationObserver,
  getComputedStyle: () => ({
    paddingTop: "0",
    paddingBottom: "0",
    maxHeight: "none",
    fontStyle: "",
    fontWeight: "",
  }),
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => undefined,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  CSS: { escape: (value: string) => value },
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals)) {
  vi.stubGlobal(name, value);
}
vi.stubGlobal("navigator", {
  userAgent: "node",
  platform: "MacIntel",
  language: "en-US",
  languages: ["en-US"],
  clipboard: { writeText: async () => undefined },
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { noteFootTop } = await import("../../src/renderer/src/components/noteAsk/noteAskBox");
const { dismissPopoversOutside, registerNativePopover, unregisterNativePopover } = await import(
  "../../src/renderer/src/editor/Popover"
);
const { closeSelectionMenu, menuClosedOver } = await import(
  "../../src/renderer/src/editor/selectionDismissal"
);
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { useHomeView } = await import("../../src/renderer/src/home");
const { useAppStore } = await import("../../src/renderer/src/store");

const followUpPath = "../../src/renderer/src/editor/CardFollowUpRow.tsx";
const {
  ChangeCardFollowUp,
}: {
  ChangeCardFollowUp: (props: {
    mindId: string;
    card: { id: string; ids: string[]; request: string };
    summary: string;
    agent: string;
    pairingId: string;
    followUp: {
      phase: "sending" | "waiting" | "working";
      agent: string;
      problem: string | null;
    } | null;
    onClose(): void;
  }) => unknown;
} = await import(followUpPath);

const slideEditorPath = "../../src/renderer/src/viewer/slides/SlideEditor.tsx";
const {
  SlideEditor,
}: {
  SlideEditor: (props: Record<string, unknown>) => unknown;
} = await import(slideEditorPath);

const homePanePath = "../../src/renderer/src/components/home/HomePane.tsx";
const versionListPath = "../../src/renderer/src/components/versions/VersionListPopover.tsx";
const {
  VersionListPopover,
}: {
  VersionListPopover: (props: Record<string, unknown>) => unknown;
} = await import(versionListPath);
const { HomePane }: { HomePane: () => unknown } = await import(homePanePath);

afterEach(() => {
  document.body.innerHTML = "";
  trackedActiveElement = page.body;
  useHomeView.setState({ scrollTop: 0 });
  useAppStore.setState({ documents: [], minds: [], settingsOpen: false });
});

describe("Small faults found by seeds 140-179", () => {
  // Point 1 (Seed 151)
  test("noteFootTop returns the top of visible .meeting-foot-over and ignores it when empty", () => {
    const root = document.createElement("div");
    root.getBoundingClientRect = () =>
      ({ top: 0, bottom: 760, left: 0, right: 640, width: 640, height: 760 }) as DOMRect;
    const foot = document.createElement("div");
    foot.className = "note-ask-foot";
    const stack = document.createElement("div");
    stack.className = "meeting-foot-stack";
    stack.getBoundingClientRect = () =>
      ({ top: 700, bottom: 744, left: 16, right: 128, width: 112, height: 44 }) as DOMRect;
    const over = document.createElement("div");
    over.className = "meeting-foot-over";
    over.getBoundingClientRect = () =>
      ({ top: 612, bottom: 652, left: 16, right: 260, width: 244, height: 40 }) as DOMRect;
    stack.appendChild(over);
    foot.appendChild(stack);
    root.appendChild(foot);

    expect(noteFootTop(root)).toBe(612);

    over.getBoundingClientRect = () =>
      ({ top: 612, bottom: 612, left: 16, right: 16, width: 0, height: 0 }) as DOMRect;
    expect(noteFootTop(root)).toBe(700);
  });

  // Point 4 (Seed 161)
  test("ChangeCardFollowUp keeps focus on the status line while working and returns it to the input when done", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const props = {
      mindId: "mind-1",
      card: { id: "p-1", ids: ["p-1"], request: "req-1" },
      summary: "Replace line",
      agent: "Claude Code",
      pairingId: "pair-1",
      onClose: () => undefined,
    };

    await act(async () => {
      root.render(createElement(ChangeCardFollowUp as never, { ...props, followUp: null }));
    });
    const input = host.querySelector(
      '[data-testid="change-card-followup-input"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    input.focus();

    await act(async () => {
      root.render(
        createElement(ChangeCardFollowUp as never, {
          ...props,
          followUp: { phase: "working", agent: "Claude Code", problem: null },
        }),
      );
    });
    const status = host.querySelector(
      '[data-testid="change-card-followup-status"]',
    ) as HTMLDivElement;
    expect(status).not.toBeNull();
    expect(status.tabIndex).toBe(-1);
    // Focus stays inside the card on the status line, never dropping to document.body.
    expect(document.activeElement).toBe(status);

    await act(async () => {
      root.render(createElement(ChangeCardFollowUp as never, { ...props, followUp: null }));
    });
    const inputAfter = host.querySelector(
      '[data-testid="change-card-followup-input"]',
    ) as HTMLInputElement;
    expect(document.activeElement).toBe(inputAfter);

    // If the user explicitly moves focus elsewhere while working, finishing does not steal focus back.
    const elsewhere = document.createElement("input");
    document.body.appendChild(elsewhere);
    await act(async () => {
      root.render(
        createElement(ChangeCardFollowUp as never, {
          ...props,
          followUp: { phase: "working", agent: "Claude Code", problem: null },
        }),
      );
    });
    elsewhere.focus();
    await act(async () => {
      root.render(createElement(ChangeCardFollowUp as never, { ...props, followUp: null }));
    });
    expect(document.activeElement).toBe(elsewhere);

    await act(async () => {
      root.unmount();
    });
  });

  // Seed 160 step 269: reloading versions while VersionListPopover is open must not leave focus on document.body.
  test("VersionListPopover restores focus to the top row if reloading unmounts the focused version row", async () => {
    const host = document.createElement("div");
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    document.body.appendChild(host);
    const root = createRoot(host);
    const openSet = new WeakSet<Element>();
    const proto = view.HTMLElement.prototype as HTMLElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    };
    const origShow = proto.showPopover;
    const origHide = proto.hidePopover;
    const origMatches = proto.matches;
    const origClosest = proto.closest;
    proto.showPopover = function () {
      openSet.add(this as unknown as Element);
    };
    proto.hidePopover = function () {
      openSet.delete(this as unknown as Element);
    };
    Reflect.set(proto, "matches", function (this: Element, selector: string) {
      if (selector === ":popover-open") return openSet.has(this);
      return origMatches?.call(this, selector) ?? false;
    });
    Reflect.set(proto, "closest", function (this: Element, selector: string) {
      if (selector === ":popover-open") {
        let cur: Element | null = this;
        while (cur) {
          if (openSet.has(cur)) return cur;
          cur = cur.parentElement;
        }
        return null;
      }
      return origClosest?.call(this, selector) ?? null;
    });
    const makeVersion = (id: string, number: number, current: boolean, createdAt: string) => ({
      id,
      number,
      name: null,
      actor: "user",
      current,
      createdAt,
      canRename: true,
      check: null,
    });
    const target = { kind: "mind", id: "mind-v" };
    try {
      await act(async () => {
        root.render(
          createElement(VersionListPopover as never, {
            anchor,
            target,
            list: {
              target,
              storeKind: "mind",
              numbered: true,
              readOnlyHistory: false,
              versions: [makeVersion("v6", 6, true, "2027-01-02T07:00:00.000Z")],
            },
            activeVersionId: null,
            onSelect: () => undefined,
            onClose: () => undefined,
          }),
        );
      });
      const v6Button = host.querySelector('[data-version-id="v6"] button') as HTMLButtonElement;
      expect(v6Button).not.toBeNull();
      v6Button.focus();
      expect(document.activeElement).toBe(v6Button);

      // Simulate reload(true) returning a new head version v7 that replaces/folds v6.
      await act(async () => {
        root.render(
          createElement(VersionListPopover as never, {
            anchor,
            target,
            list: {
              target,
              storeKind: "mind",
              numbered: true,
              readOnlyHistory: false,
              versions: [makeVersion("v7", 7, true, "2027-01-02T07:01:00.000Z")],
            },
            activeVersionId: null,
            onSelect: () => undefined,
            onClose: () => undefined,
          }),
        );
      });
      const v7Button = host.querySelector('[data-version-id="v7"] button') as HTMLButtonElement;
      expect(v7Button).not.toBeNull();
      expect(document.activeElement).toBe(v7Button);
    } finally {
      await act(async () => {
        root.unmount();
      });
      proto.showPopover = origShow;
      proto.hidePopover = origHide;
      proto.matches = origMatches;
      proto.closest = origClosest;
    }
  });

  // Point 5 (Seed 148)
  test("closeSelectionMenu marks the current selection closed so Block menu never stacks over selection-menu", () => {
    const editor = new Editor({
      extensions: noteExtensions(),
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Harbour lighting order" }] },
        ],
      },
    });
    try {
      editor.commands.setTextSelection({ from: 1, to: 8 });
      expect(menuClosedOver(editor)).toBe(false);
      closeSelectionMenu(editor);
      expect(menuClosedOver(editor)).toBe(true);
    } finally {
      editor.destroy();
    }
  });

  // Point 6 (Seed 148)
  test("SlideEditor prevents pointer mousedown focus on every unnamed edge and hit button", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const slide = {
      number: 1,
      width: 960,
      height: 540,
      background: { kind: "none" },
      items: [
        {
          kind: "shape",
          origin: "slide",
          shapeId: "s-text",
          box: { x: 40, y: 40, w: 200, h: 80, rotation: 0 },
          geometry: { kind: "preset", name: "rect" },
          text: {
            insets: { left: 0, top: 0, right: 0, bottom: 0 },
            anchor: "top",
            wrap: true,
            paragraphs: [{ align: "left", runs: [{ text: "Title" }] }],
          },
          fill: { kind: "none" },
          line: null,
        },
        {
          kind: "shape",
          origin: "slide",
          shapeId: "s-box",
          box: { x: 300, y: 40, w: 120, h: 80, rotation: 0 },
          geometry: { kind: "preset", name: "rect" },
          text: null,
          fill: { kind: "solid", colour: "#cccccc" },
          line: null,
        },
      ],
    };

    await act(async () => {
      root.render(
        createElement(SlideEditor as never, {
          documentId: "doc-deck",
          slide,
          width: 960,
          height: 540,
          images: new Map(),
          ranges: null,
          onEdit: async () => true,
        }),
      );
    });

    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.length).toBeGreaterThanOrEqual(5); // 4 edge sides + 1 hit target
    for (const button of buttons) {
      for (const mouseButton of [0, 2]) {
        const event = new Event("mousedown", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "button", { value: mouseButton });
        button.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
      }
    }

    await act(async () => {
      root.unmount();
    });
  });

  // Point 7 (Seed 168)
  test("dismissPopoversOutside closes popovers outside Settings while keeping popovers inside Settings open", () => {
    const settingsDialog = document.createElement("dialog");
    const insidePopover = document.createElement("div");
    const checkCardPopover = document.createElement("div");
    settingsDialog.appendChild(insidePopover);
    document.body.appendChild(settingsDialog);
    document.body.appendChild(checkCardPopover);

    const closed: string[] = [];
    registerNativePopover(checkCardPopover, () => closed.push("check-card"));
    registerNativePopover(insidePopover, () => closed.push("inside-settings"));
    try {
      dismissPopoversOutside(settingsDialog);
      expect(closed).toEqual(["check-card"]);
    } finally {
      unregisterNativePopover(checkCardPopover);
      unregisterNativePopover(insidePopover);
    }
  });

  // Point 8 (Seed 179 small)
  test("HomePane scrolls an off-screen home-ask-input into view instead of focusing it with preventScroll=true", async () => {
    useHomeView.setState({ scrollTop: 320 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    const focusCalls: Array<FocusOptions | undefined> = [];
    const origFocus = (view.HTMLElement.prototype as HTMLElement).focus;
    const origRect = (view.HTMLElement.prototype as HTMLElement).getBoundingClientRect;
    (view.HTMLElement.prototype as HTMLElement).getBoundingClientRect = function () {
      const id = (this as HTMLElement).getAttribute?.("data-testid");
      if (id === "home-scroller") {
        return { top: 44, bottom: 700, left: 0, right: 900, width: 900, height: 656 } as DOMRect;
      }
      if (id === "home-ask-input" || id === "home-add-files") {
        return { top: -180, bottom: -120, left: 80, right: 700, width: 620, height: 60 } as DOMRect;
      }
      return (
        origRect?.call(this) ??
        ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 } as DOMRect)
      );
    };
    (view.HTMLElement.prototype as HTMLElement).focus = function (options?: FocusOptions) {
      const id = (this as HTMLElement).getAttribute?.("data-testid");
      if (id === "home-ask-input" || id === "home-add-files") {
        focusCalls.push(options);
      }
      return origFocus?.call(this, options);
    };

    try {
      await act(async () => {
        root.render(createElement(HomePane as never));
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(focusCalls.length).toBeGreaterThan(0);
      // Off-screen input must NOT be focused with preventScroll=true (would leave focus outside viewport).
      expect(focusCalls[0]?.preventScroll).toBe(false);
      await act(async () => {
        root.unmount();
      });
    } finally {
      (view.HTMLElement.prototype as HTMLElement).focus = origFocus;
      (view.HTMLElement.prototype as HTMLElement).getBoundingClientRect = origRect;
    }
  });

  // Point 11 (Walk per-character step limit)
  test("stepLimitMs scales per character for type, kb-type, and erase while keeping FREEZE_LIMIT_MS at 1000 ms", () => {
    expect(FREEZE_LIMIT_MS).toBe(1_000);
    expect(stepLimitMs({ kind: "press" })).toBe(STEP_LIMIT_MS);
    expect(stepLimitMs({ kind: "type", words: "tides" })).toBeGreaterThan(STEP_LIMIT_MS);
    expect(
      stepLimitMs({
        kind: "type",
        words:
          "The north quay needs new lights before winter and the board has agreed to pay for them",
      }),
    ).toBeGreaterThan(3_500);
    expect(stepLimitMs({ kind: "erase", size: [12, 0] })).toBeGreaterThan(4_000);
  });
});

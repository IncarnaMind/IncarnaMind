/**
 * A Note tab whose Note isn't loaded yet still shows the tab strip's ⋯ (GroupMenu), so the
 * group's items stay reachable by the pointer; once the Note mounts its PageMenu into the strip's
 * slot, the strip hides GroupMenu so only one ⋯ shows (#3815).
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_ASSISTANT, type LayoutGroup, type WindowLayout } from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
Object.assign(page, {
  createRange: () => ({
    selectNodeContents: () => undefined,
    getBoundingClientRect: () => ({ left: 0, right: 0, width: 0, height: 0 }),
  }),
});
const bridgeMethods = {
  on: () => () => undefined,
};
const bridge = new Proxy(bridgeMethods, {
  get: (each, name) =>
    name in each
      ? each[name as keyof typeof each]
      : String(name).startsWith("list") || String(name).startsWith("pending")
        ? () => Promise.resolve([])
        : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: bridge, incarnamindFiles: bridge });
for (const [name, value] of Object.entries({
  window: view,
  document: page,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  Node: view.Node,
  MutationObserver: view.MutationObserver,
  navigator: { userAgent: "node" },
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  vi.stubGlobal(name, value);
}

await import("../../src/renderer/src/commands/app");
const { setNoteMoreFilled, useNoteControls } = await import(
  "../../src/renderer/src/components/tabs/noteControls"
);
const { TabStrip } = await import("../../src/renderer/src/components/tabs/TabStrip");
const { useAppStore } = await import("../../src/renderer/src/store");

const GROUP: LayoutGroup = {
  id: "group-1",
  tabs: [
    {
      id: "tab-note",
      item: { kind: "mind", mindId: "mind-unloaded" },
      preview: false,
      pinned: false,
      place: null,
      opened: 0,
    },
  ],
  activeTabId: "tab-note",
  width: 1,
};

const LAYOUT: WindowLayout = {
  groups: [GROUP],
  focusedGroupId: "group-1",
  reopenable: 0,
  conversationId: null,
  assistant: DEFAULT_ASSISTANT,
};

beforeEach(() => {
  useNoteControls.setState({ byTab: {} });
  useAppStore.setState({
    layout: LAYOUT,
    minds: [],
    documents: [],
    linkedFolders: [],
    settings: { language: "en", user: { exportOptions: { format: "docx" } }, device: {} },
  } as never);
});

describe("TabStrip ⋯ while a Note tab isn't loaded yet (#3815)", () => {
  // protects=a Note tab before its Note mounts PageMenu still shows the strip's GroupMenu ⋯, hides it once PageMenu fills the slot, and brings it back if the slot unmounts (#3815); fails_when=a Note tab hides GroupMenu unconditionally so no ⋯ is reachable while unloaded
  test("shows GroupMenu ⋯ until PageMenu fills the Note's more slot", async () => {
    const container = document.createElement("div");
    page.body.appendChild(container);
    const root = createRoot(container);
    const drag = {
      dragging: null,
      over: null,
      start: () => undefined,
      move: () => undefined,
      end: () => undefined,
    };
    try {
      await act(async () => {
        root.render(
          createElement(TabStrip, {
            group: GROUP,
            index: 0,
            merged: false,
            drag: drag as never,
          }),
        );
      });
      // Before MindEditor mounts PageMenu: strip's own GroupMenu ⋯ is visible.
      expect(container.querySelector('[data-testid="group-menu"]')).not.toBeNull();

      // Once MindEditor mounts PageMenu into slots.more: strip hides GroupMenu so only one ⋯ shows.
      await act(async () => {
        setNoteMoreFilled("tab-note", true);
      });
      expect(container.querySelector('[data-testid="group-menu"]')).toBeNull();

      // If MindEditor unmounts PageMenu (e.g. read-only fallback or reload): GroupMenu returns.
      await act(async () => {
        setNoteMoreFilled("tab-note", false);
      });
      expect(container.querySelector('[data-testid="group-menu"]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});

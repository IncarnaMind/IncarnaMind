/**
 * ARIA structure of TabStrip (#3600):
 *  - role="tablist" owns only role="tab" elements via aria-owns;
 *  - close/unpin, menu anchor, rename input and live recording timer live outside role="tab";
 *  - a live recording timer uses role="timer" + aria-live="off" and is linked via aria-describedby.
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_ASSISTANT,
  type LayoutGroup,
  type Meeting,
  type WindowLayout,
} from "../../src/core/api";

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
Object.assign(view.HTMLInputElement.prototype, { select: () => undefined });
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
const { TabStrip } = await import("../../src/renderer/src/components/tabs/TabStrip");
const { useMeetings } = await import("../../src/renderer/src/meetings");
const { useAppStore } = await import("../../src/renderer/src/store");

const GROUP: LayoutGroup = {
  id: "group-1",
  tabs: [
    {
      id: "tab-pinned",
      item: { kind: "mind", mindId: "mind-1" },
      preview: false,
      pinned: true,
      place: null,
      opened: 0,
    },
    {
      id: "tab-recording",
      item: { kind: "mind", mindId: "mind-2" },
      preview: false,
      pinned: false,
      place: null,
      opened: 1,
    },
    {
      id: "tab-other",
      item: { kind: "mind", mindId: "mind-3" },
      preview: false,
      pinned: false,
      place: null,
      opened: 2,
    },
  ],
  activeTabId: "tab-recording",
  width: 1,
};

const LAYOUT: WindowLayout = {
  groups: [GROUP],
  focusedGroupId: "group-1",
  reopenable: 0,
  conversationId: null,
  assistant: DEFAULT_ASSISTANT,
};

const LIVE_MEETING = {
  id: "meeting-1",
  kind: "call",
  mindId: "mind-2",
  status: "recording",
  recordedMs: 4_000,
  recordingSince: new Date().toISOString(),
  sources: { mic: "live", system: "live" },
} as unknown as Meeting;

const DRAG = {
  draggedTabId: null,
  target: null,
  dropProps: {},
};

beforeEach(() => {
  useMeetings.setState({ meetings: [LIVE_MEETING] });
  useAppStore.setState({
    layout: LAYOUT,
    renamingTabId: null,
    minds: [
      { id: "mind-1", title: "Alpha", content: "", updatedAt: "", createdAt: "" },
      { id: "mind-2", title: "Meeting, 15 December", content: "", updatedAt: "", createdAt: "" },
      { id: "mind-3", title: "Gamma", content: "", updatedAt: "", createdAt: "" },
    ],
    documents: [],
    linkedFolders: [],
    settings: {
      language: "en",
      user: { language: "en", exportOptions: { format: "docx" } },
      device: {},
    },
  } as never);
});

describe("TabStrip ARIA structure (#3600)", () => {
  test("tablist owns only role=tab elements and keeps controls, rename input and timer outside role=tab", async () => {
    const container = document.createElement("div");
    page.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(TabStrip, {
            group: GROUP,
            index: 0,
            merged: false,
            drag: DRAG as never,
          }),
        );
      });

      const tablist = container.querySelector('[role="tablist"]');
      expect(tablist).not.toBeNull();
      expect(tablist?.getAttribute("aria-owns")).toBe(
        "tab-tab-pinned tab-tab-recording tab-tab-other",
      );
      expect(tablist?.children.length).toBe(0);

      const tabs = [...container.querySelectorAll('[role="tab"]')];
      expect(tabs).toHaveLength(3);
      for (const tab of tabs) {
        expect(tab.querySelector("button, input, [role='menu'], [role='timer']")).toBeNull();
      }

      // Recording tab exposes elapsed time outside role="tab" with aria-live="off" and aria-describedby.
      const recTab = container.querySelector("#tab-tab-recording");
      const timer = container.querySelector('[data-testid="mind-tab-time"]');
      expect(timer).not.toBeNull();
      expect(recTab?.contains(timer ?? null)).toBe(false);
      expect(timer?.getAttribute("role")).toBe("timer");
      expect(timer?.getAttribute("aria-live")).toBe("off");
      expect(timer?.getAttribute("aria-label")).toMatch(/^Recording \d+:\d\d$/);
      expect(recTab?.getAttribute("aria-describedby")).toBe(timer?.getAttribute("id"));
      expect(recTab?.getAttribute("aria-label")).toBe("Meeting, 15 December");
      expect(recTab?.textContent?.trim()).toBe("Meeting, 15 December");

      // While renaming, the rename input also renders outside role="tab".
      await act(async () => {
        useAppStore.setState({ renamingTabId: "tab-other" } as never);
      });
      const renameInput = container.querySelector('[data-testid="tab-rename"]');
      const otherTab = container.querySelector("#tab-tab-other");
      expect(renameInput).not.toBeNull();
      expect(otherTab?.contains(renameInput ?? null)).toBe(false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  test("recording timer aria-label localizes in Simplified Chinese", async () => {
    useAppStore.setState({
      settings: {
        language: "zh-CN",
        user: { language: "zh-CN", exportOptions: { format: "docx" } },
        device: {},
      },
    } as never);
    const container = document.createElement("div");
    page.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(TabStrip, {
            group: GROUP,
            index: 0,
            merged: false,
            drag: DRAG as never,
          }),
        );
      });
      const timer = container.querySelector('[data-testid="mind-tab-time"]');
      expect(timer?.getAttribute("aria-live")).toBe("off");
      expect(timer?.getAttribute("aria-label")).toMatch(/^正在录制 \d+:\d\d$/);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});

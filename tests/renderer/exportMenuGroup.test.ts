/**
 * With the same Note shown in two tab groups, requesting Export… from one group's ⋯ (or tab menu)
 * opens that group's Export menu, never the other group's (#3815).
 */
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_ASSISTANT, type WindowLayout } from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
const bridge = {
  on: () => () => undefined,
  changeLayout: async (_window: string, change: unknown) => change,
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
for (const [name, value] of Object.entries({
  window: view,
  document: page,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  Node: view.Node,
  navigator: { userAgent: "node" },
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  vi.stubGlobal(name, value);
}

const { requestExportMenu, takeExportMenuRequest, useExportMenuRequests } = await import(
  "../../src/renderer/src/exportMenuRequest"
);
const { ExportMenu } = await import("../../src/renderer/src/components/tabs/ExportMenu");
const { exportCommands } = await import("../../src/renderer/src/commands/exports");
const { commands } = await import("../../src/renderer/src/commands/registry");
const { useAppStore } = await import("../../src/renderer/src/store");

const MIND_ID = "mind-shared";

const twoGroupLayout = (focusedGroupId: string): WindowLayout => ({
  groups: [
    {
      id: "group-1",
      tabs: [
        {
          id: "tab-1",
          item: { kind: "mind", mindId: MIND_ID },
          preview: false,
          pinned: false,
          place: null,
          opened: 0,
        },
      ],
      activeTabId: "tab-1",
      width: 0.5,
    },
    {
      id: "group-2",
      tabs: [
        {
          id: "tab-2",
          item: { kind: "mind", mindId: MIND_ID },
          preview: false,
          pinned: false,
          place: null,
          opened: 0,
        },
      ],
      activeTabId: "tab-2",
      width: 0.5,
    },
  ],
  focusedGroupId,
  reopenable: 0,
  conversationId: null,
  assistant: DEFAULT_ASSISTANT,
});

beforeEach(() => {
  useExportMenuRequests.setState({ request: null });
  useAppStore.setState({
    layout: twoGroupLayout("group-1"),
    minds: [{ id: MIND_ID, title: "Shared Note" }],
    settings: {
      language: "en",
      user: { exportOptions: { format: "docx" } },
      device: {},
    },
  } as never);
});

describe("Export… scoped to the group that asked (#3815)", () => {
  // protects=a group-scoped export menu request is taken only by that group, never by another group showing the same Note (#3815); fails_when=the first mounted ExportMenu consumes another group's request
  test("takeExportMenuRequest matches only the requested groupId", () => {
    requestExportMenu(MIND_ID, "group-2");
    expect(takeExportMenuRequest(MIND_ID, "group-1")).toBe(false);
    expect(takeExportMenuRequest(MIND_ID, "group-2")).toBe(true);
    expect(takeExportMenuRequest(MIND_ID, "group-2")).toBe(false);
  });

  // protects=with two ExportMenu components mounted for the same Note in group-1 and group-2, requesting Export… for group-2 opens group-2's popover and never group-1's (#3815); fails_when=group-1's ExportMenu steals the request and opens instead of group-2's
  test("opens only group-2's ExportMenu when both groups show the same Note", async () => {
    const opened: string[] = [];
    const container = document.createElement("div");
    page.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          createElement(
            "div",
            null,
            createElement(
              "div",
              { "data-group": "group-1" },
              createElement(ExportMenu, { mindId: MIND_ID, groupId: "group-1" }),
            ),
            createElement(
              "div",
              { "data-group": "group-2" },
              createElement(ExportMenu, { mindId: MIND_ID, groupId: "group-2" }),
            ),
          ),
        );
      });
      for (const group of ["group-1", "group-2"]) {
        const trigger = container.querySelector(
          `[data-group="${group}"] button[aria-haspopup="menu"]`,
        );
        expect(trigger).not.toBeNull();
        if (trigger) {
          (trigger as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
          (trigger as unknown as { click: () => void }).click = () => {
            opened.push(group);
          };
        }
      }
      await act(async () => {
        requestExportMenu(MIND_ID, "group-2");
      });
      expect(opened).toEqual(["group-2"]);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  // protects=mind.exportMenu invoked from a tab in group-2 scopes the export menu request to group-2 even when group-1 is focused (#3815); fails_when=the command leaves groupId undefined so group-1 steals the menu
  test("mind.exportMenu command scopes to the clicked tab's group", () => {
    const command = exportCommands.find((each) => each.id === "mind.exportMenu");
    expect(command).toBeDefined();
    command?.run({
      selection: [],
      focus: { kind: "tab", id: "tab-2" },
      surface: "mind",
    });
    expect(useExportMenuRequests.getState().request).toMatchObject({
      mindId: MIND_ID,
      groupId: "group-2",
    });
  });

  // protects=#1930: the Export button in the tab strip carries an accessible name for screen readers in English and Simplified Chinese; fails_when=export-mind renders without aria-label or with an empty label
  test.each([
    ["en", "Export"],
    ["zh-CN", "导出"],
  ] as const)("tab strip Export button has screen-reader name in %s", async (language, label) => {
    useAppStore.setState({
      settings: {
        language,
        user: { exportOptions: { format: "docx" } },
        device: {},
      },
    } as never);
    const container = document.createElement("div");
    page.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(createElement(ExportMenu, { mindId: MIND_ID, groupId: "group-1" }));
      });
      const trigger = container.querySelector('button[data-testid="export-mind"]');
      expect(trigger?.getAttribute("aria-label")).toBe(label);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  // protects=long detail lines in ExportMenu items wrap inside min-w-0 flex-1 rather than forcing the shortcut hint past the menu edge; fails_when=the detail line inherits whitespace-nowrap from its parent span
  test("ExportMenu item detail allows wrapping so the shortcut stays inside the button", async () => {
    for (const command of exportCommands) {
      if (!commands.get(command.id)) commands.register(command);
    }
    const prevObserver = globalThis.MutationObserver;
    vi.stubGlobal(
      "MutationObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const container = document.createElement("div");
    page.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(createElement(ExportMenu, { mindId: MIND_ID, groupId: "group-1" }));
      });
      const menuEl = container.querySelector<HTMLElement>('[data-testid="export-menu"]');
      expect(menuEl).not.toBeNull();
      if (menuEl) {
        Object.assign(menuEl, { matches: () => false });
      }
      await act(async () => {
        const event = new Event("beforetoggle");
        Object.assign(event, { newState: "open" });
        menuEl?.dispatchEvent(event);
      });
      const docxItem = container.querySelector('button[data-testid="export-as-docx"]');
      expect(docxItem).not.toBeNull();
      const textColumn = docxItem?.querySelector("span.flex-1");
      expect(textColumn?.className).toContain("min-w-0");
      expect(textColumn?.className).not.toContain("whitespace-nowrap");
    } finally {
      await act(async () => root.unmount());
      vi.stubGlobal("MutationObserver", prevObserver);
      container.remove();
    }
  });
});

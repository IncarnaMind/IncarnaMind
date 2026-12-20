/**
 * The list beside a page (#327): it opens only in a viewer with room for it, by
 * that viewer's own width, and two viewers never share an open list.
 */
import { expect, test, vi } from "vitest";
import { DEFAULT_ASSISTANT, type WindowLayout } from "../../src/core/api";
import { BRIDGE_KEY } from "../../src/shared/bridge";

const noop = () => noop;
Object.defineProperty(globalThis, "window", {
  value: {
    [BRIDGE_KEY]: new Proxy({}, { get: () => noop }),
    localStorage: { getItem: () => null, setItem: () => undefined },
  },
  configurable: true,
});
Object.defineProperty(globalThis, "navigator", {
  value: { languages: ["en"] },
  configurable: true,
});

test("each viewer's list is its own, and opens only where that viewer has room", async () => {
  const { useAnnotations } = await import("../../src/renderer/src/annotations");
  useAnnotations.setState({ panelOpen: {}, listInPlace: {}, room: {} });

  useAnnotations.getState().setRoom("narrow", false);
  useAnnotations.getState().setRoom("wide", true);
  useAnnotations.getState().togglePanel(true, "narrow");
  expect(useAnnotations.getState().panelOpen.narrow, "no room: it stays closed").toBe(false);

  useAnnotations.getState().togglePanel(true, "wide");
  expect(useAnnotations.getState().panelOpen.wide, "room: it opens").toBe(true);
  expect(useAnnotations.getState().panelOpen.narrow, "the other viewer's is untouched").toBe(false);

  useAnnotations.getState().togglePanel(false, "wide");
  expect(useAnnotations.getState().panelOpen.wide, "closing always closes").toBe(false);

  useAnnotations.getState().setListInPlace("wide", true);
  expect(useAnnotations.getState().listInPlace).toEqual({ wide: true });
});

test("document.showAnnotations from one viewer's menu acts on that viewer even when another viewer of the same Document is focused", async () => {
  const { useAnnotations } = await import("../../src/renderer/src/annotations");
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { annotationCommands } = await import("../../src/renderer/src/commands/annotations");
  const command = annotationCommands.find((each) => each.id === "document.showAnnotations");
  expect(command).toBeDefined();

  const layout: WindowLayout = {
    groups: [
      {
        id: "left-group",
        tabs: [
          {
            id: "left-tab",
            item: { kind: "document", documentId: "doc-1" },
            preview: false,
            pinned: false,
            place: null,
            opened: 0,
          },
        ],
        activeTabId: "left-tab",
        width: 1,
      },
      {
        id: "right-group",
        tabs: [
          {
            id: "right-tab",
            item: { kind: "document", documentId: "doc-1" },
            preview: false,
            pinned: false,
            place: null,
            opened: 0,
          },
        ],
        activeTabId: "right-tab",
        width: 1,
      },
    ],
    focusedGroupId: "right-group",
    reopenable: 0,
    conversationId: null,
    assistant: DEFAULT_ASSISTANT,
  };
  const openDocument = vi.fn(async () => layout);
  useAppStore.setState({ layout, openDocument });
  useAnnotations.setState({
    panelOpen: {},
    listInPlace: {},
    room: { "left-tab": true, "right-tab": false },
  });

  const leftCtx = {
    focus: { kind: "document" as const, id: "doc-1" },
    selection: [],
    surface: "viewer" as const,
    tabId: "left-tab",
  };
  expect(command?.enabled?.(leftCtx)).toBe(true);

  useAnnotations.setState({
    panelOpen: {},
    listInPlace: {},
    room: { "left-tab": true, "right-tab": true },
  });
  await command?.run(leftCtx);
  expect(useAnnotations.getState().panelOpen["left-tab"]).toBe(true);
  expect(useAnnotations.getState().panelOpen["right-tab"]).not.toBe(true);
});

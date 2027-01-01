import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { Mind, WindowLayout } from "../../src/core/api";

const duplicateMind = vi.fn<() => Promise<Mind>>();
const changeLayout = vi.fn<() => Promise<WindowLayout>>();
const deleteMind = vi.fn<() => Promise<void>>();

const makeMind = (id: string, title: string): Mind => ({
  id,
  title,
  autoTitle: "",
  kind: "note",
  folderId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const layoutWithMind = (tabId: string, mindId: string): WindowLayout => ({
  groups: [
    {
      id: "g1",
      tabs: [
        {
          id: tabId,
          item: { kind: "mind", mindId },
          pinned: false,
          preview: false,
          place: null,
          opened: 0,
        },
      ],
      activeTabId: tabId,
      width: 1,
    },
  ],
  focusedGroupId: "g1",
  reopenable: 0,
  conversationId: null,
  assistant: {
    dock: "right",
    folded: false,
    width: 320,
    height: 240,
    float: { corner: "bottom-right", x: 0, y: 0, width: 320, height: 240 },
  },
});

const fakeBody = {
  closest: () => null,
  contains: () => false,
};

let stores: typeof import("../../src/renderer/src/store") &
  typeof import("../../src/renderer/src/agentNotes") &
  typeof import("../../src/renderer/src/tabFocus");

beforeAll(async () => {
  const bridge = new Proxy(
    {
      duplicateMind,
      changeLayout,
      deleteMind,
      listAgentsToAsk: async () => [],
      listMinds: async () => [],
    },
    {
      get: (target, key) => Reflect.get(target, key) ?? (() => () => undefined),
    },
  );
  vi.stubGlobal("document", {
    activeElement: fakeBody,
    body: fakeBody,
    documentElement: { style: {} },
    createElement: () => ({ style: {} }),
    querySelector: () => null,
  });
  vi.stubGlobal("window", {
    innerWidth: 1280,
    incarnamind: bridge,
    incarnamindFiles: bridge,
  });
  stores = {
    ...(await import("../../src/renderer/src/store")),
    ...(await import("../../src/renderer/src/agentNotes")),
    ...(await import("../../src/renderer/src/tabFocus")),
  };
});

beforeEach(() => {
  duplicateMind.mockReset();
  changeLayout.mockReset();
  deleteMind.mockReset();
  (globalThis.document as unknown as { activeElement: unknown }).activeElement = fakeBody;
  stores.useAppStore.setState({
    minds: [makeMind("m-1", "Harbour brief")],
    bodyToFocus: null,
    layout: layoutWithMind("tab-1", "m-1"),
  });
  stores.useAgentNotes.setState({ lines: [] });
});

test("duplicating a Note requests focus in the new Note's editor just as creating one does", async () => {
  const copy = makeMind("m-copy", "Harbour brief (copy)");
  duplicateMind.mockResolvedValueOnce(copy);
  changeLayout.mockResolvedValueOnce(layoutWithMind("tab-copy", copy.id));

  await stores.useAppStore.getState().duplicateMind("m-1");

  expect(stores.useAppStore.getState().bodyToFocus).toBe(copy.id);
});

test("opening an agent-edited Note moves focus into that Note's editor instead of dropping to body", async () => {
  const copy = makeMind("m-agent", "Agent note");
  stores.useAppStore.setState({
    minds: [makeMind("m-1", "Harbour brief"), copy],
  });
  stores.useAgentNotes.setState({
    lines: [
      {
        mindId: copy.id,
        agent: "Claude Code",
        kind: "changed",
        changed: 1,
        added: 0,
        tables: 0,
        step: null,
      },
    ],
  });
  changeLayout.mockResolvedValueOnce(layoutWithMind("tab-agent", copy.id));

  const focused = vi.fn();
  const stop = stores.takeContentFocus("tab-agent", focused);
  try {
    stores.openAgentNote(copy.id);
    await vi.waitFor(() => {
      expect(focused).toHaveBeenCalledTimes(1);
    });
  } finally {
    stop();
  }
});

test("opening a Note behind the current tab does not steal focus into it", async () => {
  const other = makeMind("m-other", "Other");
  changeLayout.mockResolvedValueOnce(layoutWithMind("tab-other", other.id));
  const focused = vi.fn();
  const stop = stores.takeContentFocus("tab-other", focused);
  try {
    stores.useAppStore.getState().openMind(other.id, { behind: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(focused).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

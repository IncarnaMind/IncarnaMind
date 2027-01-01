import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { LayoutGroup, Meeting, WindowLayout } from "../../src/core/api";

const changeLayout = vi.fn<() => Promise<WindowLayout>>();
const deleteMeetingAudio = vi.fn<() => Promise<void>>();

const TAB_A = {
  id: "tab-a",
  item: { kind: "mind", mindId: "mind-a" } as const,
  pinned: false,
  preview: false,
  place: null,
  opened: 0,
};
const TAB_B = {
  id: "tab-b",
  item: { kind: "mind", mindId: "mind-b" } as const,
  pinned: false,
  preview: false,
  place: null,
  opened: 0,
};

const group: LayoutGroup = {
  id: "g1",
  tabs: [TAB_A, TAB_B],
  activeTabId: "tab-b",
  width: 1,
};

const layout: WindowLayout = {
  groups: [group],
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
};

const makeMeeting = (kept = true): Meeting => ({
  id: "meet-1",
  mindId: "mind-b",
  kind: "meeting",
  status: "stopped",
  pausedBy: null,
  systemAudio: true,
  sources: {
    microphone: "ended",
    system: "ended",
  },
  recordedMs: 12_000,
  recordingSince: null,
  gaps: [],
  startedAt: "2026-01-01T00:00:00.000Z",
  stoppedAt: "2026-01-01T00:00:12.000Z",
  audio: {
    kept,
    keptUntilDeleted: false,
    expiresAt: kept ? "2026-01-02T00:00:12.000Z" : null,
    deletedAt: kept ? null : "2026-01-01T00:01:00.000Z",
  },
  saveError: null,
  transcript: null,
  health: { realTimeFactor: null, measuredMs: 0, keepsUp: null, events: [] },
  microphonePausedAtMs: null,
  help: null,
  helps: [],
  helpTemplate: null,
  fill: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:12.000Z",
});

let dom: Document;
let active: unknown = null;
let root: Root | null = null;
let container: HTMLElement | null = null;

let mods: {
  TabStrip: typeof import("../../src/renderer/src/components/tabs/TabStrip").TabStrip;
  MeetingAudioLine: typeof import("../../src/renderer/src/components/MeetingInMind").MeetingAudioLine;
  useAppStore: typeof import("../../src/renderer/src/store").useAppStore;
  useRequests: typeof import("../../src/renderer/src/requests").useRequests;
};

beforeAll(async () => {
  dom = new DOMParser().parseFromString(
    "<!doctype html><html><body></body></html>",
    "text/html",
  ) as unknown as Document;
  active = dom.body;
  Object.defineProperty(dom, "activeElement", {
    configurable: true,
    get: () => active,
    set: (value: unknown) => {
      active = value;
    },
  });
  const proto = dom.createElement("button").constructor.prototype as {
    focus?: () => void;
    checkVisibility?: () => boolean;
  };
  proto.focus = function focus(this: unknown) {
    active = this;
  };
  proto.checkVisibility = () => true;
  const win = dom.defaultView as unknown as Record<string, unknown>;
  const bridge = new Proxy(
    {
      changeLayout,
      deleteMeetingAudio,
      listMeetings: async () => [],
      listVersions: async () => [],
    },
    {
      get: (target, key) => Reflect.get(target, key) ?? (() => () => undefined),
    },
  );
  Object.assign(win, {
    innerWidth: 1280,
    incarnamind: bridge,
    incarnamindFiles: bridge,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", dom);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("HTMLButtonElement", win.HTMLButtonElement);
  vi.stubGlobal("HTMLDivElement", win.HTMLDivElement);
  vi.stubGlobal("Node", win.Node);
  vi.stubGlobal("Element", win.Element);
  (dom as unknown as Record<string, unknown>).createRange = () => ({
    selectNodeContents() {},
    getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
  });
  vi.stubGlobal("ResizeObserver", win.ResizeObserver);
  vi.stubGlobal("MutationObserver", win.MutationObserver);
  vi.stubGlobal("requestAnimationFrame", win.requestAnimationFrame);
  vi.stubGlobal("cancelAnimationFrame", win.cancelAnimationFrame);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  await import("../../src/renderer/src/commands/app");
  mods = {
    TabStrip: (await import("../../src/renderer/src/components/tabs/TabStrip")).TabStrip,
    MeetingAudioLine: (await import("../../src/renderer/src/components/MeetingInMind"))
      .MeetingAudioLine,
    useAppStore: (await import("../../src/renderer/src/store")).useAppStore,
    useRequests: (await import("../../src/renderer/src/requests")).useRequests,
  };
});

beforeEach(() => {
  changeLayout.mockReset();
  deleteMeetingAudio.mockReset();
  active = dom.body;
  mods.useAppStore.setState({
    layout,
    minds: [
      {
        id: "mind-a",
        title: "First",
        autoTitle: "",
        kind: "note",
        folderId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "mind-b",
        title: "Meeting",
        autoTitle: "",
        kind: "meeting",
        folderId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
  mods.useRequests.setState({ deleteAudio: null });
});

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = null;
  }
  container?.remove();
  container = null;
});

function keyEvent(
  key: string,
  modifiers: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean } = {},
) {
  const event = dom.createEvent("Event");
  event.initEvent("keydown", true, true);
  Object.assign(event, {
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    ...modifiers,
  });
  return event;
}

test("TabStrip ignores modified arrow shortcuts like Option+Command+ArrowLeft and Ctrl+Alt+ArrowLeft", async () => {
  container = dom.createElement("div");
  dom.body.appendChild(container as unknown as Node);
  root = createRoot(container);
  const drag = {
    draggedTabId: null,
    fromTab: () => ({}),
    onStrip: () => ({}),
    dropIndicator: () => null,
  };
  await act(async () => {
    root?.render(
      createElement(mods.TabStrip, {
        group,
        index: 0,
        merged: false,
        drag: drag as never,
      }),
    );
  });

  const tab = container.querySelector<HTMLElement>('[data-tab-id="tab-b"]');
  expect(tab).not.toBeNull();
  tab?.focus();

  const macShortcut = keyEvent("ArrowLeft", { metaKey: true, altKey: true });
  await act(async () => {
    tab?.dispatchEvent(macShortcut);
  });
  expect(macShortcut.defaultPrevented).toBe(false);
  expect(changeLayout).not.toHaveBeenCalled();

  const winShortcut = keyEvent("ArrowLeft", { ctrlKey: true, altKey: true });
  await act(async () => {
    tab?.dispatchEvent(winShortcut);
  });
  expect(winShortcut.defaultPrevented).toBe(false);
  expect(changeLayout).not.toHaveBeenCalled();

  const bareLeft = keyEvent("ArrowLeft");
  changeLayout.mockResolvedValueOnce(layout);
  await act(async () => {
    tab?.dispatchEvent(bareLeft);
  });
  expect(bareLeft.defaultPrevented).toBe(true);
  expect(changeLayout).toHaveBeenCalledWith("main", { type: "show", tabId: "tab-a" });
});

test("after Keep by click, Enter, or Escape focus returns to Delete now; after Delete focus stays in the sheet, not a tab", async () => {
  container = dom.createElement("div");
  dom.body.appendChild(container as unknown as Node);
  root = createRoot(container);

  const renderSheet = async (meeting: Meeting) => {
    await act(async () => {
      root?.render(
        createElement(
          "div",
          { "data-testid": "tab-group", "data-focused": "" },
          createElement("button", { type: "button", "data-testid": "fake-tab" }, "Tab"),
          createElement(
            "section",
            { "data-testid": "meeting-sheet" },
            createElement(
              "button",
              { type: "button", "data-testid": "meeting-details-toggle" },
              "Hide recording details",
            ),
            createElement(
              "div",
              { "data-testid": "meeting-sheet-details" },
              createElement(mods.MeetingAudioLine, { meeting, raisedToAsk: true }),
            ),
          ),
        ),
      );
    });
  };

  const keptMeeting = makeMeeting(true);
  await renderSheet(keptMeeting);

  const openConfirm = async () => {
    await act(async () => {
      mods.useRequests.setState({ deleteAudio: { meetingId: keptMeeting.id } });
    });
    const confirm = container?.querySelector<HTMLElement>('[data-testid="meeting-audio-confirm"]');
    expect(confirm).not.toBeNull();
    return confirm as HTMLElement;
  };

  const keepButtonOf = (confirm: HTMLElement) => {
    const buttons = [...confirm.querySelectorAll<HTMLElement>("button")];
    return buttons[1] ?? null;
  };

  // 1. Keep by click -> focus returns to Delete now.
  const confirm1 = await openConfirm();
  const keep1 = keepButtonOf(confirm1);
  expect(keep1).not.toBeNull();
  keep1?.focus();
  await act(async () => {
    keep1?.click();
  });
  const deleteNow1 = container.querySelector<HTMLElement>('[data-testid="meeting-audio-delete"]');
  expect(active).toBe(deleteNow1);

  // 2. Keep by Enter -> focus returns to Delete now.
  const confirm2 = await openConfirm();
  const keep2 = keepButtonOf(confirm2);
  keep2?.focus();
  await act(async () => {
    keep2?.click();
  });
  const deleteNow2 = container.querySelector<HTMLElement>('[data-testid="meeting-audio-delete"]');
  expect(active).toBe(deleteNow2);

  // 3. Keep by Escape -> focus returns to Delete now.
  const confirm3 = await openConfirm();
  const deleteConfirm3 = confirm3.querySelector<HTMLElement>(
    '[data-testid="meeting-audio-delete-confirm"]',
  );
  deleteConfirm3?.focus();
  await act(async () => {
    deleteConfirm3?.dispatchEvent(keyEvent("Escape"));
  });
  const deleteNow3 = container.querySelector<HTMLElement>('[data-testid="meeting-audio-delete"]');
  expect(active).toBe(deleteNow3);

  // 4. Delete audio -> Delete now is gone, so focus lands in the sheet (details toggle), never on a tab.
  deleteMeetingAudio.mockResolvedValueOnce(undefined);
  const confirm4 = await openConfirm();
  const deleteConfirm4 = confirm4.querySelector<HTMLElement>(
    '[data-testid="meeting-audio-delete-confirm"]',
  );
  deleteConfirm4?.focus();
  await act(async () => {
    deleteConfirm4?.click();
  });
  await renderSheet(makeMeeting(false));
  const fakeTab = container.querySelector<HTMLElement>('[data-testid="fake-tab"]');
  const detailsToggle = container.querySelector<HTMLElement>(
    '[data-testid="meeting-details-toggle"]',
  );
  expect(active).not.toBe(fakeTab);
  expect(active).toBe(detailsToggle);
});

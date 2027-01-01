import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { LibrarySnapshot } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

const mocks = vi.hoisted(() => ({
  logError: vi.fn(),
  reportError: vi.fn(),
  selectNoteConversation: vi.fn(),
  cancelCheck: vi.fn(),
  getCheckDecision: vi.fn(),
  listRemovedBuiltInSkills: vi.fn(),
  readVersionText: vi.fn(),
  typedInNote: vi.fn(),
  getAgents: vi.fn(),
  listAgentClients: vi.fn(),
  listVersions: vi.fn(),
  openMind: vi.fn(),
  closeMind: vi.fn(),
  applyMindUpdate: vi.fn(),
  isScannersText: vi.fn(),
  readScannedQuote: vi.fn(),
  readableQuote: vi.fn(),
  pictureNotRead: vi.fn(),
  countScopeDocuments: vi.fn(),
  listUnreadFiles: vi.fn(),
  stopInNote: vi.fn(),
  connectCalendar: vi.fn(),
  holdMindCheck: vi.fn(),
  planMindCheck: vi.fn(),
  planContradictionCheck: vi.fn(),
  getSettings: vi.fn(),
  getLayout: vi.fn(),
  changeLayout: vi.fn(),
  resumeMeeting: vi.fn(),
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
}));

const bridge = {
  on: (event: string, listener: (payload: unknown) => void) => {
    const set = mocks.listeners.get(event) ?? new Set();
    set.add(listener);
    mocks.listeners.set(event, set);
    return () => set.delete(listener);
  },
  selectNoteConversation: (...args: unknown[]) => mocks.selectNoteConversation(...args),
  cancelCheck: (...args: unknown[]) => mocks.cancelCheck(...args),
  getCheckDecision: (...args: unknown[]) => mocks.getCheckDecision(...args),
  listRemovedBuiltInSkills: (...args: unknown[]) => mocks.listRemovedBuiltInSkills(...args),
  readVersionText: (...args: unknown[]) => mocks.readVersionText(...args),
  typedInNote: (...args: unknown[]) => mocks.typedInNote(...args),
  getAgents: (...args: unknown[]) => mocks.getAgents(...args),
  listAgentClients: (...args: unknown[]) => mocks.listAgentClients(...args),
  listVersions: (...args: unknown[]) => mocks.listVersions(...args),
  openMind: (...args: unknown[]) => mocks.openMind(...args),
  closeMind: (...args: unknown[]) => mocks.closeMind(...args),
  applyMindUpdate: (...args: unknown[]) => mocks.applyMindUpdate(...args),
  isScannersText: (...args: unknown[]) => mocks.isScannersText(...args),
  readScannedQuote: (...args: unknown[]) => mocks.readScannedQuote(...args),
  readableQuote: (...args: unknown[]) => mocks.readableQuote(...args),
  pictureNotRead: (...args: unknown[]) => mocks.pictureNotRead(...args),
  countScopeDocuments: (...args: unknown[]) => mocks.countScopeDocuments(...args),
  listUnreadFiles: (...args: unknown[]) => mocks.listUnreadFiles(...args),
  stopInNote: (...args: unknown[]) => mocks.stopInNote(...args),
  connectCalendar: (...args: unknown[]) => mocks.connectCalendar(...args),
  holdMindCheck: (...args: unknown[]) => mocks.holdMindCheck(...args),
  planMindCheck: (...args: unknown[]) => mocks.planMindCheck(...args),
  planContradictionCheck: (...args: unknown[]) => mocks.planContradictionCheck(...args),
  getSettings: (...args: unknown[]) => mocks.getSettings(...args),
  getLayout: (...args: unknown[]) => mocks.getLayout(...args),
  changeLayout: (...args: unknown[]) => mocks.changeLayout(...args),
  resumeMeeting: (...args: unknown[]) => mocks.resumeMeeting(...args),
};

const filesBridge = {
  logError: (...args: unknown[]) => mocks.logError(...args),
};

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><body></body></html>",
  "text/html",
);
const win = dom.defaultView as unknown as Window & typeof globalThis;
Object.assign(win, { incarnamind: bridge, incarnamindFiles: filesBridge });
Object.assign(globalThis, {
  window: win,
  document: dom,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  MouseEvent: win.MouseEvent,
  KeyboardEvent: win.KeyboardEvent,
});

const { createLibraryRefresh } = await import("../../src/renderer/src/libraryRefresh");
const { useUndo } = await import("../../src/renderer/src/undo");
const { restoreRefusalOf } = await import("../../src/renderer/src/ownAiTurnApply");
const { useNotices } = await import("../../src/renderer/src/notices");
const { selectConversation } = await import("../../src/renderer/src/noteConversations");
const { stopCheck, useChecks } = await import("../../src/renderer/src/checks");
const { preloadItemVersions, useVersionView } = await import(
  "../../src/renderer/src/components/versions/useVersions"
);
const { useCheckDecision } = await import("../../src/renderer/src/checkDecision");
const { useAgentsRead } = await import("../../src/renderer/src/components/agents/useAgentsRead");
const { stopInNote } = await import("../../src/renderer/src/ownAiInNote");
const { useCalendars } = await import("../../src/renderer/src/calendars");
const { useAppStore } = await import("../../src/renderer/src/store");
const { startCheckAsking } = await import("../../src/renderer/src/mindCheck");
const { registerMindEditor } = await import("../../src/renderer/src/editor/openEditors");
const { createLayoutSlice, followLayout } = await import("../../src/renderer/src/layoutSlice");
const { useMeetings } = await import("../../src/renderer/src/meetings");

function makeSnapshot(names: string[]): LibrarySnapshot {
  return {
    groups: names.map((name, i) => ({
      id: `g-${i}`,
      name,
      description: "",
      parentId: null,
      boundFolderId: null,
      countsOwnFiles: false,
      keepInside: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    })),
    assignments: [],
    deletedGroups: [],
    documentWalls: {},
  };
}

describe("refusals audit fixes", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    useNotices.setState({ errors: [], confirmation: null });
    useUndo.setState({
      done: [],
      undone: [],
      aside: [],
      line: null,
      running: null,
      making: 0,
      places: [],
    });
    mocks.closeMind.mockResolvedValue(undefined);
    mocks.listAgentClients.mockResolvedValue([]);
    mocks.getAgents.mockResolvedValue({
      enabled: true,
      pairings: [],
      skills: [],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
    container?.remove();
    container = null;
  });

  test("Item 2: Undo problem and restoreRefusalOf show plain localized words for system errors", async () => {
    const busy = new Error(
      "Error invoking remote method 'core:deleteLibraryGroup': Error: EBUSY: resource busy or locked, open '/tmp/x'",
    );
    const full = new Error(
      "Error invoking remote method 'core:restore': SqliteError: database or disk is full",
    );

    useUndo.getState().push({
      said: () => "Made Folder",
      undo: async () => {
        throw busy;
      },
    });
    await useUndo.getState().undo();
    const problem = useUndo.getState().line?.problem;
    expect(problem).toBeDefined();
    const enBusy = problem?.reason((k, p) => translate("en", k, p)) ?? "";
    const zhBusy = problem?.reason((k, p) => translate("zh-CN", k, p)) ?? "";
    expect(enBusy).toBe(translate("en", "error.system.fileBusy"));
    expect(zhBusy).toBe(translate("zh-CN", "error.system.fileBusy"));
    expect(enBusy).not.toMatch(/EBUSY|\/tmp/);

    const refusal = restoreRefusalOf(full, false);
    const zhFull = refusal.reason((k, p) => translate("zh-CN", k, p));
    expect(zhFull).toContain(translate("zh-CN", "error.system.full"));
    expect(zhFull).not.toContain("database or disk is full");
  });

  test("Item 4: createLibraryRefresh retries a failed read after a rest and lands when core recovers", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const applied: LibrarySnapshot[] = [];
    const refresher = createLibraryRefresh(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("SQLITE_BUSY: database is locked");
        return makeSnapshot(["Untitled Folder"]);
      },
      (snapshot) => applied.push(snapshot),
    );

    await expect(refresher.refresh()).rejects.toThrow("database is locked");
    expect(applied).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(applied).toHaveLength(1);
    expect(applied[0]?.groups[0]?.name).toBe("Untitled Folder");
  });

  test("Item 8: failed selectNoteConversation and cancelCheck surface a problem notice", async () => {
    mocks.selectNoteConversation.mockRejectedValueOnce(new Error("database is locked"));
    selectConversation("pairing-1", "conv-1", "mind-1");
    await vi.waitFor(() => expect(useNotices.getState().errors).toHaveLength(1));

    useNotices.setState({ errors: [], confirmation: null });
    mocks.cancelCheck.mockRejectedValueOnce(new Error("database or disk is full"));
    useChecks.setState((state) => ({
      ...state,
      running: {
        ...state.running,
        "mind-1": { requestId: "req-1", action: "whole-mind" },
      },
    }));
    stopCheck("mind-1");
    await vi.waitFor(() => expect(useNotices.getState().errors).toHaveLength(1));
  });

  test("Item 9: background reads write to error log via logError without showing screen notices", async () => {
    mocks.listVersions.mockRejectedValueOnce(new Error("database is locked"));
    await preloadItemVersions({ kind: "mind", id: "m-1" });
    expect(mocks.logError).toHaveBeenCalled();
    expect(useNotices.getState().errors).toHaveLength(0);

    mocks.logError.mockClear();
    mocks.getCheckDecision.mockRejectedValueOnce(new Error("database or disk is full"));
    mocks.getAgents.mockRejectedValueOnce(new Error("ENOSPC: no space left on device, write"));

    function Probe() {
      useCheckDecision();
      useAgentsRead();
      return null;
    }

    const el = dom.createElement("div", {});
    container = el;
    dom.body.appendChild(el);
    root = createRoot(el);
    await act(async () => {
      root?.render(createElement(Probe));
    });
    await vi.waitFor(() => expect(mocks.logError.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(useNotices.getState().errors).toHaveLength(0);
  });

  test("refused stopInNote, off-settings calendar reconnect, and palette check failure all surface cleanly", async () => {
    mocks.stopInNote.mockRejectedValueOnce(new Error("attempt to write a readonly database"));
    await expect(stopInNote("conv-1")).resolves.toBeUndefined();
    expect(useNotices.getState().errors).toHaveLength(1);

    useNotices.setState({ errors: [], confirmation: null });
    useAppStore.setState({ settingsOpen: false, settingsPage: "general" });
    mocks.connectCalendar.mockRejectedValueOnce(new Error("database or disk is full"));
    await useCalendars.getState().connect("google");
    expect(useNotices.getState().errors).toHaveLength(1);

    useNotices.setState({ errors: [], confirmation: null });
    useChecks.setState({ cardOpen: {} });
    const openMind = vi.spyOn(useAppStore.getState(), "openMind").mockResolvedValue(undefined);
    try {
      mocks.holdMindCheck.mockResolvedValueOnce(true);
      mocks.planMindCheck.mockRejectedValueOnce(new Error("ENOSPC: no space left on device"));
      mocks.cancelCheck.mockRejectedValueOnce(new Error("database or disk is full"));
      await startCheckAsking("mind-palette");
      expect(useChecks.getState().cardOpen["mind-palette"]).toBe(true);
      expect(useNotices.getState().errors).toHaveLength(1);
      expect(mocks.logError).toHaveBeenCalled();
    } finally {
      openMind.mockRestore();
    }
  });

  test("followLayout retries a failed getLayout on layout.changed and applies it when core recovers", async () => {
    vi.useFakeTimers();
    const applied: unknown[] = [];
    const reported: unknown[] = [];
    const recovered = {
      groups: [{ id: "g1", tabs: [], activeTabId: null }],
      focusedGroupId: "g1",
      sidebarHidden: false,
      sidebarWidth: 260,
      assistant: { open: false, width: 320, height: 240, side: "right" },
    };
    mocks.getLayout
      .mockRejectedValueOnce(new Error("SQLITE_FULL: database or disk is full"))
      .mockResolvedValueOnce(recovered);

    const before = new Set(mocks.listeners.get("layout.changed") ?? []);
    followLayout(
      (patch) => applied.push(patch),
      (err) => reported.push(err),
    );
    const added = [...(mocks.listeners.get("layout.changed") ?? [])].filter(
      (listener) => !before.has(listener),
    );
    expect(added).toHaveLength(1);
    added[0]?.({ windowId: "main" });
    await vi.advanceTimersByTimeAsync(10);
    expect(reported).toHaveLength(1);
    expect(applied).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.getLayout).toHaveBeenCalledTimes(2);
    expect(applied).toEqual([{ layout: recovered, optimisticSourceBeside: null }]);
  });

  test("failed changeLayout after layout.changed does not resurrect a deleted Note tab", async () => {
    const withDeleted = {
      groups: [
        {
          id: "g1",
          tabs: [
            { id: "t-keep", item: { kind: "mind" as const, mindId: "m-keep" }, pinned: false },
            { id: "t-del", item: { kind: "mind" as const, mindId: "m-del" }, pinned: false },
          ],
          activeTabId: "t-del",
        },
      ],
      focusedGroupId: "g1",
      sidebarHidden: false,
      sidebarWidth: 260,
      assistant: { open: false, width: 320, height: 240, side: "right" as const },
    };
    const afterDelete = {
      ...withDeleted,
      groups: [
        {
          id: "g1",
          tabs: [
            { id: "t-keep", item: { kind: "mind" as const, mindId: "m-keep" }, pinned: false },
          ],
          activeTabId: "t-keep",
        },
      ],
    };

    let state = {} as ReturnType<typeof createLayoutSlice>;
    const set = (patch: Partial<ReturnType<typeof createLayoutSlice>>) => {
      state = { ...state, ...patch };
    };
    state = createLayoutSlice(
      set as Parameters<typeof createLayoutSlice>[0],
      () => state,
      () => undefined,
    );

    mocks.getLayout.mockResolvedValueOnce(withDeleted).mockResolvedValueOnce(afterDelete);
    await state.loadLayout();
    expect(state.layout?.groups[0]?.tabs).toHaveLength(2);

    const before = new Set(mocks.listeners.get("layout.changed") ?? []);
    followLayout(set as Parameters<typeof followLayout>[0], () => undefined);
    const added = [...(mocks.listeners.get("layout.changed") ?? [])].filter(
      (listener) => !before.has(listener),
    );
    added[0]?.({ windowId: "main" });
    await vi.waitFor(() => expect(state.layout?.groups[0]?.tabs).toHaveLength(1));

    mocks.changeLayout.mockRejectedValueOnce(new Error("EBUSY: resource busy or locked"));
    await state.changeLayout({
      type: "open",
      item: { kind: "document", documentId: "doc-1" },
      where: { in: "group" },
    });
    expect(state.layout?.groups[0]?.tabs.map((tab) => tab.id)).toEqual(["t-keep"]);
  });

  test("startCheckAsking surfaces error notice when the Note tab is viewing a historical version", async () => {
    const unregister = registerMindEditor("mind-old-ver", {} as never);
    const openMind = vi.spyOn(useAppStore.getState(), "openMind").mockResolvedValue(undefined);
    useVersionView.setState({
      byTab: {
        "tab-1": {
          target: { kind: "mind", id: "mind-old-ver" },
          version: {
            id: "v-1",
            number: 1,
            name: null,
            actor: { kind: "user" },
            createdAt: "2026-01-01T00:00:00.000Z",
            current: false,
            canPutBack: true,
            canRename: true,
            canCompare: true,
            autosave: false,
            check: null,
          },
          numbered: true,
          totalVersions: 2,
          comparing: false,
        },
      },
    });
    try {
      mocks.holdMindCheck.mockRejectedValueOnce(new Error("SQLITE_FULL: database or disk is full"));
      await startCheckAsking("mind-old-ver");
      expect(useNotices.getState().errors).toHaveLength(1);
    } finally {
      useVersionView.setState({ byTab: {} });
      openMind.mockRestore();
      unregister();
    }
  });

  test("meeting resume problem re-translates dynamically across language switches", async () => {
    useMeetings.setState({
      meetings: [
        {
          id: "meet-1",
          kind: "meeting",
          mindId: "mind-1",
          status: "stopped",
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: "2026-01-01T00:01:00.000Z",
          recordedMs: 60_000,
          recordingSince: null,
          pausedBy: null,
          systemAudio: false,
          microphonePausedAtMs: null,
          sources: { microphone: "off", systemAudio: "off" },
          audio: { kept: false, expiresAt: null },
          transcript: null,
          fill: null,
          gaps: [],
          saveError: null,
          screen: null,
          helpTemplate: "default",
        } as never,
      ],
      resumeProblems: {},
    });
    mocks.resumeMeeting.mockRejectedValueOnce(new Error("SQLITE_FULL: database or disk is full"));
    await useMeetings.getState().resume("meet-1");
    const problem = useMeetings.getState().resumeProblems["meet-1"];
    expect(typeof problem).toBe("function");
    if (typeof problem === "function") {
      expect(problem((k, p) => translate("en", k, p))).toBe(translate("en", "error.system.full"));
      expect(problem((k, p) => translate("zh-CN", k, p))).toBe(
        translate("zh-CN", "error.system.full"),
      );
    }
  });
});

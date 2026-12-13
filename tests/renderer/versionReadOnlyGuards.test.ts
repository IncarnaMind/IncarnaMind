import { DOMParser } from "linkedom";
import {
  act,
  type ComponentType,
  type Context,
  createContext,
  createElement,
  useContext,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { translate } from "../../src/shared/i18n";

const fallbackSlots = createContext<{
  menu: HTMLElement | null;
  more?: HTMLElement | null;
  badge: HTMLElement | null;
  suspended?: boolean;
}>({
  menu: null,
  more: null,
  badge: null,
});

const mocks = vi.hoisted(() => ({
  viewerHandles: [] as Array<{ kind: string; handle: unknown }>,
  listDeckProposals: vi.fn(),
  lastSlots: null as {
    menu: HTMLElement | null;
    more: HTMLElement | null;
    badge: HTMLElement | null;
  } | null,
  lastSuspended: undefined as boolean | undefined,
  slotsContext: null as Context<{
    menu: HTMLElement | null;
    more?: HTMLElement | null;
    badge: HTMLElement | null;
    suspended?: boolean;
  }> | null,
}));

vi.mock("../../src/renderer/src/core", () => {
  const base: Record<string, unknown> = {
    on: () => () => undefined,
    deckProposals: mocks.listDeckProposals,
    deckProposalPreview: vi.fn().mockResolvedValue(new Uint8Array()),
    acceptDeckProposal: vi.fn(),
    rejectDeckProposal: vi.fn(),
    undoDeckProposal: vi.fn(),
  };
  const core = new Proxy(base, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return vi.fn().mockResolvedValue([]);
    },
  });
  return { core, files: { pathFor: () => "" } };
});

vi.mock("../../src/renderer/src/i18n", () => ({
  useLanguage: () => "en",
  languageNow: () => "en",
  translateNow: (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate("en", key, params),
  useT: () => (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate("en", key, params),
}));

vi.mock("../../src/renderer/src/commands/handles", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useViewerHandle: (kind: string, handle: unknown) => {
      mocks.viewerHandles.push({ kind, handle });
    },
  };
});

vi.mock("../../src/renderer/src/components/MindEditor", () => ({
  MindEditor: () => {
    const slots = useContext(mocks.slotsContext ?? fallbackSlots);
    mocks.lastSlots = { menu: slots.menu, more: slots.more ?? null, badge: slots.badge };
    mocks.lastSuspended = slots.suspended;
    return createElement("div", { "data-testid": "mock-mind-editor" });
  },
}));

vi.mock("../../src/renderer/src/components/versions/ReadOnlyVersionView", () => ({
  ReadOnlyVersionView: () => createElement("div", { "data-testid": "mock-readonly-version" }),
}));

vi.mock("../../src/renderer/src/components/meetings/EventBar", () => ({
  EventBar: () => null,
}));
vi.mock("../../src/renderer/src/components/meetings/MeetingFoot", () => ({
  MeetingFoot: () => null,
  MeetingSheet: () => null,
  useMeetingFootShown: () => false,
  useSheetOpen: () => false,
}));
vi.mock("../../src/renderer/src/components/MeetingInMind", () => ({
  MeetingInMind: () => null,
}));
vi.mock("../../src/renderer/src/components/MakeSkillCard", () => ({
  MakeSkillCard: () => null,
}));
vi.mock("../../src/renderer/src/components/ExampleLine", () => ({
  ExampleLine: () => null,
}));
vi.mock("../../src/renderer/src/components/ExportResultLine", () => ({
  ExportResultLine: () => null,
}));
vi.mock("../../src/renderer/src/components/GettingStarted", () => ({
  useIsExample: () => false,
}));
vi.mock("../../src/renderer/src/components/assistant/NoteFootAsk", () => ({
  NoteFootAsk: () => null,
}));
vi.mock("../../src/renderer/src/components/providers/ChatReadinessNotice", () => ({
  ChatReadinessNotice: () => null,
}));
vi.mock("../../src/renderer/src/mindStyles", () => ({
  useWritingProperties: () => ({}),
}));

const DECK_DOC = {
  id: "deck-1",
  name: "Board.pptx",
  path: "/tmp/Board.pptx",
  kind: "pptx",
  contentHash: "hash-current",
  status: "ready",
  pageCount: 1,
  size: 100,
  createdAt: "2026-12-06T10:00:00.000Z",
  updatedAt: "2026-12-06T10:00:00.000Z",
  modifiedAt: "2026-12-06T10:00:00.000Z",
  linkedFolderId: null,
  notCited: false,
  error: null,
  web: null,
};

const PROPOSAL = {
  id: "prop-1",
  documentId: "deck-1",
  pairingId: "pair-1",
  agentName: "Claude Code",
  summary: "Update revenue figure",
  createdAt: "2026-12-06T10:05:00.000Z",
  items: [
    {
      slide: 1,
      shape: "3",
      before: "11%",
      after: "18%",
      overflow: null,
    },
  ],
};

const mindContextPath = "../../src/renderer/src/editor/mindContext.ts";
const deckProposalBarPath = "../../src/renderer/src/viewer/slides/DeckProposalBar.tsx";
const mindTabPath = "../../src/renderer/src/components/tabs/MindTab.tsx";
const appCommandsPath = "../../src/renderer/src/commands/app.ts";
const versionStorePath = "../../src/renderer/src/components/versions/useVersions.ts";
const noteControlsPath = "../../src/renderer/src/components/tabs/noteControls.ts";
const tabItemsPath = "../../src/renderer/src/components/tabs/tabItems.tsx";
const storePath = "../../src/renderer/src/store.ts";
const registryPath = "../../src/renderer/src/commands/registry.ts";
const palettePath = "../../src/renderer/src/palette.ts";

describe("Read-only version view guards (SlidesView proposals & MindTab Check)", () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(async () => {
    mocks.viewerHandles = [];
    mocks.lastSlots = null;
    mocks.listDeckProposals.mockReset().mockResolvedValue([PROPOSAL]);
    const mindContext = (await import(mindContextPath)) as {
      PageSlotsContext: Context<{ menu: HTMLElement | null; badge: HTMLElement | null }>;
    };
    mocks.slotsContext = mindContext.PageSlotsContext;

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
      ResizeObserver: class {
        observe() {}
        disconnect() {}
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
    const { useVersionView } = (await import(versionStorePath)) as {
      useVersionView: { setState(s: Record<string, unknown>): void };
    };
    useVersionView.setState({ byTab: {}, openSignal: {} });
    const { useNoteControls } = (await import(noteControlsPath)) as {
      useNoteControls: { setState(s: Record<string, unknown>): void };
    };
    useNoteControls.setState({ byTab: {} });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("useDeckProposals registers null for deckProposal handle in read-only historical view", async () => {
    const { useDeckProposals } = (await import(deckProposalBarPath)) as {
      useDeckProposals: (args: {
        document: typeof DECK_DOC;
        revision: null;
        readOnly: boolean;
        onAccepted(): void;
        onUndone(): void;
      }) => unknown;
    };

    function Harness({ readOnly }: { readOnly: boolean }) {
      useDeckProposals({
        document: DECK_DOC,
        revision: null,
        readOnly,
        onAccepted: () => undefined,
        onUndone: () => undefined,
      });
      return null;
    }

    await act(async () => {
      root.render(createElement(Harness, { readOnly: false }));
    });
    const liveHandles = mocks.viewerHandles.filter((h) => h.kind === "deckProposal");
    expect(liveHandles.at(-1)?.handle).toMatchObject({
      confirm: expect.any(Function),
      reject: expect.any(Function),
    });

    mocks.viewerHandles = [];
    await act(async () => {
      root.render(createElement(Harness, { readOnly: true }));
    });
    const historicalHandles = mocks.viewerHandles.filter((h) => h.kind === "deckProposal");
    expect(historicalHandles.length).toBeGreaterThan(0);
    expect(historicalHandles.at(-1)?.handle).toBeNull();
  });

  test("MindTab suppresses CheckBadge portal slots and blocks live Check commands while viewing an older Note version", async () => {
    const { useAppStore } = (await import(storePath)) as {
      useAppStore: { setState(s: Record<string, unknown>): void };
    };
    const { useVersionView } = (await import(versionStorePath)) as {
      useVersionView: {
        getState(): {
          open(
            tabId: string,
            target: { kind: "mind"; id: string },
            version: Record<string, unknown>,
            numbered: boolean,
            total: number,
          ): void;
          close(tabId: string): void;
        };
      };
    };
    const { useNoteControls } = (await import(noteControlsPath)) as {
      useNoteControls: { setState(s: Record<string, unknown>): void };
    };
    const { TabPlaceContext } = (await import(tabItemsPath)) as {
      TabPlaceContext: Context<{ groupId: string; tabId: string } | null>;
    };
    const { MindTab } = (await import(mindTabPath)) as {
      MindTab: ComponentType<{ mindId: string }>;
    };
    const { commands } = (await import(registryPath)) as {
      commands: {
        get(id: string): { when?(ctx: Record<string, unknown>): boolean } | undefined;
      };
    };
    await import(appCommandsPath);

    const controlsEl = document.createElement("div", {});
    const moreEl = document.createElement("div", {});
    useNoteControls.setState({
      byTab: { "tab-mind-1": { controls: controlsEl, more: moreEl } },
    });
    useAppStore.setState({
      minds: [
        {
          id: "mind-1",
          title: "Board memo",
          folderId: null,
          createdAt: "2026-12-06T10:00:00.000Z",
          updatedAt: "2026-12-06T10:00:00.000Z",
        },
      ],
      layout: {
        focusedGroupId: "group-1",
        groups: [
          {
            id: "group-1",
            activeTabId: "tab-mind-1",
            tabs: [{ id: "tab-mind-1", item: { kind: "mind", mindId: "mind-1" } }],
          },
        ],
      },
    });

    await act(async () => {
      root.render(
        createElement(
          TabPlaceContext.Provider,
          { value: { groupId: "group-1", tabId: "tab-mind-1" } },
          createElement(MindTab, { mindId: "mind-1" }),
        ),
      );
    });

    // Live view: menu portal is wired and mind.check is available.
    expect(mocks.lastSlots?.menu).toBe(controlsEl);
    const ctx = { selection: [], focus: null, surface: "palette" };
    expect(commands.get("mind.check")?.when?.(ctx)).toBe(true);

    // Open an older version in this tab: menu & badge portals must be null, and live Check commands must be blocked.
    await act(async () => {
      useVersionView.getState().open(
        "tab-mind-1",
        { kind: "mind", id: "mind-1" },
        {
          id: "cp-1",
          number: 1,
          name: null,
          actor: { kind: "user" },
          createdAt: "2026-12-06T10:00:00.000Z",
          current: false,
          canPutBack: true,
          canRename: true,
          canCompare: true,
          autosave: false,
          check: null,
        },
        true,
        2,
      );
    });
    expect(mocks.lastSlots?.menu).toBeNull();
    expect(mocks.lastSlots?.more).toBeNull();
    expect(mocks.lastSlots?.badge).toBeNull();
    expect(mocks.lastSuspended).toBe(true);
    expect(commands.get("mind.check")?.when?.(ctx)).toBe(false);
    expect(commands.get("mind.checkEverySentence")?.when?.(ctx)).toBe(false);
    expect(commands.get("mind.checks")?.when?.(ctx)).toBe(false);
    expect(commands.get("mind.checkContradictions")?.when?.(ctx)).toBe(false);
    expect(commands.get("mind.tieOut")?.when?.(ctx)).toBe(false);

    // Real palette contextAt() converts the front tab into focus: { kind: "mind", id }, and must STILL block Check & Tie out.
    const { contextAt } = (await import(palettePath)) as {
      contextAt(active: Element | null): Record<string, unknown>;
    };
    const paletteCtx = contextAt(null);
    expect(paletteCtx.focus).toEqual({ kind: "mind", id: "mind-1" });
    expect(commands.get("mind.check")?.when?.(paletteCtx)).toBe(false);
    expect(commands.get("mind.checkEverySentence")?.when?.(paletteCtx)).toBe(false);
    expect(commands.get("mind.checks")?.when?.(paletteCtx)).toBe(false);
    expect(commands.get("mind.checkContradictions")?.when?.(paletteCtx)).toBe(false);
    expect(commands.get("mind.tieOut")?.when?.(paletteCtx)).toBe(false);

    // Unit test for mindLiveShown with a mind focus and NO tabId:
    // blocked when that mind's front tab is viewing an old version, allowed for another mind.
    const targetsPath = "../../src/renderer/src/commands/targets";
    const { mindLiveShown, mindOf } = (await import(targetsPath)) as {
      mindLiveShown(c: Record<string, unknown>): string | null;
      mindOf(c: Record<string, unknown>): string | null;
    };
    const frontMindFocusNoTab = {
      selection: [],
      focus: { kind: "mind", id: "mind-1" },
      surface: "sidebar",
    };
    expect(mindLiveShown(frontMindFocusNoTab)).toBeNull();
    expect(mindOf(frontMindFocusNoTab)).toBeNull();
    expect(commands.get("mind.check")?.when?.(frontMindFocusNoTab)).toBe(false);
    expect(commands.get("mind.tieOut")?.when?.(frontMindFocusNoTab)).toBe(false);

    const otherMindFocusNoTab = {
      selection: [{ kind: "mind", id: "mind-2" }],
      focus: { kind: "mind", id: "mind-2" },
      surface: "sidebar",
    };
    expect(mindLiveShown(otherMindFocusNoTab)).toBe("mind-2");
    expect(mindOf(otherMindFocusNoTab)).toBe("mind-2");
    expect(commands.get("mind.check")?.when?.(otherMindFocusNoTab)).toBe(true);

    // Non-mind/non-tab focus (e.g. a figure chip or document ref inside a Note) falls back to the front tab:
    // blocked while viewing history, enabled again once back on the live Note.
    const otherFocusCtx = {
      selection: [],
      focus: { kind: "document", id: "doc-1" },
    };
    expect(commands.get("mind.checks")?.when?.(otherFocusCtx)).toBe(false);
    await act(async () => {
      useVersionView.getState().close("tab-mind-1");
    });
    expect(commands.get("mind.checks")?.when?.(otherFocusCtx)).toBe(true);
    expect(mindLiveShown(frontMindFocusNoTab)).toBe("mind-1");

    // editFromComposer refuses when the editor is not editable (e.g. suspended behind an old version).
    const editWithAiPath = "../../src/renderer/src/editWithAi";
    const { editFromComposer } = (await import(editWithAiPath)) as {
      editFromComposer(
        editor: { isDestroyed: boolean; isEditable: boolean },
        mindId: string,
        doc: unknown,
        instruction: string,
      ): boolean;
    };
    expect(
      editFromComposer({ isDestroyed: false, isEditable: false }, "mind-1", {}, "Rewrite"),
    ).toBe(false);
  });
});

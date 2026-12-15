/**
 * Note step duration display (live and reopened), failed run_analysis wording, and live
 * "Starting Python…" feedback in English and Simplified Chinese (#4213).
 */
import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { NoteStep, NoteTurn } from "../../src/core/api";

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
Object.assign(view, { getSelection: emptySelection });
Object.defineProperty(page, "getSelection", { value: emptySelection, configurable: true });
Object.defineProperty(page, "defaultView", { value: view, configurable: true });

const methods = new Proxy(
  {
    on: () => () => undefined,
    openMind: async () => ({ state: Y.encodeStateAsUpdate(new Y.Doc()), access: "edit" as const }),
    applyMindUpdate: async () => undefined,
    watchComparisonMind: async () => undefined,
    unwatchComparisonMind: async () => undefined,
    wallOfTurn: async () => null,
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
  clipboard: { writeText: async () => undefined },
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { useNoteAsks, useNoteColumns, useNoteTrails } = await import(
  "../../src/renderer/src/ownAiInNote"
);
const { useAppStore } = await import("../../src/renderer/src/store");
const noteColumnPath = "../../src/renderer/src/components/noteAsk/NoteColumn.tsx";
const {
  NoteConversationBody,
}: {
  NoteConversationBody: (props: {
    mindId: string;
    pairingId: string;
    conversationId: string | null;
    editor: Editor;
    agent: string;
    turns: readonly NoteTurn[] | null;
    className: string;
  }) => unknown;
} = await import(noteColumnPath);

const MIND_ID = "mind-figures";
const PAIRING_ID = "pairing-agy";
const CONV_ID = "conv-figures";

const makeTurn = (id: string, overrides: Partial<NoteTurn> = {}): NoteTurn => ({
  id,
  mindId: MIND_ID,
  mindTitle: "Figures note",
  mindDeleted: false,
  request: "Check the table totals",
  quote: "",
  reply: "",
  citations: [],
  checkDoc: null,
  outcome: "working",
  problem: null,
  mode: null,
  changedCount: 0,
  questions: [],
  closed: [],
  at: "2026-12-15T10:00:00.000Z",
  ...overrides,
});

describe("Note step durations, failed run_analysis wording, and Starting Python (#4213)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let editor: Editor;

  const setLanguage = (language: "en" | "zh-CN") => {
    useAppStore.setState({
      minds: [{ id: MIND_ID, title: "Figures note", autoTitle: "", folderId: "folder-1" }],
      settings: { language, user: {}, device: { gettingStarted: {} }, meetingAudio: "mic" },
    } as never);
  };

  beforeEach(() => {
    container = page.createElement("div", undefined);
    page.body.appendChild(container);
    root = createRoot(container);
    editor = new Editor({
      extensions: noteExtensions(),
      content: "<p>Totals</p>",
    });
    setLanguage("en");
    useNoteAsks.setState({ byConversation: {}, pendingByPairing: {}, endedByTurn: {} });
    useNoteTrails.setState({ byTurn: {} });
    useNoteColumns.setState({
      open: true,
      activeByPairing: {},
      selectedPairingByMind: {},
      seeded: {},
      adoptFirstByPairing: {},
      draftByMind: {},
      at: null,
      changed: 0,
      turnsCache: null,
      historyOpenRequested: false,
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    editor.destroy();
    container.remove();
  });

  const renderTurns = async (turns: readonly NoteTurn[]) => {
    await act(async () => {
      root.render(
        createElement(NoteConversationBody as never, {
          mindId: MIND_ID,
          pairingId: PAIRING_ID,
          conversationId: CONV_ID,
          editor,
          agent: "Antigravity",
          turns,
          className: "note-column-body",
        }),
      );
    });
  };

  // protects=a failed run_analysis step renders "Couldn’t work out figures" / "未能计算数字" in the failed list and opened steps, never "Worked out figures", and preserves its durationMs both live and reopened (#4213); fails_when=failed analysis reads as worked or duration disappears after reload
  test.each([
    {
      language: "en" as const,
      failedText: "Couldn’t work out figures",
      workedText: "Worked out figures",
      durationText: "45s",
    },
    {
      language: "zh-CN" as const,
      failedText: "未能计算数字",
      workedText: "计算了数字",
      durationText: "45 秒",
    },
  ])(
    "shows failed run_analysis wording and step duration across live and reopened turns ($language)",
    async (want) => {
      setLanguage(want.language);
      const steps: NoteStep[] = [
        {
          kind: "call",
          tool: "read_passages",
          summary: "Q3 report",
          documentId: "doc-1",
          done: true,
          durationMs: 42,
        },
        {
          kind: "call",
          tool: "run_analysis",
          summary: "Totals",
          done: false,
          durationMs: 45_000,
        },
      ];
      const turn = makeTurn("turn-failed-analysis", {
        outcome: "landed",
        reply: "Python could not start.",
        workedMs: 46_000,
        steps,
      });

      // Reopened turn (no live trail in memory): failed step shows immediately under collapsed steps.
      await renderTurns([turn]);
      const failedList = container.querySelector('[data-testid="note-column-failed-steps"]');
      expect(failedList?.textContent).toContain(want.failedText);
      expect(failedList?.textContent).toContain(want.durationText);
      expect(failedList?.textContent).not.toContain(want.workedText);

      // Open the step list: fast 42 ms step has no noisy duration badge, slow 45 s step shows 45s.
      const toggle = container.querySelector(
        '[data-testid="note-column-steps-toggle"]',
      ) as HTMLButtonElement | null;
      await act(async () => {
        toggle?.click();
      });
      const rows = [
        ...(container.querySelectorAll(
          '[data-testid="note-column-steps-list"] [data-testid="note-column-tool-row"]',
        ) as unknown as Iterable<HTMLElement>),
      ];
      expect(rows).toHaveLength(2);
      expect(rows[0]?.querySelector('[data-testid="note-column-step-duration"]')).toBeNull();
      expect(rows[1]?.textContent).toContain(want.failedText);
      expect(rows[1]?.textContent).not.toContain(want.workedText);
      expect(rows[1]?.querySelector('[data-testid="note-column-step-duration"]')?.textContent).toBe(
        want.durationText,
      );
    },
  );

  // protects=while run_analysis waits for Python to start, both the live working line and the opened step row say "Starting Python…" / "正在启动 Python…", then switch to "Working out figures" / "正在计算数字" once running (#4213); fails_when=the User sees generic working wording while Python starts
  test.each([
    {
      language: "en" as const,
      starting: "Starting Python…",
      running: "Working out figures",
    },
    {
      language: "zh-CN" as const,
      starting: "正在启动 Python…",
      running: "正在计算数字",
    },
  ])(
    "shows Starting Python while waiting for Python startup, then Working out figures ($language)",
    async (want) => {
      setLanguage(want.language);
      const turn = makeTurn("turn-starting-python", { outcome: "working" });
      useNoteTrails.setState({
        byTurn: {
          [turn.id]: {
            conversationId: CONV_ID,
            mindId: MIND_ID,
            state: "working",
            doing: {
              kind: "call",
              tool: "run_analysis",
              summary: "Totals",
              count: 1,
              startingPython: true,
            },
            steps: [
              {
                kind: "call",
                tool: "run_analysis",
                summary: "Totals",
                going: true,
                startingPython: true,
              },
            ],
            model: null,
            startedAt: turn.at,
            endedAt: null,
            fresh: false,
            renewed: false,
            documentsFound: 0,
            mode: null,
            askingSince: null,
            waitedMs: 0,
            changed: 0,
          },
        },
      });

      await renderTurns([turn]);
      const liveToggle = container.querySelector('[data-testid="note-column-live-toggle"]');
      expect(liveToggle?.textContent).toContain(want.starting);
      expect(liveToggle?.textContent).not.toContain(want.running);
      const stepRow = container.querySelector(
        '[data-testid="note-column-steps-list"] [data-testid="note-column-tool-row"]',
      );
      expect(stepRow?.textContent).toContain(want.starting);

      // Once Python starts executing, switches cleanly to Working out figures.
      const prevTrail = useNoteTrails.getState().byTurn[turn.id];
      if (!prevTrail) throw new Error("Missing live trail for turn");
      await act(async () => {
        useNoteTrails.setState({
          byTurn: {
            [turn.id]: {
              ...prevTrail,
              doing: { kind: "call", tool: "run_analysis", summary: "Totals", count: 1 },
              steps: [{ kind: "call", tool: "run_analysis", summary: "Totals", going: true }],
            },
          },
        });
      });
      expect(liveToggle?.textContent).toContain(want.running);
      expect(liveToggle?.textContent).not.toContain(want.starting);
      expect(stepRow?.textContent).toContain(want.running);
    },
  );
});

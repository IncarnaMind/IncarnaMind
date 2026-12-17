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

  // protects=a recorded run with two reads of our own Tool description files between real steps shows only the real steps and keeps consecutive Document reads grouped without counting the Tool files, in EN and zh-CN, while a User's own report_check.json in their Linked folder stays shown (#4213); fails_when=mcp/incarnamind_note/<tool>.json renders as a step or splits/inflates a reading summary, or a User file named report_check.json disappears
  test.each([
    {
      language: "en" as const,
      readSummary: "Read 2 Documents",
    },
    {
      language: "zh-CN" as const,
      readSummary: "读了 2 个文档",
    },
  ])(
    "hides Tool description file reads from recorded steps and reading summaries while keeping User report_check.json ($language)",
    async (want) => {
      setLanguage(want.language);
      const userFile = "/Users/alice/Documents/Harbour/report_check.json";
      const turn = makeTurn("turn-recorded-tool-schemas", {
        outcome: "landed",
        reply: "Checked.",
        workedMs: 12_000,
        steps: [
          {
            kind: "call",
            tool: "read_passages",
            summary: "Q3 report",
            documentId: "doc-1",
            done: true,
            durationMs: 1_200,
          },
          {
            kind: "own",
            action: {
              kind: "read",
              value: "/Users/alice/.agent/mcp/incarnamind_note/report_check.json",
            },
            durationMs: 50,
          },
          {
            kind: "own",
            action: {
              kind: "read",
              value: "/Users/alice/.agent/mcp/incarnamind_note/run_analysis.json",
            },
            durationMs: 40,
          },
          {
            kind: "call",
            tool: "read_passages",
            summary: "Q4 annex",
            documentId: "doc-2",
            done: true,
            durationMs: 2_300,
          },
          {
            kind: "own",
            action: {
              kind: "read",
              value: userFile,
            },
            durationMs: 1_100,
          },
          {
            kind: "call",
            tool: "report_check",
            summary: "Harbour notes",
            done: true,
            durationMs: 4_000,
          },
        ],
      });

      await renderTurns([turn]);
      const toggle = container.querySelector(
        '[data-testid="note-column-steps-toggle"]',
      ) as HTMLButtonElement | null;
      await act(async () => {
        toggle?.click();
      });

      const list = container.querySelector('[data-testid="note-column-steps-list"]');
      const text = list?.textContent ?? "";
      expect(text).not.toContain("incarnamind_note");
      expect(text).not.toContain("run_analysis.json");
      expect(text).toContain(want.readSummary);
      expect(text).toContain(userFile);

      // Only 3 visible rows: collapsed 2-Document read group + User's own report_check.json + report_check step.
      const readGroups = list?.querySelectorAll('[data-testid="note-column-reads-toggle"]') ?? [];
      const toolRows = list?.querySelectorAll('[data-testid="note-column-tool-row"]') ?? [];
      expect(readGroups).toHaveLength(1);
      expect(toolRows).toHaveLength(2);
    },
  );

  // protects=a run_analysis step that hit the 45 s start wait limit reads "Python is still starting" / "Python 仍在启动中" (never "Worked out figures" and never failed) (#4213); fails_when=stillStarting renders as worked or as failed
  test.each([
    {
      language: "en" as const,
      stillStarting: "Python is still starting",
      worked: "Worked out figures",
      failed: "Couldn’t work out figures",
    },
    {
      language: "zh-CN" as const,
      stillStarting: "Python 仍在启动中",
      worked: "计算了数字",
      failed: "未能计算数字",
    },
  ])(
    "renders still-starting run_analysis step in plain words without marking it worked or failed ($language)",
    async (want) => {
      setLanguage(want.language);
      const turn = makeTurn("turn-still-starting", {
        outcome: "landed",
        reply: "Python is still starting.",
        workedMs: 45_000,
        steps: [
          {
            kind: "call",
            tool: "run_analysis",
            summary: "Totals",
            stillStarting: true,
            durationMs: 45_000,
          },
        ],
      });

      await renderTurns([turn]);
      // Not a real failure: never appears in the collapsed failed-steps list.
      expect(container.querySelector('[data-testid="note-column-failed-steps"]')).toBeNull();

      const toggle = container.querySelector(
        '[data-testid="note-column-steps-toggle"]',
      ) as HTMLButtonElement | null;
      await act(async () => {
        toggle?.click();
      });
      const row = container.querySelector(
        '[data-testid="note-column-steps-list"] [data-testid="note-column-tool-row"]',
      );
      expect(row?.textContent).toContain(want.stillStarting);
      expect(row?.textContent).not.toContain(want.worked);
      expect(row?.textContent).not.toContain(want.failed);
    },
  );

  // protects=a run_analysis step that ended because Python was busy with other analyses reads in plain words (never "Worked out figures" and never failed) in EN and zh-CN (#4213); fails_when=pythonBusy renders as worked or as failed
  test.each([
    {
      language: "en" as const,
      busy: "Python was busy with other analyses",
      worked: "Worked out figures",
      failed: "Couldn’t work out figures",
    },
    {
      language: "zh-CN" as const,
      busy: "Python 正在处理其他分析",
      worked: "计算了数字",
      failed: "未能计算数字",
    },
  ])(
    "renders busy run_analysis step in plain words without marking it worked or failed ($language)",
    async (want) => {
      setLanguage(want.language);
      const turn = makeTurn("turn-python-busy", {
        outcome: "landed",
        reply: "Python was busy with other analyses.",
        workedMs: 300_000,
        steps: [
          {
            kind: "call",
            tool: "run_analysis",
            summary: "Totals",
            pythonBusy: true,
            durationMs: 300_000,
          },
        ],
      });

      await renderTurns([turn]);
      expect(container.querySelector('[data-testid="note-column-failed-steps"]')).toBeNull();

      const toggle = container.querySelector(
        '[data-testid="note-column-steps-toggle"]',
      ) as HTMLButtonElement | null;
      await act(async () => {
        toggle?.click();
      });
      const row = container.querySelector(
        '[data-testid="note-column-steps-list"] [data-testid="note-column-tool-row"]',
      );
      expect(row?.textContent).toContain(want.busy);
      expect(row?.textContent).not.toContain(want.worked);
      expect(row?.textContent).not.toContain(want.failed);
    },
  );
});

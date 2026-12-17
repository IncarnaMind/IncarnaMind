/**
 * Note conversation working line and grouped steps (#3940): while working, one non-wrapping line
 * that opens and closes grouped steps on press, closed at the start of every request; after the
 * reply, "Worked for Ns" opening to the same grouped steps; failed steps and unreadable Documents
 * visible without opening anything; and question cards kept standalone with the waiting line.
 */
import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import type { NoteQuestion, NoteStep, NoteTurn, NoteTurnChange } from "../../src/core/api";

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

const coreListeners = new Map<string, Set<(payload: unknown) => void>>();
const mockMindDocs = new Map<string, Y.Doc>();
const emitCoreEvent = (event: string, payload: unknown) => {
  for (const listener of coreListeners.get(event) ?? []) listener(payload);
};

const methods = new Proxy(
  {
    on: (event: string, listener: (payload: unknown) => void) => {
      const set = coreListeners.get(event) ?? new Set();
      set.add(listener);
      coreListeners.set(event, set);
      return () => set.delete(listener);
    },
    openMind: async (mindId: string) => {
      const doc = mockMindDocs.get(mindId) ?? new Y.Doc();
      return { state: Y.encodeStateAsUpdate(doc), access: "edit" as const };
    },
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
for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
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
// Loaded by path so the node typecheck reads no JSX.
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

const MIND_ID = "mind-harbour";
const PAIRING_ID = "pairing-claude";
const CONV_ID = "conv-harbour";

const readStep = (documentId: string, summary: string, part?: number): NoteStep => ({
  kind: "call",
  tool: "read_passages",
  summary,
  documentId,
  ...(part !== undefined && { part }),
});

const makeTurn = (id: string, overrides: Partial<NoteTurn> = {}): NoteTurn => ({
  id,
  mindId: MIND_ID,
  mindTitle: "Harbour notes",
  mindDeleted: false,
  request: "Compare the ten harbour reports",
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
  at: "2026-11-29T10:00:00.000Z",
  ...overrides,
});

const tenReadSteps = (): NoteStep[] => [
  readStep("doc-1", "Long harbour report", 33),
  readStep("doc-1", "Long harbour report", 66),
  readStep("doc-1", "Long harbour report"),
  ...Array.from({ length: 9 }, (_, index) =>
    readStep(`doc-${index + 2}`, `Interview ${index + 2}`),
  ),
];

describe("NoteConversationBody working line and grouped steps (#3940)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let editor: Editor;

  const setLanguage = (language: "en" | "zh-CN") => {
    useAppStore.setState({
      minds: [{ id: MIND_ID, title: "Harbour notes", autoTitle: "", folderId: "folder-1" }],
      settings: { language, user: {}, device: { gettingStarted: {} }, meetingAudio: "mic" },
    } as never);
  };

  beforeEach(() => {
    container = page.createElement("div", undefined);
    page.body.appendChild(container);
    root = createRoot(container);
    editor = new Editor({
      extensions: noteExtensions(),
      content: "<p>Notes</p>",
    });
    setLanguage("en");
    useNoteAsks.setState({
      byConversation: {},
      pendingByPairing: {},
      lastByMind: {},
      endedByTurn: {},
    });
    useNoteTrails.setState({ byTurn: {} });
    useNoteColumns.setState({ at: null });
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
          agent: "Claude Code",
          turns,
          className: "note-ask-panel-body",
        }),
      );
    });
  };

  test.each(["Working", ""])("shows a failed reasoning step as failed (%s)", async (text) => {
    await renderTurns([
      makeTurn("failed-thought", {
        outcome: "failed",
        workedMs: 1_000,
        steps: [{ kind: "reasoning", id: "thought", text, failed: true }],
      }),
    ]);
    const row = container.querySelector('[data-testid="note-column-reasoning-row"]');
    expect(row?.getAttribute("data-state")).toBe("failed");
    expect(row?.querySelector('[data-step-icon="failed"]')).not.toBeNull();
  });

  // protects=the live timeline starts open and groups ten Documents into one expandable row; fails_when=steps start closed, duplicate a long Document, or show percentages
  test("shows one working line that opens and closes grouped steps in EN and zh-CN", async () => {
    const turn = makeTurn("turn-1");
    const steps = tenReadSteps();
    useNoteTrails.setState({
      byTurn: {
        "turn-1": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "working",
          doing: { kind: "call", tool: "read_passages", summary: "Interview 10", count: 10 },
          steps,
          model: null,
          startedAt: new Date(Date.now() - 12_000).toISOString(),
          endedAt: null,
          fresh: false,
          renewed: false,
          documentsFound: 10,
          mode: null,
          askingSince: null,
          waitedMs: 0,
          changed: 0,
        },
      },
    });

    await renderTurns([turn]);

    const toggle = container.querySelector('[data-testid="note-column-live-toggle"]');
    expect(toggle?.textContent).toContain("Reading 10 Documents");
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).not.toContain("%");
    expect(container.textContent).not.toContain("it is long");

    const readsToggle = container.querySelector('[data-testid="note-column-reads-toggle"]');
    expect(readsToggle?.textContent).toContain("Read 10 Documents");
    expect(container.querySelectorAll('[data-testid="note-column-read-doc"]')).toHaveLength(0);

    // Pressing "Read 10 Documents" opens the ten distinct names, one row per Document.
    await act(async () => {
      (readsToggle as HTMLButtonElement | null)?.click();
    });
    const docs = [...container.querySelectorAll('[data-testid="note-column-read-doc"]')].map(
      (node) => node.textContent,
    );
    expect(docs).toHaveLength(10);
    expect(docs[0]).toBe("Long harbour report");
    expect(docs.filter((name) => name === "Long harbour report")).toHaveLength(1);
    expect(container.textContent).not.toContain("%");

    await act(async () => {
      (toggle as HTMLButtonElement | null)?.click();
    });
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-testid="note-column-steps-list"]')).toBeNull();

    // Chinese wording uses counter 个 and spacing.
    await act(async () => {
      setLanguage("zh-CN");
    });
    expect(
      container.querySelector('[data-testid="note-column-live-toggle"]')?.textContent,
    ).toContain("正在读 10 个文档");
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="note-column-live-toggle"]',
        ) as HTMLButtonElement | null
      )?.click();
    });
    expect(
      container.querySelector('[data-testid="note-column-reads-toggle"]')?.textContent,
    ).toContain("读了 10 个文档");
  });

  // protects=live steps start open and landed steps start collapsed; fails_when=either turn inherits the other's visibility
  test("starts new requests open and collapses landed turns to Worked for Ns", async () => {
    const startedAt = "2026-11-29T10:00:00.000Z";
    const endedAt = "2026-11-29T10:00:45.000Z";
    const turn1 = makeTurn("turn-1", { outcome: "landed", reply: "Here is the comparison." });
    const turn2 = makeTurn("turn-2", { outcome: "working", request: "Follow-up question" });
    useNoteTrails.setState({
      byTurn: {
        "turn-1": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "landed",
          doing: null,
          steps: tenReadSteps(),
          model: "claude-sonnet-5-5",
          startedAt,
          endedAt,
          fresh: false,
          renewed: false,
          documentsFound: 10,
          mode: null,
          askingSince: null,
          waitedMs: 0,
          changed: 0,
        },
        "turn-2": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "working",
          doing: { kind: "call", tool: "read_passages", summary: "New file", count: 1 },
          steps: [readStep("doc-new", "New file")],
          model: null,
          startedAt: new Date(Date.now() - 5_000).toISOString(),
          endedAt: null,
          fresh: false,
          renewed: false,
          documentsFound: 1,
          mode: null,
          askingSince: null,
          waitedMs: 0,
          changed: 0,
        },
      },
    });

    await renderTurns([turn1, turn2]);

    const landedToggle = container.querySelector('[data-testid="note-column-steps-toggle"]');
    expect(landedToggle?.textContent).toBe("Worked for 45s");
    expect(landedToggle?.textContent).not.toContain("only in part");
    expect(landedToggle?.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      (landedToggle as HTMLButtonElement | null)?.click();
    });
    expect(
      container.querySelector('[data-testid="note-column-reads-toggle"]')?.textContent,
    ).toContain("Read 10 Documents");
    const liveToggle = container.querySelector('[data-testid="note-column-live-toggle"]');
    expect(liveToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(liveToggle?.textContent).toContain("Reading “New file”");
  });

  // protects=a failed step or unreadable Document stays visible without opening anything when the request ends, in EN and zh-CN; fails_when=the failure is hidden inside collapsed steps
  test("keeps failed steps and unreadable Documents visible at the end without opening steps", async () => {
    const turn = makeTurn("turn-failed-step", {
      outcome: "landed",
      reply: "I summarized the nine readable reports.",
    });
    useNoteTrails.setState({
      byTurn: {
        "turn-failed-step": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "landed",
          doing: null,
          steps: [
            readStep("doc-1", "Report 1"),
            { kind: "call", tool: "read_passages", summary: "Corrupt scan.pdf", done: false },
            readStep("doc-2", "Report 2"),
            {
              kind: "call",
              tool: "propose_changes",
              summary: "",
              done: false,
              writeProblem: "too-long",
            },
            {
              kind: "call",
              tool: "propose_changes",
              summary: "",
              done: false,
              writeProblem: "table-align",
            },
            {
              kind: "call",
              tool: "create_mind",
              summary: "",
              done: false,
              writeProblem: "no-folders",
            },
            {
              kind: "own",
              action: { kind: "command", value: "python3 totals.py" },
              failed: true,
            },
          ],
          model: null,
          startedAt: "2026-11-29T10:00:00.000Z",
          endedAt: "2026-11-29T10:00:12.000Z",
          fresh: false,
          renewed: false,
          documentsFound: 3,
          mode: null,
          askingSince: null,
          waitedMs: 0,
          changed: 0,
        },
      },
    });

    await renderTurns([turn]);

    const toggle = container.querySelector('[data-testid="note-column-steps-toggle"]');
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    const visibleFailures = container.querySelector('[data-testid="note-column-failed-steps"]');
    expect(visibleFailures?.textContent).toContain("Couldn’t read “Corrupt scan.pdf”");
    expect(visibleFailures?.textContent).toContain(
      "Couldn’t change the note. The AI sent too much text at once. Ask it to write one section at a time.",
    );
    expect(visibleFailures?.textContent).toContain("The table’s alignment wasn’t changed.");
    expect(visibleFailures?.textContent).toContain("Share a Folder with it in Settings › AI");
    expect(visibleFailures?.textContent).toContain("Couldn’t finish a command");
    expect(visibleFailures?.textContent).not.toContain("python3 totals.py");
    expect(
      visibleFailures?.querySelectorAll('[data-step-icon="failed"]').length,
    ).toBeGreaterThanOrEqual(2);

    // Pressing the failed command row reveals the raw command verbatim, and pressing again hides it.
    const failedCmdBtn = visibleFailures?.querySelector(
      '[data-testid="own-step"][data-kind="command"]',
    ) as HTMLButtonElement | null;
    expect(failedCmdBtn?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      failedCmdBtn?.click();
    });
    expect(failedCmdBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(
      visibleFailures?.querySelector('[data-testid="note-column-command-code"]')?.textContent,
    ).toBe("python3 totals.py");
    await act(async () => {
      failedCmdBtn?.click();
    });
    expect(visibleFailures?.querySelector('[data-testid="note-column-command-code"]')).toBeNull();

    // In Chinese, natural failure phrasing with no bare 失败.
    await act(async () => {
      setLanguage("zh-CN");
    });
    const zhFailures = container.querySelector('[data-testid="note-column-failed-steps"]');
    expect(zhFailures?.textContent).toContain("无法读取“Corrupt scan.pdf”");
    expect(zhFailures?.textContent).toContain(
      "未能修改笔记。AI 一次发来的文字太多。可以让 AI 分章节写入。",
    );
    expect(zhFailures?.textContent).toContain("命令未能完成");
    expect(zhFailures?.textContent).not.toContain("失败");
    expect(zhFailures?.textContent).not.toContain("python3 totals.py");

    // Opening the steps moves the failures into chronological order without duplicating them.
    await act(async () => {
      (toggle as HTMLButtonElement | null)?.click();
    });
    expect(container.querySelector('[data-testid="note-column-failed-steps"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="note-column-steps-list"]')?.textContent,
    ).toContain("无法读取“Corrupt scan.pdf”");
  });

  // protects=command rows show only plain words (no raw command) and reveal the command in its own code box on press, every step row has a fixed-column icon, and no "Answered by" row repeats the model or elapsed time; fails_when=a closed command row prints raw shell text, clicking fails to reveal the command, or an "Answered by" row appears
  test("hides raw commands behind a press, renders kind icons, and omits the Answered by row", async () => {
    const turn = makeTurn("turn-commands", {
      outcome: "landed",
      reply: "Done reviewing the reports.",
    });
    useNoteTrails.setState({
      byTurn: {
        "turn-commands": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "landed",
          doing: null,
          steps: [
            { kind: "call", tool: "read_mind", summary: "Harbour notes", done: true },
            readStep("doc-1", "Report 1"),
            readStep("doc-2", "Report 2"),
            { kind: "call", tool: "read_passages", summary: "Corrupt scan", done: false },
            { kind: "call", tool: "propose_changes", summary: "Harbour notes", done: true },
            {
              kind: "own",
              action: { kind: "command", value: "python3 harbour_summary.py --year 2026" },
            },
            {
              kind: "own",
              action: { kind: "command", value: "python3 late_crossings.py > late.md" },
              by: "deny",
            },
          ],
          model: "claude-sonnet-5-5",
          startedAt: "2026-11-29T10:00:00.000Z",
          endedAt: "2026-11-29T10:00:08.000Z",
          fresh: false,
          renewed: false,
          documentsFound: 2,
          mode: null,
          askingSince: null,
          waitedMs: 0,
          changed: 1,
        },
      },
    });

    await renderTurns([turn]);
    const toggle = container.querySelector(
      '[data-testid="note-column-steps-toggle"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      toggle?.click();
    });

    const list = container.querySelector('[data-testid="note-column-steps-list"]');
    expect(list?.textContent).not.toContain("Answered by");
    expect(list?.textContent).not.toContain("harbour_summary.py");
    expect(list?.textContent).not.toContain("late_crossings.py");
    expect(list?.textContent).toContain("Ran a command");
    expect(list?.textContent).toContain("Didn’t run a command: you denied it");
    expect(list?.querySelectorAll('[data-step-icon="read"]').length).toBeGreaterThanOrEqual(2);
    expect(list?.querySelector('[data-step-icon="changed"]')).not.toBeNull();
    expect(list?.querySelector('[data-step-icon="failed"]')).not.toBeNull();
    expect(list?.querySelectorAll('[data-step-icon="command"]')).toHaveLength(2);

    const cmdButtons = [
      ...(list?.querySelectorAll('[data-testid="own-step"][data-kind="command"]') ?? []),
    ] as HTMLButtonElement[];
    expect(cmdButtons).toHaveLength(2);
    expect(cmdButtons[0]?.textContent).toBe("Ran a command");
    expect(cmdButtons[1]?.textContent).toBe("Didn’t run a command: you denied it");

    // Pressing the denied command row shows the exact command verbatim, pressing again closes it.
    await act(async () => {
      cmdButtons[1]?.click();
    });
    expect(cmdButtons[1]?.getAttribute("aria-expanded")).toBe("true");
    expect(list?.querySelector('[data-testid="note-column-command-code"]')?.textContent).toBe(
      "python3 late_crossings.py > late.md",
    );
    await act(async () => {
      cmdButtons[1]?.click();
    });
    expect(list?.querySelector('[data-testid="note-column-command-code"]')).toBeNull();

    // Chinese plain command wording, still no raw command when closed.
    await act(async () => {
      setLanguage("zh-CN");
    });
    expect(cmdButtons[0]?.textContent).toBe("运行了命令");
    expect(cmdButtons[1]?.textContent).toBe("未运行命令：你已拒绝");
    expect(list?.textContent).not.toContain("由 ");
  });

  // protects=the question card stays visible when prior steps are open or closed; fails_when=toggling prior steps also hides the question
  test("shows a waiting question card by itself while keeping prior steps toggleable", async () => {
    const question: NoteQuestion = {
      id: "q-1",
      action: { kind: "command", value: "python3 summary.py" },
      answers: ["once", "deny"],
      suggested: [],
      forRequest: [],
    };
    const turn = makeTurn("turn-q", { outcome: "working", questions: [question] });
    useNoteAsks.setState({
      byConversation: {
        [CONV_ID]: {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          turnId: "turn-q",
          pairingId: PAIRING_ID,
          state: "working",
          doing: null,
          quiet: false,
          reply: "",
          citations: [],
          agent: "Claude Code",
          changed: 0,
          made: [],
          waiting: [],
          problem: null,
          versions: null,
          fresh: false,
          mode: null,
          questions: [question],
          queued: [],
          held: [],
          startedAt: new Date(Date.now() - 6_000).toISOString(),
          documentsFound: 2,
          checkDoc: null,
          asked: { words: "Compare", quote: "", selection: null },
        },
      },
    });
    useNoteTrails.setState({
      byTurn: {
        "turn-q": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "working",
          doing: null,
          steps: [
            readStep("doc-1", "Interview 1"),
            readStep("doc-2", "Interview 2"),
            { kind: "own", action: question.action, going: true },
          ],
          model: null,
          startedAt: new Date(Date.now() - 6_000).toISOString(),
          endedAt: null,
          fresh: false,
          renewed: false,
          documentsFound: 2,
          mode: null,
          askingSince: Date.now(),
          waitedMs: 0,
          changed: 0,
        },
      },
    });

    await renderTurns([turn]);

    expect(container.querySelector('[data-testid="own-ask-card"]')).not.toBeNull();
    const waiting = container.querySelector('[data-testid="own-waiting"]');
    expect(waiting?.textContent).toContain("Waiting for you");
    expect(waiting?.getAttribute("aria-expanded")).toBe("true");
    expect(
      container.querySelector('[data-testid="note-column-reads-toggle"]')?.textContent,
    ).toContain("Read 2 Documents");

    await act(async () => {
      (waiting as HTMLButtonElement | null)?.click();
    });
    expect(waiting?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-testid="note-column-steps-list"]')).toBeNull();
    expect(container.querySelector('[data-testid="own-ask-card"]')).not.toBeNull();
  });

  // protects=each row carries one mark that also says running, stopped or failed; a row opens only for more than it already says; a step cut off while running is never said to have finished or not run; fails_when=a second status mark returns, a path opens to itself, or a cut-off step reads "Read" or "Didn't run"
  test("marks each step once, opens only for more, and keeps cut-off steps honest", async () => {
    const path = "~/Documents/harbour.txt";
    const steps: NoteStep[] = [
      { kind: "own", action: { kind: "read", value: path }, output: `${path}\n` },
      { kind: "own", action: { kind: "read", value: "~/tides.txt" }, output: "High water 06:12" },
      { kind: "own", action: { kind: "read", value: "~/ferry.txt" }, stopped: true },
      {
        kind: "own",
        action: { kind: "command", value: "sleep 60 && ./count.sh", description: "Count them" },
        by: "once",
        stopped: true,
      },
      { kind: "own", action: { kind: "command", value: "rm late.md" }, by: "stopped" },
      { kind: "own", action: { kind: "command", value: "cat ferry.log" }, going: true },
      {
        kind: "call",
        tool: "read_passages",
        summary: "",
        readBatch: { names: ["North Pier log"], total: 1 },
        going: true,
      },
      { kind: "call", tool: "propose_changes", summary: "Harbour notes", going: true },
    ];
    useNoteTrails.setState({
      byTurn: {
        "turn-marks": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "working",
          doing: null,
          steps,
          model: null,
          startedAt: "2026-11-29T10:00:00.000Z",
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
    await renderTurns([makeTurn("turn-marks")]);

    const rows = [
      ...(container.querySelectorAll(
        '[data-testid="note-column-steps-list"] .note-column-step-row',
      ) as unknown as Iterable<HTMLElement>),
    ];
    const seen = rows.map((row) => {
      const marks = [...row.querySelectorAll("[data-step-icon]")];
      expect(marks).toHaveLength(1);
      return {
        mark: marks[0]?.getAttribute("data-step-icon"),
        said: marks[0]?.getAttribute("aria-label") ?? null,
        words: row.textContent,
        opens: row.getAttribute("aria-expanded") !== null,
      };
    });
    expect(seen).toEqual([
      { mark: "read", said: null, words: `Read ${path}`, opens: false },
      { mark: "read", said: null, words: "Read ~/tides.txt", opens: true },
      { mark: "stopped", said: "Stopped", words: "Reading ~/ferry.txt", opens: false },
      { mark: "stopped", said: "Stopped", words: "Count them · allowed once", opens: true },
      {
        mark: "stopped",
        said: "Stopped",
        words: "Didn’t run a command: stopped before you answered",
        opens: true,
      },
      { mark: "running", said: "Running", words: "Running a command", opens: true },
      { mark: "running", said: "Running", words: "Reading “North Pier log”", opens: false },
      { mark: "running", said: "Running", words: "Changing “Harbour notes”", opens: false },
    ]);
    // A name cut short in the row stays readable on hover.
    expect(rows.at(-2)?.getAttribute("title")).toBe("Reading “North Pier log”");

    await act(async () => {
      setLanguage("zh-CN");
    });
    expect(rows.at(-1)?.querySelector("[data-step-icon]")?.getAttribute("aria-label")).toBe(
      "运行中",
    );
  });

  // protects=command rows display AI-supplied purposes (plain text via visible(), collapsing line breaks, showing direction-changing marks, never rendering markdown/links), put state first when denied or failed, fall back to "Ran a command" when purpose is empty, and keep the "· by" suffix in a non-shrinking span; fails_when=a purpose renders raw markdown, hides control characters, loses its state prefix, or merges the by suffix into the truncating label
  test("formats command rows with AI purposes, state-first errors, sanitization, and non-shrinking by suffix", async () => {
    const longPurpose =
      "Count every late crossing across all ten harbour reports and group delays by weekday, vessel, and pier ramp for the autumn 2026 review";
    const turn = makeTurn("turn-purposes", {
      outcome: "landed",
      reply: "Summarised the harbour commands.",
    });
    useNoteTrails.setState({
      byTurn: {
        "turn-purposes": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "landed",
          doing: null,
          steps: [
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 summary.py",
                description: "Summarise 07:40 delays",
              },
            },
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 empty_desc.py",
                description: "   \n\t  ",
              },
            },
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 denied.py",
                description: "Write late crossings to late.md",
              },
              by: "deny",
            },
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 failed.py",
                description: "Verify totals against CSV",
              },
              failed: true,
            },
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 tricky.py",
                description: "Check [link](https://example.test)\nwith \u202Ebidi\tand **stars**",
              },
            },
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 long.py",
                description: longPurpose,
              },
              by: "once",
            },
          ],
          model: "claude-sonnet-5-5",
          startedAt: "2026-11-29T10:00:00.000Z",
          endedAt: "2026-11-29T10:00:07.000Z",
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
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="note-column-steps-toggle"]',
        ) as HTMLButtonElement | null
      )?.click();
    });

    const list = container.querySelector('[data-testid="note-column-steps-list"]');
    const buttons = [
      ...(list?.querySelectorAll('[data-testid="own-step"][data-kind="command"]') ?? []),
    ] as HTMLButtonElement[];
    expect(buttons).toHaveLength(6);

    // 0: with purpose
    expect(buttons[0]?.textContent).toBe("Summarise 07:40 delays");
    // 1: whitespace-only purpose falls back to "Ran a command"
    expect(buttons[1]?.textContent).toBe("Ran a command");
    // 2: denied with purpose puts state FIRST
    expect(buttons[2]?.textContent).toBe("Not run, you denied it: Write late crossings to late.md");
    // 3: failed with purpose puts state FIRST
    expect(buttons[3]?.textContent).toBe("Couldn’t finish: Verify totals against CSV");
    // 4: line breaks & tabs collapsed, RLO visible as code, markdown/link stays plain text
    expect(buttons[4]?.textContent).toBe(
      "Check [link](https://example.test) with ⟨U+202E⟩bidi and **stars**",
    );
    expect(buttons[4]?.querySelector("a")).toBeNull();
    expect(buttons[4]?.querySelector("strong")).toBeNull();
    // 5: very long purpose stays in shrinking .note-column-step-label while " · allowed once" stays in non-shrinking .note-column-step-suffix
    const longLabel = buttons[5]?.querySelector(".note-column-step-label");
    const longSuffix = buttons[5]?.querySelector(".note-column-step-suffix");
    expect(longLabel?.textContent).toBe(longPurpose);
    expect(longSuffix?.textContent).toBe(" · allowed once");

    // Chinese state-first phrasing
    await act(async () => {
      setLanguage("zh-CN");
    });
    expect(buttons[1]?.textContent).toBe("运行了命令");
    expect(buttons[2]?.textContent).toBe("未运行，你已拒绝：Write late crossings to late.md");
    expect(buttons[3]?.textContent).toBe("未能完成：Verify totals against CSV");
    expect(buttons[5]?.querySelector(".note-column-step-suffix")?.textContent).toBe(
      " · 已允许一次",
    );
  });

  // protects=when a first-own turn has unasked command rows, the own-tools notice is absent from the step list and appears directly under the code box of every opened unasked command row (never under allowed/denied commands, never when steps are closed); fails_when=the notice appears in the step list, appears under a denied/allowed command, or fails to show under a second unasked command
  test("places the own-tools notice under every opened unasked command code box and never under asked commands", async () => {
    const turn = makeTurn("turn-own-cmd", { outcome: "landed", reply: "Finished." });
    useNoteTrails.setState({
      byTurn: {
        "turn-own-cmd": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "landed",
          doing: null,
          steps: [
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 first.py",
                description: "First unasked command",
              },
            },
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 second.py",
                description: "Second unasked command",
              },
            },
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 denied.py",
                description: "Denied command",
              },
              by: "deny",
            },
            {
              kind: "own",
              action: {
                kind: "command",
                value: "python3 allowed.py",
                description: "Allowed command",
              },
              by: "once",
            },
          ],
          model: null,
          startedAt: "2026-11-29T10:00:00.000Z",
          endedAt: "2026-11-29T10:00:05.000Z",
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
    // Never shown when steps are closed.
    expect(container.querySelector('[data-testid="own-first"]')).toBeNull();

    await act(async () => {
      (
        container.querySelector(
          '[data-testid="note-column-steps-toggle"]',
        ) as HTMLButtonElement | null
      )?.click();
    });
    // Still absent from the list while no command row is opened.
    expect(container.querySelector('[data-testid="own-first"]')).toBeNull();

    const buttons = [
      ...container.querySelectorAll('[data-testid="own-step"][data-kind="command"]'),
    ] as HTMLButtonElement[];
    expect(buttons).toHaveLength(4);

    // Opening denied or allowed command rows does NOT show the notice.
    await act(async () => {
      buttons[2]?.click();
      buttons[3]?.click();
    });
    expect(container.querySelector('[data-testid="own-first"]')).toBeNull();

    // Opening each unasked command row shows the notice directly under its code box.
    await act(async () => {
      buttons[0]?.click();
      buttons[1]?.click();
    });
    const notices = [...container.querySelectorAll('[data-testid="own-first"]')];
    expect(notices).toHaveLength(2);
    for (const notice of notices) {
      expect(notice.textContent).toBe(
        "You can see Claude Code’s own tool activity here. IncarnaMind can’t limit or undo those actions.",
      );
      expect(notice.previousElementSibling?.getAttribute("data-testid")).toBe(
        "note-column-command-code",
      );
    }

    // Works in Chinese too.
    await act(async () => {
      setLanguage("zh-CN");
    });
    expect(container.querySelector('[data-testid="own-first"]')?.textContent).toBe(
      "你可以查看 Claude Code 自行调用工具的步骤，IncarnaMind 无法限制或撤销这些操作。",
    );
  });

  // protects=when a first-own turn used its own tools unasked with no command row, the own-tools notice appears as a quiet last line at the foot of the opened steps list, never between rows and never while closed; fails_when=the notice is dropped, placed between rows, or shown while closed
  test("places the own-tools notice at the foot of opened steps when an unasked turn has no command row", async () => {
    const turn = makeTurn("turn-own-no-cmd", { outcome: "landed", reply: "Read the files." });
    useNoteTrails.setState({
      byTurn: {
        "turn-own-no-cmd": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "landed",
          doing: null,
          steps: [
            { kind: "call", tool: "read_mind", summary: "Harbour notes", done: true },
            { kind: "own", action: { kind: "read", value: "~/Documents/timetable-2026.csv" } },
            { kind: "call", tool: "propose_changes", summary: "Harbour notes", done: true },
          ],
          model: null,
          startedAt: "2026-11-29T10:00:00.000Z",
          endedAt: "2026-11-29T10:00:04.000Z",
          fresh: false,
          renewed: false,
          documentsFound: 0,
          mode: null,
          askingSince: null,
          waitedMs: 0,
          changed: 1,
        },
      },
    });

    await renderTurns([turn]);
    // Never shown while closed.
    expect(container.querySelector('[data-testid="own-first"]')).toBeNull();

    await act(async () => {
      (
        container.querySelector(
          '[data-testid="note-column-steps-toggle"]',
        ) as HTMLButtonElement | null
      )?.click();
    });
    const list = container.querySelector('[data-testid="note-column-steps-list"]');
    const notices = [...(list?.querySelectorAll('[data-testid="own-first"]') ?? [])];
    expect(notices).toHaveLength(1);
    expect(notices[0]?.textContent).toBe(
      "You can see Claude Code’s own tool activity here. IncarnaMind can’t limit or undo those actions.",
    );
    // Must be the VERY LAST item in the list (never between rows).
    expect(list?.lastElementChild?.querySelector('[data-testid="own-first"]')).toBe(notices[0]);
  });

  // protects=hand_over_file cards deduplicate per fileId across polls and v2 upgrades, coexist beside save_as_word cards, and show plain-words why when mindId is null (#3653, #3963); fails_when=polling or v2 stacks duplicate cards or omits the unchecked reason
  test("deduplicates handed-over file cards per fileId across polls and v2 and renders beside save_as_word", async () => {
    const turn = makeTurn("turn-handed", {
      outcome: "landed",
      reply: "Saved the Word brief and handed over your workbook and deck.",
    });
    const why = "Not checked: more than 1,000 typed numbers.";
    useAppStore.setState({
      documents: [
        { id: "d-deck", name: "Board review" },
        { id: "d-wb", name: "Large model" },
      ] as never,
      minds: [
        { id: MIND_ID, title: "Harbour notes", autoTitle: "", folderId: "folder-1" },
        { id: "m-v2", title: "Board review", autoTitle: "", folderId: "folder-1" },
      ] as never,
    });
    useNoteTrails.setState({
      byTurn: {
        "turn-handed": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "landed",
          doing: null,
          steps: [
            {
              kind: "call",
              tool: "save_as_word",
              summary: "Harbour brief",
              done: true,
              file: {
                path: "/Users/ada/Documents/IncarnaMind/Harbour brief.docx",
                name: "Harbour brief.docx",
              },
            },
            {
              kind: "call",
              tool: "hand_over_file",
              summary: "Board review",
              done: true,
              handed: {
                fileId: "f-deck",
                documentId: "d-deck",
                mindId: "m-v1",
                kind: "pptx",
                title: "Board review",
                version: 1,
                status: "running",
                why: null,
              },
            },
            // Poll on same fileId while running -> updates in place, no duplicate card.
            {
              kind: "call",
              tool: "hand_over_file",
              summary: "Board review",
              done: true,
              handed: {
                fileId: "f-deck",
                documentId: "d-deck",
                mindId: "m-v2",
                kind: "pptx",
                title: "Board review",
                version: 2,
                status: "not-checked",
                why: null,
              },
            },
            // Second distinct file over 1,000 typed numbers -> mindId: null with why.
            {
              kind: "call",
              tool: "hand_over_file",
              summary: "Large model",
              done: true,
              handed: {
                fileId: "f-wb",
                documentId: "d-wb",
                mindId: null,
                kind: "xlsx",
                title: "Large model",
                version: 1,
                status: "not-checked",
                why,
              },
            },
            // Failed hand_over_file -> no card, shown as failed step.
            {
              kind: "call",
              tool: "hand_over_file",
              summary: "Outside",
              done: false,
            },
          ],
          model: null,
          startedAt: "2026-11-29T10:00:00.000Z",
          endedAt: "2026-11-29T10:00:05.000Z",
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
    const cards = [...container.querySelectorAll('[data-testid="note-column-saved"]')];
    expect(cards).toHaveLength(3);
    // Card 0: save_as_word (.docx extension stripped, Show in Finder inside More menu)
    expect(cards[0]?.querySelector(".note-column-made-title")?.textContent).toBe("Harbour brief");
    expect(cards[0]?.querySelector('[data-testid="note-column-saved-more"]')).not.toBeNull();
    // Card 1: deduplicated Board review (v2, Check opens m-v2, More menu present)
    expect(cards[1]?.getAttribute("data-handed-file")).toBe("f-deck");
    expect(cards[1]?.textContent).toContain("Board review");
    expect(cards[1]?.querySelector('[data-testid="note-column-saved-check"]')).not.toBeNull();
    expect(cards[1]?.querySelector('[data-testid="note-column-saved-more"]')).not.toBeNull();
    const openMind = vi.fn();
    useAppStore.setState({ openMind });
    await act(async () => {
      (
        cards[1]?.querySelector(
          '[data-testid="note-column-saved-check"]',
        ) as HTMLButtonElement | null
      )?.click();
    });
    expect(openMind).toHaveBeenCalledWith("m-v2");
    // Card 2: Large model (mindId null -> Open only + why line)
    expect(cards[2]?.getAttribute("data-handed-file")).toBe("f-wb");
    expect(cards[2]?.querySelector('[data-testid="note-column-saved-check"]')).toBeNull();
    expect(cards[2]?.querySelector('[data-testid="note-column-saved-why"]')?.textContent).toBe(why);
    // Failed hand_over_file stays visible under the folded step line.
    expect(
      container.querySelector('[data-testid="note-column-failed-steps"]')?.textContent,
    ).toContain("Couldn’t add “Outside” to your Library");
  });

  // protects=opened step labels for read_passages(documentIds) stay bounded to two names plus the rest at 1, 2, 3 and 40 Documents in both EN and zh-CN, without quoting the remainder (#3977); fails_when=40 names render or the count falls inside quotes
  test.each([
    {
      language: "en" as const,
      expected: [
        "Read “Report 01”",
        "Read “Report 01” and “Report 02”",
        "Read “Report 01”, “Report 02” and 1 more",
        "Read “Report 01”, “Report 02” and 38 more",
      ],
      grouped40: "Report 01, Report 02 and 38 more",
      live40: "Reading “Report 01”, “Report 02” and 38 more",
    },
    {
      language: "zh-CN" as const,
      expected: [
        "读了“Report 01”",
        "读了“Report 01”和“Report 02”",
        "读了“Report 01”、“Report 02”等 3 个文档",
        "读了“Report 01”、“Report 02”等 40 个文档",
      ],
      grouped40: "Report 01、Report 02 等 40 个文档",
      live40: "正在读“Report 01”、“Report 02”等 40 个文档",
    },
  ])(
    "renders bounded read_passages(documentIds) step labels at 1, 2, 3 and 40 Documents in $language",
    async ({ language, expected, grouped40, live40 }) => {
      setLanguage(language);
      const batch40Ids = Array.from({ length: 40 }, (_, i) => `doc-${i + 1}`);
      const batch40: Extract<NoteStep, { kind: "call" }> = {
        kind: "call",
        tool: "read_passages",
        summary: "Report 01, Report 02 and 38 more",
        done: true,
        documentIds: batch40Ids,
        readBatch: { names: ["Report 01", "Report 02"], total: 40 },
      };
      const cases: Extract<NoteStep, { kind: "call" }>[] = [
        { kind: "call", tool: "read_passages", summary: "Report 01", documentId: "doc-1" },
        {
          kind: "call",
          tool: "read_passages",
          summary: "Report 01, Report 02",
          done: true,
          documentIds: ["doc-1", "doc-2"],
          readBatch: { names: ["Report 01", "Report 02"], total: 2 },
        },
        {
          kind: "call",
          tool: "read_passages",
          summary: "Report 01, Report 02 and 1 more",
          done: true,
          documentIds: ["doc-1", "doc-2", "doc-3"],
          readBatch: { names: ["Report 01", "Report 02"], total: 3 },
        },
        batch40,
      ];

      for (const [index, step] of cases.entries()) {
        const turnId = `turn-batch-${language}-${index}`;
        const turn = makeTurn(turnId, { outcome: "landed", reply: "Done." });
        await act(async () => {
          useNoteTrails.setState({
            byTurn: {
              [turnId]: {
                conversationId: CONV_ID,
                mindId: MIND_ID,
                state: "landed",
                doing: null,
                steps: [step],
                model: null,
                startedAt: "2026-11-29T10:00:00.000Z",
                endedAt: "2026-11-29T10:00:05.000Z",
                fresh: false,
                renewed: false,
                documentsFound: step.readBatch?.total ?? 1,
                mode: null,
                askingSince: null,
                waitedMs: 0,
                changed: 0,
              },
            },
          });
        });
        await renderTurns([turn]);
        await act(async () => {
          (
            container.querySelector(
              '[data-testid="note-column-steps-toggle"]',
            ) as HTMLButtonElement | null
          )?.click();
        });
        const label = container.querySelector(
          '[data-testid="note-column-steps-list"] .note-column-step-label',
        )?.textContent;
        expect(label).toBe(expected[index]);
      }

      // Grouped multi-step read row also uses the bounded batch label inside its expanded list,
      // and the live working line formats the 40-Document batch identically while running.
      const turnGroup = makeTurn(`turn-group-${language}`, { outcome: "working" });
      await act(async () => {
        useNoteTrails.setState({
          byTurn: {
            [turnGroup.id]: {
              conversationId: CONV_ID,
              mindId: MIND_ID,
              state: "working",
              doing: {
                kind: "call",
                tool: "read_passages",
                summary: "Report 01, Report 02 and 38 more",
                count: 40,
                documentIds: batch40Ids,
                readBatch: { names: ["Report 01", "Report 02"], total: 40 },
              },
              steps: [],
              model: null,
              startedAt: "2026-11-29T10:00:00.000Z",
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
      });
      await renderTurns([turnGroup]);
      expect(container.querySelector(".note-column-live-text")?.textContent).toBe(live40);

      const turnGroupedDone = makeTurn(`turn-grouped-done-${language}`, {
        outcome: "landed",
        reply: "Done.",
      });
      await act(async () => {
        useNoteTrails.setState({
          byTurn: {
            [turnGroupedDone.id]: {
              conversationId: CONV_ID,
              mindId: MIND_ID,
              state: "landed",
              doing: null,
              steps: [
                batch40,
                { kind: "call", tool: "read_passages", summary: "Appendix", documentId: "doc-41" },
              ],
              model: null,
              startedAt: "2026-11-29T10:00:00.000Z",
              endedAt: "2026-11-29T10:00:06.000Z",
              fresh: false,
              renewed: false,
              documentsFound: 41,
              mode: null,
              askingSince: null,
              waitedMs: 0,
              changed: 0,
            },
          },
        });
      });
      await renderTurns([turnGroupedDone]);
      await act(async () => {
        (
          container.querySelector(
            '[data-testid="note-column-steps-toggle"]',
          ) as HTMLButtonElement | null
        )?.click();
      });
      const header = container.querySelector(
        '[data-testid="note-column-reads-toggle"] .note-column-step-label',
      )?.textContent;
      expect(header).toBe(language === "en" ? "Read 41 Documents" : "读了 41 个文档");
      await act(async () => {
        (
          container.querySelector(
            '[data-testid="note-column-reads-toggle"]',
          ) as HTMLButtonElement | null
        )?.click();
      });
      const items = [...container.querySelectorAll('[data-testid="note-column-read-doc"]')].map(
        (el) => el.textContent,
      );
      expect(items).toEqual([grouped40, "Appendix"]);
    },
  );

  // protects=a stopped turn reads like a settled one, live and reopened: "Stopped after Ns" opening to every step in order with its mark, then one "Stopped." line; fails_when=the reads come back as a sentence, the failed read sits outside the list, or the top row is missing
  test.each([
    {
      language: "en" as const,
      top: "Stopped after 9s",
      line: "Stopped.",
      rows: [
        ["read", "Read “Harbour notes”"],
        ["read", "Read “Morning ferry log”"],
        ["failed", "Couldn’t read “Pier scan”"],
        ["stopped", "Running a command"],
      ],
    },
    {
      language: "zh-CN" as const,
      top: "已停止，用时 9 秒",
      line: "已停止。",
      rows: [
        ["read", "读了“Harbour notes”"],
        ["read", "读了“Morning ferry log”"],
        ["failed", "无法读取“Pier scan”"],
        ["stopped", "正在运行命令"],
      ],
    },
  ])("shows a stopped turn like a settled one, live and reopened, in $language", async (want) => {
    setLanguage(want.language);
    const steps: NoteStep[] = [
      { kind: "call", tool: "read_mind", summary: "Harbour notes", done: true },
      readStep("doc-1", "Morning ferry log"),
      { kind: "call", tool: "read_passages", summary: "Pier scan", done: false },
      { kind: "own", action: { kind: "command", value: "" }, stopped: true },
    ];
    const trail = {
      conversationId: CONV_ID,
      mindId: MIND_ID,
      state: "stopped" as const,
      doing: null,
      steps,
      model: null,
      startedAt: "2026-11-29T10:00:00.000Z",
      endedAt: "2026-11-29T10:00:09.000Z",
      fresh: false,
      renewed: false,
      documentsFound: 0,
      mode: null,
      askingSince: null,
      waitedMs: 0,
      changed: 0,
    };
    const texts = (selector: string) =>
      [...(container.querySelectorAll(selector) as unknown as Iterable<HTMLElement>)].map(
        (element) => element.textContent,
      );

    for (const reopened of [false, true]) {
      const id = reopened ? "stopped-reopened" : "stopped-live";
      await act(async () => {
        useNoteTrails.setState({ byTurn: reopened ? {} : { [id]: trail } });
      });
      await renderTurns([
        makeTurn(id, { outcome: "stopped", ...(reopened && { steps, workedMs: 9000 }) }),
      ]);
      const toggle = container.querySelector(
        '[data-testid="note-column-steps-toggle"]',
      ) as HTMLButtonElement | null;
      expect(toggle?.textContent).toBe(want.top);
      expect(texts('[data-testid="note-column-interrupted"]')).toEqual([want.line]);

      await act(async () => {
        toggle?.click();
      });
      const rows = [
        ...(container.querySelectorAll(
          ".note-column-step-row",
        ) as unknown as Iterable<HTMLElement>),
      ];
      // Every row is in the one list, in the order it happened.
      expect(
        rows.map((row) => [
          row.querySelector("[data-step-icon]")?.getAttribute("data-step-icon"),
          row.textContent,
        ]),
      ).toEqual(want.rows);
      expect(container.querySelectorAll(".note-column-list")).toHaveLength(1);
      expect(container.querySelector('[data-testid="note-column-failed-steps"]')).toBeNull();
      expect(texts('[data-testid="note-column-interrupted"]')).toEqual([want.line]);
      await act(async () => {
        toggle?.click();
      });
    }
  });

  // protects=a mixed run of a 2-part 11-Document Folder read, a single read, and a 40-Document batch sums to 52 unique Documents in the header, keeps Folder count on its row, keeps two same-prefix batches separate, and separates clippable names from non-shrinking counts (#3977); fails_when=header counts calls, Folder loses its count, distinct batches collapse, or long names clip the count
  test.each(["en", "zh-CN"] as const)(
    "renders mixed Folder+single+batch counts, distinct same-prefix batches, and clippable long names in %s",
    async (language) => {
      setLanguage(language);
      const folderPart1: NoteStep = {
        kind: "call",
        tool: "read_passages",
        summary: "Harbour · 6 Documents",
        done: true,
        documentIds: Array.from({ length: 6 }, (_, i) => `f-${i + 1}`),
        readBatch: {
          names: ["Harbour 01", "Harbour 02"],
          total: 6,
          folderId: "folder-harbour",
          folder: "Harbour",
        },
      };
      const folderPart2: NoteStep = {
        kind: "call",
        tool: "read_passages",
        summary: "Harbour · 6 Documents",
        done: true,
        documentIds: Array.from({ length: 6 }, (_, i) => `f-${i + 6}`),
        readBatch: {
          names: ["Harbour 06", "Harbour 07"],
          total: 6,
          folderId: "folder-harbour",
          folder: "Harbour",
        },
      };
      const singleRead: NoteStep = {
        kind: "call",
        tool: "read_passages",
        summary: "Appendix",
        documentId: "doc-single",
      };
      const batch40: NoteStep = {
        kind: "call",
        tool: "read_passages",
        summary: "Report 01, Report 02 and 38 more",
        done: true,
        documentIds: Array.from({ length: 40 }, (_, i) => `b-${i + 1}`),
        readBatch: { names: ["Report 01", "Report 02"], total: 40 },
      };

      const turnMixed = makeTurn(`turn-mixed-${language}`, { outcome: "landed", reply: "Done." });
      await act(async () => {
        useNoteTrails.setState({
          byTurn: {
            [turnMixed.id]: {
              conversationId: CONV_ID,
              mindId: MIND_ID,
              state: "landed",
              doing: null,
              steps: [folderPart1, folderPart2, singleRead, batch40],
              model: null,
              startedAt: "2026-11-29T10:00:00.000Z",
              endedAt: "2026-11-29T10:00:07.000Z",
              fresh: false,
              renewed: false,
              documentsFound: 52,
              mode: null,
              askingSince: null,
              waitedMs: 0,
              changed: 0,
            },
          },
        });
      });
      await renderTurns([turnMixed]);
      await act(async () => {
        (
          container.querySelector(
            '[data-testid="note-column-steps-toggle"]',
          ) as HTMLButtonElement | null
        )?.click();
      });
      expect(
        container.querySelector('[data-testid="note-column-reads-toggle"] .note-column-step-label')
          ?.textContent,
      ).toBe(language === "en" ? "Read 52 Documents" : "读了 52 个文档");
      await act(async () => {
        (
          container.querySelector(
            '[data-testid="note-column-reads-toggle"]',
          ) as HTMLButtonElement | null
        )?.click();
      });
      expect(
        [...container.querySelectorAll('[data-testid="note-column-read-doc"]')].map(
          (el) => el.textContent,
        ),
      ).toEqual(
        language === "en"
          ? ["Harbour · 11 Documents", "Appendix", "Report 01, Report 02 and 38 more"]
          : ["Harbour · 11 个文档", "Appendix", "Report 01、Report 02 等 40 个文档"],
      );

      // Two distinct batches with the same first two names keep separate rows and count 6 Documents.
      const samePrefixTurn = makeTurn(`turn-same-prefix-${language}`, {
        outcome: "landed",
        reply: "Done.",
      });
      await act(async () => {
        useNoteTrails.setState({
          byTurn: {
            [samePrefixTurn.id]: {
              conversationId: CONV_ID,
              mindId: MIND_ID,
              state: "landed",
              doing: null,
              steps: [
                {
                  kind: "call",
                  tool: "read_passages",
                  summary: "Meeting, Meeting and 1 more",
                  done: true,
                  documentIds: ["m1", "m2", "m3"],
                  readBatch: { names: ["Meeting", "Meeting"], total: 3 },
                },
                {
                  kind: "call",
                  tool: "read_passages",
                  summary: "Meeting, Meeting and 1 more",
                  done: true,
                  documentIds: ["m4", "m5", "m6"],
                  readBatch: { names: ["Meeting", "Meeting"], total: 3 },
                },
              ],
              model: null,
              startedAt: "2026-11-29T10:00:00.000Z",
              endedAt: "2026-11-29T10:00:04.000Z",
              fresh: false,
              renewed: false,
              documentsFound: 6,
              mode: null,
              askingSince: null,
              waitedMs: 0,
              changed: 0,
            },
          },
        });
      });
      await renderTurns([samePrefixTurn]);
      await act(async () => {
        (
          container.querySelector(
            '[data-testid="note-column-steps-toggle"]',
          ) as HTMLButtonElement | null
        )?.click();
      });
      expect(
        container.querySelector('[data-testid="note-column-reads-toggle"] .note-column-step-label')
          ?.textContent,
      ).toBe(language === "en" ? "Read 6 Documents" : "读了 6 个文档");
      await act(async () => {
        (
          container.querySelector(
            '[data-testid="note-column-reads-toggle"]',
          ) as HTMLButtonElement | null
        )?.click();
      });
      expect(container.querySelectorAll('[data-testid="note-column-read-doc"]')).toHaveLength(2);

      // Two 60-character names sit in .note-read-name spans while the trailing count sits in .note-read-fixed.
      const longFirst = "Quarterly Harbour Traffic Operations Audit Summary Report 01";
      const longSecond = "Quarterly Harbour Traffic Operations Audit Summary Report 02";
      expect(longFirst.length).toBe(60);
      expect(longSecond.length).toBe(60);
      const longTurn = makeTurn(`turn-long-${language}`, { outcome: "landed", reply: "Done." });
      await act(async () => {
        useNoteTrails.setState({
          byTurn: {
            [longTurn.id]: {
              conversationId: CONV_ID,
              mindId: MIND_ID,
              state: "landed",
              doing: null,
              steps: [
                {
                  kind: "call",
                  tool: "read_passages",
                  summary: `${longFirst}, ${longSecond} and 38 more`,
                  done: true,
                  documentIds: Array.from({ length: 40 }, (_, i) => `l-${i + 1}`),
                  readBatch: { names: [longFirst, longSecond], total: 40 },
                },
              ],
              model: null,
              startedAt: "2026-11-29T10:00:00.000Z",
              endedAt: "2026-11-29T10:00:05.000Z",
              fresh: false,
              renewed: false,
              documentsFound: 40,
              mode: null,
              askingSince: null,
              waitedMs: 0,
              changed: 0,
            },
          },
        });
      });
      await renderTurns([longTurn]);
      await act(async () => {
        (
          container.querySelector(
            '[data-testid="note-column-steps-toggle"]',
          ) as HTMLButtonElement | null
        )?.click();
      });
      const clipped = [...container.querySelectorAll(".note-read-name")].map(
        (el) => el.textContent,
      );
      const fixed = [...container.querySelectorAll(".note-read-fixed")]
        .map((el) => el.textContent)
        .join("");
      expect(clipped).toEqual([longFirst, longSecond]);
      expect(fixed).toContain(language === "en" ? "and 38 more" : "等 40 个文档");
    },
  );

  test("renders persisted steps, worked duration, and reading coverage line across reload in EN and zh-CN with unread breakdown on press", async () => {
    setLanguage("en");
    const openDocument = vi.fn().mockResolvedValue(null);
    useAppStore.setState({
      documents: [
        {
          id: "doc-unread-1",
          name: "Berth 7 Inspection.pdf",
          folderId: null,
          kind: "pdf",
          status: "ready",
          fileStatus: "ok",
          filePath: "/tmp/berth7.pdf",
          contentHash: "h1",
          createdAt: "2026-11-29T10:00:00.000Z",
          updatedAt: "2026-11-29T10:00:00.000Z",
        } as never,
      ],
      openDocument,
    });

    const incompleteTurn = makeTurn("turn-reading-incomplete", {
      outcome: "landed",
      reply: "Here are the main findings.",
      steps: [
        {
          kind: "call",
          tool: "read_passages",
          summary: "Q1 Report.pdf",
          documentId: "doc-read-1",
        },
        {
          kind: "call",
          tool: "search",
          summary: "tariff increase",
          done: true,
        },
      ],
      workedMs: 9_000,
      reading: {
        kind: "scope",
        total: 6,
        read: 2,
        readThisTurn: 2,
        readEarlier: 0,
        partial: 1,
        searched: 1,
        untouched: 2,
        searchedSet: true,
        documents: [
          { documentId: "doc-unread-1", name: "Berth 7 Inspection.pdf", state: "untouched" },
          { documentId: "doc-unread-2", name: "Q4 Customs Log.pdf", state: "untouched" },
          { documentId: "doc-searched-1", name: "Tariff Memo.md", state: "searched" },
          {
            documentId: "doc-partial-1",
            name: "Annual Ledger.xlsx",
            state: "partial",
            via: "code",
          },
          { documentId: "doc-read-1", name: "Q1 Report.pdf", state: "read" },
          { documentId: "doc-read-2", name: "Q2 Report.pdf", state: "read" },
        ],
      },
    });
    const allReadTurn = makeTurn("turn-reading-all", {
      outcome: "landed",
      reply: "All four documents match.",
      workedMs: 4_000,
      reading: {
        kind: "scope",
        total: 4,
        read: 4,
        readThisTurn: 4,
        readEarlier: 0,
        partial: 0,
        searched: 0,
        untouched: 0,
        searchedSet: false,
        documents: [
          { documentId: "d1", name: "Doc 1.md", state: "read" },
          { documentId: "d2", name: "Doc 2.md", state: "read" },
          { documentId: "d3", name: "Doc 3.md", state: "read" },
          { documentId: "d4", name: "Doc 4.md", state: "read" },
        ],
      },
    });
    const singleReadTurn = makeTurn("turn-reading-single", {
      outcome: "landed",
      reply: "Read the single document.",
      workedMs: 2_000,
      reading: {
        kind: "scope",
        total: 1,
        read: 1,
        readThisTurn: 1,
        readEarlier: 0,
        partial: 0,
        searched: 0,
        untouched: 0,
        searchedSet: false,
        documents: [{ documentId: "d-only", name: "Solo.md", state: "read" }],
      },
    });

    // Empty in-memory trails (simulating full restart): persisted steps, Worked for 9s, and reading lines all render.
    await renderTurns([incompleteTurn, allReadTurn, singleReadTurn]);

    const turns = container.querySelectorAll('[data-testid="note-column-turn"]');
    expect(turns).toHaveLength(3);
    expect(
      turns[0]?.querySelector('[data-testid="note-column-steps-toggle"]')?.textContent,
    ).toContain("Worked for 9s");
    const reading0 = turns[0]?.querySelector('[data-testid="note-column-reading"]');
    expect(reading0?.hasAttribute("data-incomplete")).toBe(true);
    expect(reading0?.querySelector('[data-testid="note-column-reading-toggle"]')?.textContent).toBe(
      "Read 2 of 6 Documents · 1 in part · 1 only searched · 2 not read",
    );
    const turnOrder = (turnEl: Element | undefined) =>
      [
        ...(turnEl?.querySelectorAll(
          '[data-testid="note-column-steps-toggle"], [data-testid="note-column-reading"], [data-testid="note-column-reply"], [data-testid="note-column-interrupted"]',
        ) ?? []),
      ].map((el) => el.getAttribute("data-testid"));
    expect(turnOrder(turns[0])).toEqual([
      "note-column-steps-toggle",
      "note-column-reading",
      "note-column-reply",
    ]);

    const reading1 = turns[1]?.querySelector('[data-testid="note-column-reading"]');
    expect(reading1?.hasAttribute("data-incomplete")).toBe(false);
    expect(reading1?.querySelector('[data-testid="note-column-reading-toggle"]')?.textContent).toBe(
      "Read all 4 Documents",
    );
    expect(turnOrder(turns[1])).toEqual(["note-column-reading", "note-column-reply"]);

    // Single-Document full read hides the reading line.
    expect(turns[2]?.querySelector('[data-testid="note-column-reading"]')).toBeNull();

    // Pressing the incomplete reading line opens the breakdown with unread groups first, opens live doc, and Esc closes.
    const toggle = reading0?.querySelector(
      '[data-testid="note-column-reading-toggle"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      toggle?.click();
    });
    const list = reading0?.querySelector('[data-testid="note-column-reading-list"]');
    expect(list).not.toBeNull();
    const groups = [...(list?.querySelectorAll(".note-column-reading-group") ?? [])].map((el) =>
      el.getAttribute("data-group"),
    );
    expect(groups).toEqual(["untouched", "searched", "partial", "read"]);

    const docBtn = list?.querySelector(
      '[data-testid="note-column-reading-doc"][data-document-id="doc-unread-1"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      docBtn?.click();
    });
    expect(openDocument).toHaveBeenCalledWith({ documentId: "doc-unread-1" });

    await act(async () => {
      const esc = Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
        key: "Escape",
      });
      list?.dispatchEvent(esc);
    });
    expect(reading0?.querySelector('[data-testid="note-column-reading-list"]')).toBeNull();

    // Switch to zh-CN and verify copy follows docs/agents/zh-CN.md spacing and terminology.
    await act(async () => {
      setLanguage("zh-CN");
    });
    expect(turns[0]?.querySelector('[data-testid="note-column-reading-toggle"]')?.textContent).toBe(
      "完整阅读 2/6 个文档 · 1 个仅读部分 · 1 个仅搜索 · 2 个未读",
    );
    expect(turns[1]?.querySelector('[data-testid="note-column-reading-toggle"]')?.textContent).toBe(
      "已完整阅读全部 4 个文档",
    );

    // Reading line also appears when reply is empty or when the run stopped mid-way.
    setLanguage("en");
    const stoppedAndEmpty: NoteTurn[] = [
      makeTurn("turn-empty-reply", {
        outcome: "landed",
        reply: "",
        changedCount: 1,
        workedMs: 5_000,
        reading: {
          kind: "scope",
          total: 5,
          read: 2,
          readThisTurn: 2,
          readEarlier: 0,
          partial: 0,
          searched: 0,
          untouched: 3,
          searchedSet: false,
          documents: [
            { documentId: "u1", name: "Unread 1.md", state: "untouched" },
            { documentId: "u2", name: "Unread 2.md", state: "untouched" },
            { documentId: "u3", name: "Unread 3.md", state: "untouched" },
            { documentId: "r1", name: "Read 1.md", state: "read" },
            { documentId: "r2", name: "Read 2.md", state: "read" },
          ],
        },
      }),
      makeTurn("turn-stopped-reading", {
        outcome: "stopped",
        reply: "",
        workedMs: 3_000,
        reading: {
          kind: "scope",
          total: 4,
          read: 1,
          readThisTurn: 1,
          readEarlier: 0,
          partial: 1,
          searched: 0,
          untouched: 2,
          searchedSet: false,
          documents: [
            { documentId: "s1", name: "Stopped U1.md", state: "untouched" },
            { documentId: "s2", name: "Stopped U2.md", state: "untouched" },
            { documentId: "s3", name: "Stopped P1.md", state: "partial" },
            { documentId: "s4", name: "Stopped R1.md", state: "read" },
          ],
        },
      }),
    ];
    await renderTurns(stoppedAndEmpty);
    const rendered = container.querySelectorAll('[data-testid="note-column-turn"]');
    expect(
      rendered[0]?.querySelector('[data-testid="note-column-reading-toggle"]')?.textContent,
    ).toBe("Read 2 of 5 Documents · 3 not read");
    expect(
      rendered[1]?.querySelector('[data-testid="note-column-reading-toggle"]')?.textContent,
    ).toBe("Read 1 of 4 Documents · 1 in part · 2 not read");
    // A stopped turn's coverage line sits above "Stopped.", matching the reply case (#4179).
    const orderIn = (turnEl: Element | undefined) =>
      [
        ...(turnEl?.querySelectorAll(
          '[data-testid="note-column-reading"], [data-testid="note-column-interrupted"]',
        ) ?? []),
      ].map((el) => el.getAttribute("data-testid"));
    expect(orderIn(rendered[1])).toEqual(["note-column-reading", "note-column-interrupted"]);

    await renderTurns([
      makeTurn("stopped-with-reply", {
        outcome: "stopped",
        reply: "Partial answer before stop.",
        workedMs: 4_000,
        steps: [{ kind: "call", tool: "read_passages", summary: "Stopped R1.md", done: true }],
        reading: stoppedAndEmpty[1]?.reading,
      }),
    ]);
    const withReply = container.querySelector('[data-testid="note-column-turn"]') ?? undefined;
    expect(turnOrder(withReply)).toEqual([
      "note-column-steps-toggle",
      "note-column-reading",
      "note-column-reply",
      "note-column-interrupted",
    ]);
  });

  // protects=an empty own change step (such as a reopened persisted change) never shows a bare "Changing " / "Changed " line, in EN or zh-CN (#4179); fails_when=empty change renders trailing space or omits the noun
  test.each([
    {
      language: "en" as const,
      expected: ["Changing a file", "Changed a file", "Didn’t change a file · denied"],
      bare: ["Changing ", "Changed ", "Didn’t change "],
    },
    {
      language: "zh-CN" as const,
      expected: ["正在修改文件", "修改了文件", "未修改文件 · 已拒绝"],
      bare: ["正在修改 ", "修改了 ", "未修改 "],
    },
  ])(
    "renders plain wording instead of bare Changing/Changed for empty change steps in $language",
    async (want) => {
      setLanguage(want.language);
      const turn = makeTurn("turn-empty-change", {
        outcome: "stopped",
        workedMs: 4_000,
        steps: [
          { kind: "own", action: { kind: "change", value: "" }, stopped: true },
          { kind: "own", action: { kind: "change", value: "" } },
          { kind: "own", action: { kind: "change", value: "" }, by: "deny" },
        ],
      });
      await renderTurns([turn]);
      const toggle = container.querySelector(
        '[data-testid="note-column-steps-toggle"]',
      ) as HTMLButtonElement | null;
      await act(async () => {
        toggle?.click();
      });
      const rows = [
        ...(container.querySelectorAll(
          '[data-testid="note-column-steps-list"] [data-testid="own-step"]',
        ) as unknown as Iterable<HTMLElement>),
      ];
      expect(rows.map((row) => row.textContent)).toEqual(want.expected);
      for (const row of rows) {
        for (const bad of want.bare) expect(row.textContent).not.toBe(bad);
        expect(row.querySelector("code")).toBeNull();
      }
    },
  );

  // protects=a finished reply shows the shared Note card for own-Note and other-Note changes across reload, keeps waiting counts live and strictly turn-scoped (dropping as the User accepts/rejects and saying what changed at zero), deduplicates per Note, opens at the first application's surviving Block else Note top (never the old cursor), handles removals, disables when deleted, and follows docs/agents/zh-CN.md 个段落; fails_when=an older turn inherits another turn's waiting proposals after reload, other-Note cards vanish after reload, waiting count stays static, Open overwrites first change or leaves old cursor, removals drop the card, or Chinese uses bare 段
  test("renders the shared Note card for own-Note and other-Note changes across reload, keeps waiting counts live and turn-scoped, jumps to the first surviving changed Block or Note top, and shows removal and Chinese 个段落 wording", async () => {
    const { readMindHandle } = await import("../../src/renderer/src/commands/handles");
    const { ProposalReview } = await import("../../src/renderer/src/editor/proposalReview");
    const { rememberTurnBlocks, useNamedChanges } = await import(
      "../../src/renderer/src/namedChanges"
    );
    const { setColumnOpen } = await import("../../src/renderer/src/ownAiInNote");
    const { MIND_CONTENT_FIELD, PROPOSAL_INSERT_MARK } = await import("../../src/core/api");
    const { translate } = await import("../../src/shared/i18n");
    const { decideProposals, recordProposalRequest } = await import("../../src/shared/proposals");

    const openMind = vi.fn();
    useAppStore.setState({
      openMind,
      minds: [
        { id: MIND_ID, title: "Harbour notes", autoTitle: "", folderId: "folder-1" },
        { id: "mind-new", title: "Ferry brief", autoTitle: "", folderId: "folder-1" },
        { id: "mind-other", title: "Timetable", autoTitle: "", folderId: "folder-1" },
      ] as never,
    });
    useNamedChanges.setState({ byTurn: {}, blocksByTurn: {} });
    mockMindDocs.clear();

    // Real Yjs doc for another Note (`mind-other`) with 2 waiting proposals for `req-other`
    // and 2 waiting proposals for `req-other-reject`.
    const otherDoc = new Y.Doc();
    const otherBlocks = otherDoc.getXmlFragment(MIND_CONTENT_FIELD);
    otherDoc.transact(() => {
      recordProposalRequest(otherDoc, "req-other", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pairing-1",
        createdAt: "2026-11-29T10:00:00.000Z",
      });
      recordProposalRequest(otherDoc, "req-other-reject", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pairing-1",
        createdAt: "2026-11-29T10:01:00.000Z",
      });
      const p1 = new Y.XmlElement("paragraph");
      p1.setAttribute("id", "other-1");
      const t1 = new Y.XmlText();
      t1.insert(0, "First waiting edit", {
        [PROPOSAL_INSERT_MARK]: { id: "po-1", request: "req-other" },
      });
      p1.insert(0, [t1]);
      const p2 = new Y.XmlElement("paragraph");
      p2.setAttribute("id", "other-2");
      const t2 = new Y.XmlText();
      t2.insert(0, "Second waiting edit", {
        [PROPOSAL_INSERT_MARK]: { id: "po-2", request: "req-other" },
      });
      p2.insert(0, [t2]);
      const p3 = new Y.XmlElement("paragraph");
      p3.setAttribute("id", "other-3");
      const t3 = new Y.XmlText();
      t3.insert(0, "Rejected edit", {
        [PROPOSAL_INSERT_MARK]: { id: "po-3", request: "req-other-reject" },
      });
      p3.insert(0, [t3]);
      otherBlocks.insert(0, [p1, p2, p3]);
    });
    mockMindDocs.set("mind-other", otherDoc);
    const otherUpdateListener = (update: Uint8Array) => {
      emitCoreEvent("mind.update", { mindId: "mind-other", update });
    };
    otherDoc.on("update", otherUpdateListener);

    const makeCard = (
      mindId: string,
      title: string,
      overrides: Partial<NoteTurnChange> = {},
    ): NoteTurnChange => ({
      mindId,
      title,
      changed: 0,
      added: 0,
      removed: 0,
      tablesAdded: 0,
      tablesRemoved: 0,
      waiting: 0,
      requests: [],
      blockIds: [],
      ...overrides,
    });

    editor.destroy();
    editor = new Editor({
      extensions: [...noteExtensions(), ProposalReview],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "b-1" },
            content: [{ type: "text", text: "Top paragraph." }],
          },
          {
            type: "paragraph",
            attrs: { id: "b-2" },
            content: [{ type: "text", text: "Second paragraph." }],
          },
          {
            type: "paragraph",
            attrs: { id: "b-3" },
            content: [
              { type: "text", text: "Third " },
              {
                type: "text",
                text: "waiting one",
                marks: [{ type: "proposalInsert", attrs: { id: "p-1", request: "req-new" } }],
              },
              { type: "text", text: " and " },
              {
                type: "text",
                text: "waiting two",
                marks: [{ type: "proposalInsert", attrs: { id: "p-2", request: "req-new" } }],
              },
              { type: "text", text: "." },
            ],
          },
        ],
      },
    });
    const handle = {
      editor,
      mindId: MIND_ID,
      doc: {} as never,
      cursorInMind: () => false,
      cursorPlaced: () => false,
      returnToNote: () => undefined,
    };
    readMindHandle.current = handle;

    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    const flushFrames = () => {
      while (frames.length > 0) frames.shift()?.(0);
    };

    try {
      // 1. Turn isolation after reload (zero in-memory trails!):
      //    Older turn had waiting proposals (`req-old`, now resolved); newer turn has 2 live waiting
      //    proposals (`req-new` on b-3). Older turn MUST NOT inherit newer turn's waiting proposals.
      const oldResolvedTurn = makeTurn("turn-old", {
        outcome: "landed",
        reply: "Updated the harbour summary.",
        changedCount: 0,
        noteChanges: [
          makeCard(MIND_ID, "Harbour notes", {
            changed: 2,
            waiting: 2,
            requests: ["req-old"],
            blockIds: ["b-2"],
          }),
        ],
      });
      const wroteTurn = makeTurn("turn-wrote", {
        outcome: "landed",
        reply: "Drafted the note.",
        changedCount: 2,
        noteChanges: [
          makeCard(MIND_ID, "Harbour notes", {
            filled: true,
            added: 2,
            requests: ["req-wrote"],
            blockIds: ["b-2"],
          }),
        ],
      });
      const newWaitingTurn = makeTurn("turn-new-wait", {
        outcome: "landed",
        reply: "Left two changes for you to review.",
        changedCount: 0,
        noteChanges: [
          makeCard(MIND_ID, "Harbour notes", {
            waiting: 2,
            requests: ["req-new"],
            blockIds: ["b-2"],
          }),
        ],
      });

      await renderTurns([oldResolvedTurn, wroteTurn, newWaitingTurn]);
      const turns = [...container.querySelectorAll('[data-testid="note-column-turn"]')];
      expect(turns).toHaveLength(3);

      const card0 = turns[0]?.querySelector('[data-testid="note-column-made"]');
      const card0Open = card0?.querySelector(
        '[data-testid="note-column-made-open"]',
      ) as HTMLButtonElement | null;
      const card0Main = card0?.querySelector(
        '[data-testid="note-column-made-main"]',
      ) as HTMLButtonElement | null;
      expect(card0).not.toBeNull();
      // The card itself can be pressed with no entry in Made by AI for the turn (#4154).
      expect(card0Main?.disabled).toBe(false);
      expect(card0?.getAttribute("data-clickable")).toBe("true");
      expect(card0Open?.disabled).toBe(false);
      expect(card0?.querySelector(".note-column-made-title")?.textContent).toBe("Harbour notes");
      expect(card0?.querySelector(".note-column-made-kind")?.textContent).toBe(
        "Changed 2 paragraphs",
      );
      expect(card0Open?.textContent).toBe("Open");
      expect(
        turns[0]?.querySelector('[data-testid="note-column-reply"]')?.contains(card0 ?? null),
      ).toBe(true);

      // Clicking Open on older resolved turn jumps to b-2, NEVER selecting newer turn's proposal on b-3.
      await act(async () => setColumnOpen(true));
      await act(async () => {
        card0Open?.click();
        flushFrames();
      });
      expect(useNoteColumns.getState().open).toBe(false);
      expect(openMind).toHaveBeenCalledWith(MIND_ID);
      expect(editor.state.selection.$from.parent.attrs.id).toBe("b-2");

      // Newer waiting turn shows its own 2 live waiting proposals and Open jumps to b-3.
      const card2 = turns[2]?.querySelector('[data-testid="note-column-made"]');
      const card2Open = card2?.querySelector(
        '[data-testid="note-column-made-open"]',
      ) as HTMLButtonElement | null;
      expect(card2?.querySelector(".note-column-made-kind")?.textContent).toBe("2 changes wait");
      await act(async () => {
        card2Open?.click();
        flushFrames();
      });
      expect(editor.state.selection.$from.parent.attrs.id).toBe("b-3");

      // Pressing the card does what Open does (#4154).
      editor.commands.setTextSelection(1);
      openMind.mockClear();
      await act(async () => setColumnOpen(true));
      await act(async () => {
        card0Main?.click();
        flushFrames();
      });
      expect(useNoteColumns.getState().open).toBe(false);
      expect(openMind).toHaveBeenCalledWith(MIND_ID);
      expect(editor.state.selection.$from.parent.attrs.id).toBe("b-2");

      // Chinese strings follow docs/agents/zh-CN.md rule 9 (个段落, not 段).
      await act(async () => setLanguage("zh-CN"));
      await renderTurns([oldResolvedTurn, wroteTurn, newWaitingTurn]);
      const zhTurns = [...container.querySelectorAll('[data-testid="note-column-turn"]')];
      expect(
        zhTurns[0]?.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
          ?.textContent,
      ).toBe("修改了 2 个段落");
      expect(
        zhTurns[0]?.querySelector('[data-testid="note-column-made"] .note-column-made-open')
          ?.textContent,
      ).toBe("打开");
      expect(
        zhTurns[1]?.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
          ?.textContent,
      ).toBe("写入了 2 个段落");
      expect(
        zhTurns[2]?.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
          ?.textContent,
      ).toBe("2 处修改等你确认");
      expect(translate("zh-CN", "noteAsk.done.changed.one")).toBe("在这篇笔记中修改了 1 个段落。");
      expect(translate("zh-CN", "noteAsk.done.changed.other", { count: 3 })).toBe(
        "在这篇笔记中修改了 3 个段落。",
      );
      expect(translate("zh-CN", "mindChanges.applied.changed.one", { mind: "摘要" })).toBe(
        "已修改“摘要”中的 1 个段落",
      );
      expect(translate("zh-CN", "mindChanges.applied.changed", { mind: "摘要", count: 2 })).toBe(
        "已修改“摘要”中的 2 个段落",
      );
      await act(async () => setLanguage("en"));
      await act(async () => {
        useAppStore.setState({
          minds: [
            { id: MIND_ID, title: "Harbour notes", autoTitle: "", folderId: "folder-1" },
            { id: "mind-new", title: "Ferry brief", autoTitle: "", folderId: "folder-1" },
            { id: "mind-other", title: "Timetable", autoTitle: "", folderId: "folder-1" },
          ] as never,
        });
      });

      // 2. Other Notes survive reload (zero trails) & live waiting count drops to 0 via Yjs updates.
      const otherNotesTurn = makeTurn("turn-other-reload", {
        outcome: "landed",
        reply: "Created Ferry brief and proposed two changes in Timetable.",
        noteChanges: [
          makeCard("mind-new", "Ferry brief", { created: true }),
          makeCard("mind-other", "Timetable", {
            waiting: 2,
            requests: ["req-other"],
            blockIds: ["other-1", "other-2"],
          }),
        ],
      });
      await renderTurns([otherNotesTurn]);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const otherCards = [...container.querySelectorAll('[data-testid="note-column-made"]')];
      expect(otherCards).toHaveLength(2);
      expect(otherCards[0]?.querySelector(".note-column-made-title")?.textContent).toBe(
        "Ferry brief",
      );
      expect(otherCards[0]?.querySelector(".note-column-made-kind")?.textContent).toBe("Note");
      expect(otherCards[1]?.querySelector(".note-column-made-title")?.textContent).toBe(
        "Timetable",
      );
      expect(otherCards[1]?.querySelector(".note-column-made-kind")?.textContent).toBe(
        "2 changes wait",
      );

      // Accept first proposal in Timetable -> count drops live from 2 to 1.
      await act(async () => {
        otherDoc.transact(() => {
          decideProposals(otherBlocks, (ref) => ref.id === "po-1", "accept");
        });
      });
      expect(otherCards[1]?.querySelector(".note-column-made-kind")?.textContent).toBe(
        "1 change waits",
      );

      // Reject second proposal in Timetable -> count hits 0; 1 accepted + 1 rejected shows
      // "Changed 1 paragraph" / "修改了 1 个段落" (never dropping the accepted change or claiming 2).
      await act(async () => {
        otherDoc.transact(() => {
          decideProposals(otherBlocks, (ref) => ref.id === "po-2", "reject");
        });
      });
      expect(otherCards[1]?.querySelector(".note-column-made-title")?.textContent).toBe(
        "Timetable",
      );
      expect(otherCards[1]?.querySelector(".note-column-made-kind")?.textContent).toBe(
        "Changed 1 paragraph",
      );
      expect(otherCards[1]?.querySelector(".note-column-made-open")?.textContent).toBe("Open");
      await act(async () => {
        useAppStore.setState(
          (state) => ({ settings: { ...state.settings, language: "zh-CN" } }) as never,
        );
      });
      expect(
        [...container.querySelectorAll('[data-testid="note-column-made"]')][1]?.querySelector(
          ".note-column-made-kind",
        )?.textContent,
      ).toBe("修改了 1 个段落");
      await act(async () => {
        useAppStore.setState(
          (state) => ({ settings: { ...state.settings, language: "en" } }) as never,
        );
      });

      // Reject-only proposal in Timetable -> count hits 0 with 0 accepted; shows only the Note's name and Open.
      const rejectOnlyTurn = makeTurn("turn-other-reject-only", {
        outcome: "landed",
        reply: "Proposed one change in Timetable.",
        noteChanges: [
          makeCard("mind-other", "Timetable", {
            waiting: 1,
            requests: ["req-other-reject"],
            waitingRequests: ["req-other-reject"],
            blockIds: ["other-3"],
          }),
        ],
      });
      await renderTurns([rejectOnlyTurn]);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(
        container.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
          ?.textContent,
      ).toBe("1 change waits");
      await act(async () => {
        otherDoc.transact(() => {
          decideProposals(otherBlocks, (ref) => ref.id === "po-3", "reject");
        });
      });
      const rejectCard = container.querySelector('[data-testid="note-column-made"]');
      expect(rejectCard?.querySelector(".note-column-made-title")?.textContent).toBe("Timetable");
      expect(rejectCard?.querySelector(".note-column-made-kind")).toBeNull();
      expect(rejectCard?.querySelector(".note-column-made-open")?.textContent).toBe("Open");

      // Reloaded card already hydrated with accepted: 1 does not double-count live decisions.
      const reloadedAcceptedTurn = makeTurn("turn-other-accepted-reload", {
        outcome: "landed",
        reply: "Updated Timetable.",
        noteChanges: [
          makeCard("mind-other", "Timetable", {
            changed: 1,
            accepted: 1,
            waiting: 0,
            requests: ["req-other"],
            waitingRequests: ["req-other"],
            blockIds: ["other-1"],
          }),
        ],
      });
      await renderTurns([reloadedAcceptedTurn]);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(
        container.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
          ?.textContent,
      ).toBe("Changed 1 paragraph");

      // A turn with 1 landed change + 2 waiting proposals on the same Note: once the waiting ones are
      // rejected, the card drops from "2 changes wait" to what actually landed ("Changed 1 paragraph").
      const mixedTurn = makeTurn("turn-mixed-waiting", {
        outcome: "landed",
        reply: "Updated one paragraph and proposed two more.",
        changedCount: 1,
        noteChanges: [
          makeCard(MIND_ID, "Harbour notes", {
            changed: 1,
            waiting: 2,
            requests: ["req-landed", "req-new"],
            waitingRequests: ["req-new"],
            blockIds: ["b-2"],
          }),
        ],
      });
      await renderTurns([mixedTurn]);
      expect(
        container.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
          ?.textContent,
      ).toBe("2 changes wait");
      const mixedSettledTurn = makeTurn("turn-mixed-settled", {
        outcome: "landed",
        reply: "Updated one paragraph and proposed two more.",
        changedCount: 1,
        noteChanges: [
          makeCard(MIND_ID, "Harbour notes", {
            changed: 1,
            waiting: 2,
            requests: ["req-landed", "req-rejected"],
            waitingRequests: ["req-rejected"],
            blockIds: ["b-2"],
          }),
        ],
      });
      await renderTurns([mixedSettledTurn]);
      expect(
        container.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
          ?.textContent,
      ).toBe("Changed 1 paragraph");

      // 3. Open keeps FIRST application of a turn (not latest), skips gone Block to nearest
      //    surviving changed Block, and falls back to Note's top (never old cursor).
      rememberTurnBlocks("turn-first-wins", MIND_ID, ["b-2"]);
      rememberTurnBlocks("turn-first-wins", MIND_ID, ["b-3"]);
      const firstWinsTurn = makeTurn("turn-first-wins", {
        outcome: "landed",
        reply: "Applied two edits.",
        changedCount: 2,
        noteChanges: [makeCard(MIND_ID, "Harbour notes", { changed: 2, blockIds: ["b-2", "b-3"] })],
      });
      const survivingFallbackTurn = makeTurn("turn-surviving", {
        outcome: "landed",
        reply: "First changed Block was removed later.",
        changedCount: 2,
        noteChanges: [
          makeCard(MIND_ID, "Harbour notes", { changed: 2, blockIds: ["b-gone", "b-3"] }),
        ],
      });
      const allGoneTurn = makeTurn("turn-all-gone", {
        outcome: "landed",
        reply: "All changed Blocks were undone.",
        changedCount: 1,
        noteChanges: [
          makeCard(MIND_ID, "Harbour notes", { changed: 1, blockIds: ["b-gone-1", "b-gone-2"] }),
        ],
      });
      await renderTurns([firstWinsTurn, survivingFallbackTurn, allGoneTurn]);
      const navOpens = [
        ...container.querySelectorAll<HTMLButtonElement>('[data-testid="note-column-made-open"]'),
      ];
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      await act(async () => {
        navOpens[0]?.click();
        flushFrames();
      });
      expect(editor.state.selection.$from.parent.attrs.id).toBe("b-2");

      editor.commands.setTextSelection(1);
      await act(async () => {
        navOpens[1]?.click();
        flushFrames();
      });
      expect(editor.state.selection.$from.parent.attrs.id).toBe("b-3");

      // All changed Blocks gone: jumps to Note's top (b-1), NEVER leaving cursor at b-3.
      expect(editor.state.selection.$from.parent.attrs.id).toBe("b-3");
      await act(async () => {
        navOpens[2]?.click();
        flushFrames();
      });
      expect(editor.state.selection.$from.parent.attrs.id).toBe("b-1");

      // 4. Removals (paragraphs-only, table-only, paragraphs + table) in EN and zh-CN.
      const removedParaTurn = makeTurn("turn-rm-para", {
        outcome: "landed",
        reply: "Removed two paragraphs.",
        changedCount: 2,
        noteChanges: [
          makeCard(MIND_ID, "Harbour notes", { changed: 2, removed: 2, blockIds: ["b-1"] }),
        ],
      });
      const removedTableTurn = makeTurn("turn-rm-table", {
        outcome: "landed",
        reply: "Removed the table.",
        changedCount: 0,
        noteChanges: [makeCard(MIND_ID, "Harbour notes", { tablesRemoved: 1, blockIds: ["b-1"] })],
      });
      const removedBothTurn = makeTurn("turn-rm-both", {
        outcome: "landed",
        reply: "Removed two paragraphs and a table.",
        changedCount: 2,
        noteChanges: [
          makeCard(MIND_ID, "Harbour notes", {
            changed: 2,
            removed: 2,
            tablesRemoved: 1,
            blockIds: ["b-1"],
          }),
        ],
      });
      await renderTurns([removedParaTurn, removedTableTurn, removedBothTurn]);
      const rmKindsEn = [
        ...container.querySelectorAll('[data-testid="note-column-made"] .note-column-made-kind'),
      ].map((el) => el.textContent);
      expect(rmKindsEn).toEqual([
        "Removed 2 paragraphs",
        "Removed 1 table",
        "Removed 2 paragraphs and 1 table",
      ]);
      await act(async () => setLanguage("zh-CN"));
      await renderTurns([removedParaTurn, removedTableTurn, removedBothTurn]);
      const rmKindsZh = [
        ...container.querySelectorAll('[data-testid="note-column-made"] .note-column-made-kind'),
      ].map((el) => el.textContent);
      expect(rmKindsZh).toEqual([
        "删除了 2 个段落",
        "删除了 1 个表格",
        "删除了 2 个段落和 1 个表格",
      ]);
      await act(async () => setLanguage("en"));

      // 5. Stopped and failed turns whose changes landed still show the card.
      const stoppedTurn = makeTurn("turn-stopped", {
        outcome: "stopped",
        changedCount: 1,
        noteChanges: [makeCard(MIND_ID, "Harbour notes", { changed: 1, blockIds: ["b-1"] })],
      });
      const failedTurn = makeTurn("turn-failed", {
        outcome: "failed",
        problem: "failed",
        reply: "Partial reply.",
        changedCount: 1,
        noteChanges: [makeCard(MIND_ID, "Harbour notes", { changed: 1, blockIds: ["b-2"] })],
      });
      await renderTurns([stoppedTurn, failedTurn]);
      const endTurns = [...container.querySelectorAll('[data-testid="note-column-turn"]')];
      expect(
        endTurns[0]?.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
          ?.textContent,
      ).toBe("Changed 1 paragraph");
      expect(
        endTurns[1]?.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
          ?.textContent,
      ).toBe("Changed 1 paragraph");

      // 6. Deleted Note: card is disabled and hides Open.
      const deletedTurn = makeTurn("turn-deleted", {
        mindId: "mind-gone",
        mindTitle: "Old brief",
        mindDeleted: true,
        outcome: "landed",
        reply: "Updated Old brief.",
        changedCount: 1,
        noteChanges: [makeCard("mind-gone", "Old brief", { changed: 1 })],
      });
      await renderTurns([deletedTurn]);
      const deletedCard = container.querySelector('[data-testid="note-column-made"]');
      const deletedMain = deletedCard?.querySelector(
        '[data-testid="note-column-made-main"]',
      ) as HTMLButtonElement | null;
      expect(deletedCard).not.toBeNull();
      expect(deletedCard?.getAttribute("data-disabled")).toBe("true");
      expect(deletedMain?.disabled).toBe(true);
      expect(deletedCard?.querySelector(".note-column-made-open")).toBeNull();
    } finally {
      otherDoc.off("update", otherUpdateListener);
      mockMindDocs.clear();
      if (readMindHandle.current === handle) readMindHandle.current = null;
      vi.stubGlobal("requestAnimationFrame", () => 0);
    }
  });

  // protects=pressing a page's card goes to its tab, as its Open does (#4154); fails_when=the press asks the layout for anything else, or a deleted page can still be pressed
  test("pressing a page's card opens its tab, and a deleted page's card can't be pressed", async () => {
    const { useCanvases } = await import("../../src/renderer/src/canvases");
    const { changeLayout: real } = useAppStore.getState();
    const { canvases } = useCanvases.getState();
    onTestFinished(async () => {
      await act(async () => {
        useAppStore.setState({ changeLayout: real });
        useCanvases.setState({ canvases });
      });
    });
    const changeLayout = vi.fn(async () => null);
    useAppStore.setState({ changeLayout });
    useCanvases.setState({ canvases: [{ id: "canvas-delays", title: "Delays" }] as never });
    useNoteTrails.setState({
      byTurn: {
        "turn-page": {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "landed",
          doing: null,
          steps: [
            {
              kind: "call",
              tool: "publish_canvas",
              summary: "Delays",
              done: true,
              canvasId: "canvas-delays",
              canvasVersion: 1,
            },
          ],
          model: null,
          startedAt: "2026-11-29T10:00:00.000Z",
          endedAt: "2026-11-29T10:00:05.000Z",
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

    await renderTurns([makeTurn("turn-page", { outcome: "landed", reply: "Published it." })]);
    const main = () =>
      container.querySelector(
        '[data-artifact-kind="canvas"] [data-testid="note-column-made-main"]',
      ) as HTMLButtonElement | null;
    await act(async () => main()?.click());
    expect(changeLayout).toHaveBeenCalledWith({
      type: "open",
      item: { kind: "canvas", canvasId: "canvas-delays" },
      preview: false,
      where: { in: "place" },
    });

    await act(async () => useCanvases.setState({ canvases: [{ id: "another" }] as never }));
    expect(main()?.disabled).toBe(true);
    expect(container.querySelector('[data-testid="note-column-made-open"]')).toBeNull();
  });

  // protects=turns saved before migration 178 (note_changes '[]') whose step left changes waiting in another Note still show the step's waiting count instead of falling through to "Note"; fails_when=a card with no request ids drops liveWaiting to 0 and renders "Note"
  test("keeps a pre-migration-178 step's saved waiting count when a card has no request ids", async () => {
    await act(async () => {
      useAppStore.setState({
        minds: [
          { id: MIND_ID, title: "Harbour notes", autoTitle: "", folderId: "folder-1" },
          { id: "mind-other", title: "Timetable", autoTitle: "", folderId: "folder-1" },
        ] as never,
      });
      useNoteTrails.setState({
        byTurn: {
          "turn-legacy-waiting": {
            conversationId: "conv-1",
            mindId: MIND_ID,
            state: "landed",
            doing: null,
            steps: [
              {
                kind: "call",
                tool: "propose_changes",
                summary: "Timetable",
                done: true,
                mindId: "mind-other",
                waiting: 2,
              },
            ],
            model: null,
            startedAt: "2026-11-29T10:00:00.000Z",
            endedAt: "2026-11-29T10:00:05.000Z",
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
    });
    const legacyWaitingTurn = makeTurn("turn-legacy-waiting", {
      outcome: "landed",
      reply: "Left two changes waiting in Timetable.",
      changedCount: 0,
    });
    await renderTurns([legacyWaitingTurn]);
    const legacyCard = container.querySelector(
      '[data-testid="note-column-made"]',
    ) as HTMLButtonElement | null;
    expect(legacyCard?.querySelector(".note-column-made-title")?.textContent).toBe("Timetable");
    expect(legacyCard?.querySelector(".note-column-made-kind")?.textContent).toBe("2 changes wait");
    await act(async () => {
      useAppStore.setState(
        (state) => ({ settings: { ...state.settings, language: "zh-CN" } }) as never,
      );
    });
    expect(
      container.querySelector('[data-testid="note-column-made"] .note-column-made-kind')
        ?.textContent,
    ).toBe("2 处修改等你确认");
    await act(async () => {
      useAppStore.setState(
        (state) => ({ settings: { ...state.settings, language: "en" } }) as never,
      );
    });
  });

  // protects=when a turn edits a draft while working and restores it to zero net change before finishing, the finished event replaces the working counts instead of keeping "Changed 1 paragraph" live; fails_when=keepTrail retains stale working noteChanges or changed counts or NoteColumn synthesizes a fallback card
  test("replaces working counts with the finished net result when a draft is restored before finishing", async () => {
    const { listen } = await import("../../src/renderer/src/ownAiInNote");
    listen();
    await act(async () => {
      useAppStore.setState({
        minds: [
          { id: MIND_ID, title: "Harbour notes", autoTitle: "", folderId: "folder-1" },
        ] as never,
      });
    });
    const baseEvent = {
      conversationId: "conv-1",
      mindId: MIND_ID,
      turnId: "turn-restored",
      pairingId: "pairing-1",
      doing: null,
      problem: null,
      reply: "",
      startedAt: "2026-11-29T10:00:00.000Z",
      waiting: [],
      made: [],
      fresh: false,
      renewed: false,
      quiet: false,
      model: null,
      steps: [],
      documentsFound: 0,
      questions: [],
      mode: null,
      modeNew: false,
      queued: [],
      held: [],
      askedIn: null,
      citations: [],
      checkDoc: null,
    };
    // While working, the draft reports 1 changed paragraph.
    await act(async () => {
      emitCoreEvent("agents.noteTurn", {
        ...baseEvent,
        state: "working" as const,
        applied: [{ mindId: MIND_ID, request: "req-1", changed: 1, added: 0, tables: 0 }],
        noteChanges: [
          {
            mindId: MIND_ID,
            title: "Harbour notes",
            changed: 1,
            added: 0,
            removed: 0,
            tablesAdded: 0,
            tablesRemoved: 0,
            waiting: 0,
            requests: ["req-1"],
            blockIds: ["b-1"],
          },
        ],
      });
    });
    expect(useNoteTrails.getState().byTurn["turn-restored"]?.changed).toBe(1);

    // Before finishing, the AI restores the draft so net change is 0 and nothing waits.
    await act(async () => {
      emitCoreEvent("agents.noteTurn", {
        ...baseEvent,
        state: "landed" as const,
        reply: "Left the note as it was.",
        applied: [
          { mindId: MIND_ID, request: "req-1", changed: 1, added: 0, tables: 0 },
          { mindId: MIND_ID, request: "req-2", changed: -1, added: 0, tables: 0 },
        ],
        noteChanges: [],
      });
    });
    expect(useNoteTrails.getState().byTurn["turn-restored"]?.changed).toBe(0);
    expect(useNoteTrails.getState().byTurn["turn-restored"]?.noteChanges).toEqual([
      expect.objectContaining({
        mindId: MIND_ID,
        title: "Harbour notes",
        changed: 0,
        added: 0,
        removed: 0,
        tablesAdded: 0,
        tablesRemoved: 0,
        waiting: 0,
      }),
    ]);

    const restoredTurn = makeTurn("turn-restored", {
      outcome: "landed",
      reply: "Left the note as it was.",
      changedCount: 0,
      noteChanges: [
        {
          mindId: MIND_ID,
          title: "Harbour notes",
          changed: 0,
          added: 0,
          removed: 0,
          tablesAdded: 0,
          tablesRemoved: 0,
          waiting: 0,
          requests: ["req-1", "req-2"],
          waitingRequests: [],
          blockIds: ["b-1"],
        },
      ],
    });
    await renderTurns([restoredTurn]);
    const liveCard = container.querySelector('[data-testid="note-column-made"]');
    expect(liveCard?.querySelector(".note-column-made-title")?.textContent).toBe("Harbour notes");
    expect(liveCard?.querySelector(".note-column-made-kind")).toBeNull();
    expect(liveCard?.querySelector(".note-column-made-open")?.textContent).toBe("Open");

    // In Chinese: shows the Note's name and 打开 with no count label.
    await act(async () => {
      setLanguage("zh-CN");
    });
    expect(liveCard?.querySelector(".note-column-made-title")?.textContent).toBe("Harbour notes");
    expect(liveCard?.querySelector(".note-column-made-kind")).toBeNull();
    expect(liveCard?.querySelector(".note-column-made-open")?.textContent).toBe("打开");

    // After reload (no in-memory trail): the persisted zero-net card still shows name and 打开 / Open.
    useNoteTrails.setState({ byTurn: {} });
    await renderTurns([restoredTurn]);
    const reloadedCard = container.querySelector('[data-testid="note-column-made"]');
    expect(reloadedCard?.querySelector(".note-column-made-title")?.textContent).toBe(
      "Harbour notes",
    );
    expect(reloadedCard?.querySelector(".note-column-made-kind")).toBeNull();
    expect(reloadedCard?.querySelector(".note-column-made-open")?.textContent).toBe("打开");
    await act(async () => {
      setLanguage("en");
    });
    expect(reloadedCard?.querySelector(".note-column-made-open")?.textContent).toBe("Open");

    // When a finished event carries a zero-net card with nothing waiting, only the Note's name and Open render.
    await act(async () => {
      emitCoreEvent("agents.noteTurn", {
        ...baseEvent,
        turnId: "turn-restored-card",
        state: "working" as const,
        applied: [{ mindId: MIND_ID, request: "req-3", changed: 1, added: 0, tables: 0 }],
        noteChanges: [
          {
            mindId: MIND_ID,
            title: "Harbour notes",
            changed: 1,
            added: 0,
            removed: 0,
            tablesAdded: 0,
            tablesRemoved: 0,
            waiting: 0,
            requests: ["req-3"],
            blockIds: ["b-1"],
          },
        ],
      });
      emitCoreEvent("agents.noteTurn", {
        ...baseEvent,
        turnId: "turn-restored-card",
        state: "landed" as const,
        reply: "Restored the paragraph.",
        applied: [
          { mindId: MIND_ID, request: "req-3", changed: 1, added: 0, tables: 0 },
          { mindId: MIND_ID, request: "req-4", changed: -1, added: 0, tables: 0 },
        ],
        noteChanges: [
          {
            mindId: MIND_ID,
            title: "Harbour notes",
            changed: 0,
            added: 0,
            removed: 0,
            tablesAdded: 0,
            tablesRemoved: 0,
            waiting: 0,
            requests: ["req-3", "req-4"],
            blockIds: ["b-1"],
          },
        ],
      });
    });
    const restoredCardTurn = makeTurn("turn-restored-card", {
      outcome: "landed",
      reply: "Restored the paragraph.",
      changedCount: 0,
    });
    await renderTurns([restoredCardTurn]);
    const card = container.querySelector('[data-testid="note-column-made"]');
    expect(card?.querySelector(".note-column-made-title")?.textContent).toBe("Harbour notes");
    expect(card?.querySelector(".note-column-made-kind")).toBeNull();
    expect(card?.querySelector(".note-column-made-open")?.textContent).toBe("Open");
  });

  // protects=on the conversation-files path, where no reply carries a Citation, a landed reply with words offers Check and Put it in the note in English and Chinese, one line with nothing to check shows the Note's nothing-to-check words, a reply that changed the Note offers neither, and with the switch off an uncited reply still offers neither (#4392); fails_when=a files-path reply needs a Citation for its controls, or the switch-off rule changes
  test.each([
    { language: "en", check: "Check", put: "Put it in the note", nothing: "Nothing to check yet" },
    { language: "zh-CN", check: "核对", put: "放入笔记", nothing: "还没有可核对的内容" },
  ] as const)(
    "offers Check and Put it in the note on an uncited reply on the conversation-files path, in $language",
    async (want) => {
      setLanguage(want.language);
      const facts = "The ferry carried 212,000 passengers in 2025. The second ramp opens in 2029.";
      const controls = () => ({
        check: container.querySelector('[data-testid="reply-check"]'),
        put: container.querySelector('[data-testid="note-column-put-in-note"]'),
      });

      await renderTurns([
        makeTurn(`turn-files-${want.language}`, {
          outcome: "landed",
          reply: facts,
          filesPath: true,
        }),
      ]);
      expect(controls().check?.textContent).toBe(want.check);
      expect(controls().put?.textContent).toBe(want.put);

      await renderTurns([
        makeTurn(`turn-files-short-${want.language}`, {
          outcome: "landed",
          reply: "Hello!",
          filesPath: true,
        }),
      ]);
      expect(controls().put?.textContent).toBe(want.put);
      const nothing = controls().check?.querySelector("button");
      expect(nothing?.getAttribute("title")).toBe(want.nothing);
      expect(nothing?.hasAttribute("disabled")).toBe(true);

      await renderTurns([
        makeTurn(`turn-files-changed-${want.language}`, {
          outcome: "landed",
          reply: facts,
          filesPath: true,
          changedCount: 2,
        }),
      ]);
      expect(controls()).toEqual({ check: null, put: null });

      await renderTurns([
        makeTurn(`turn-old-${want.language}`, { outcome: "landed", reply: facts }),
      ]);
      expect(controls()).toEqual({ check: null, put: null });
    },
  );

  // protects=the column offers Check on a reply exactly where the core takes its Check: landed, or failed with its background work stopped, with words; never on a stopped reply or a reply failed any other way, on the files path or cited on the old path, and Put it in the note never on a reply of only spaces (#4392); fails_when=an enabled Check is drawn whose press the core refuses, or Put it in the note stands alone on an empty reply
  test.each([
    { path: "files", extra: { filesPath: true } },
    {
      path: "old, cited",
      extra: {
        citations: [
          {
            token: "tok-fares",
            documentName: "Harbour report",
            quote: "Fares rose by eight percent.",
            citation: {
              documentId: "doc-harbour",
              documentName: "Harbour report",
              contentHash: "hash-1",
              passageId: "p-1",
              quote: "Fares rose by eight percent.",
              location: { kind: "page", from: 1, to: 1 },
              pageFrom: 1,
              pageTo: 1,
              check: "found",
              checkReason: null,
            },
          },
        ] as NoteTurn["citations"],
      },
    },
  ] as const)("offers Check only where the core takes it, on the $path path", async ({ extra }) => {
    const reply = "Fares rose by eight percent. [cite:tok-fares] The ramp opens in 2029.";
    const offered = async (overrides: Partial<NoteTurn>) => {
      await renderTurns([
        makeTurn(`turn-${JSON.stringify(overrides)}`, { reply, ...extra, ...overrides }),
      ]);
      return container.querySelector('[data-testid="reply-check"]') !== null;
    };
    expect(await offered({ outcome: "landed" })).toBe(true);
    expect(await offered({ outcome: "failed", problem: "background-stopped" })).toBe(true);
    expect(await offered({ outcome: "stopped" })).toBe(false);
    for (const problem of [
      "plan-limit",
      "kept-yours",
      "newer-version",
      "app-closed",
      null,
    ] as const) {
      expect(await offered({ outcome: "failed", problem }), String(problem)).toBe(false);
    }

    await renderTurns([makeTurn("turn-blank", { outcome: "landed", reply: "  \n ", ...extra })]);
    expect(container.querySelector('[data-testid="note-column-put-in-note"]')).toBeNull();
  });

  // protects=Check and Put it in the note stay visible on a cited reply when its Note card has zero landed and zero waiting count (restored draft or migration-177 name-and-Open card), and hide only when a card changed or left changes waiting in a Note; fails_when=canCheckReply hides Check and Put it in the note whenever any Note card is shown
  test("keeps Check and Put it in the note on a cited reply with a zero-change or migration-177 card", async () => {
    const cited: NoteTurn["citations"] = [
      {
        token: "tok-fares",
        documentName: "Harbour report",
        quote: "Fares rose by eight percent.",
        citation: {
          documentId: "doc-harbour",
          documentName: "Harbour report",
          contentHash: "hash-1",
          passageId: "p-1",
          quote: "Fares rose by eight percent.",
          location: { kind: "page", from: 1, to: 1 },
          pageFrom: 1,
          pageTo: 1,
          check: "found",
          checkReason: null,
        },
      },
    ];

    // 1. Restored draft (zero net change, zero waiting) with a cited reply: Check and Put it in the note stay visible.
    const restoredCited = makeTurn("turn-restored-cited", {
      outcome: "landed",
      reply: "Fares rose by eight percent. [cite:tok-fares]",
      citations: cited,
      changedCount: 0,
      noteChanges: [
        {
          mindId: MIND_ID,
          title: "Harbour notes",
          changed: 0,
          added: 0,
          removed: 0,
          tablesAdded: 0,
          tablesRemoved: 0,
          waiting: 0,
          requests: ["req-1", "req-2"],
          waitingRequests: [],
          blockIds: ["b-1"],
        },
      ],
    });
    await renderTurns([restoredCited]);
    expect(container.querySelector('[data-testid="note-column-made"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="note-column-made"] .note-column-made-kind'),
    ).toBeNull();
    expect(container.querySelector('[data-testid="reply-check"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="note-column-put-in-note"]')).not.toBeNull();

    // 2. Migration-177 name-and-Open card (no count, no requests) with a cited reply: Check and Put it in the note stay visible.
    const legacyCited = makeTurn("turn-legacy-cited", {
      outcome: "landed",
      reply: "Fares rose by eight percent. [cite:tok-fares]",
      citations: cited,
      changedCount: 0,
      noteChanges: [
        {
          mindId: "mind-other",
          title: "Ferry timetable",
          changed: 0,
          added: 0,
          removed: 0,
          tablesAdded: 0,
          tablesRemoved: 0,
          waiting: 0,
          requests: [],
          blockIds: [],
        },
      ],
    });
    await renderTurns([legacyCited]);
    expect(container.querySelector('[data-testid="note-column-made"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="reply-check"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="note-column-put-in-note"]')).not.toBeNull();

    // 3. A card that changed a Note (landed or waiting > 0) still hides Check and Put it in the note.
    const waitingCited = makeTurn("turn-waiting-cited", {
      outcome: "landed",
      reply: "Fares rose by eight percent. [cite:tok-fares]",
      citations: cited,
      changedCount: 0,
      noteChanges: [
        {
          mindId: "mind-other",
          title: "Ferry timetable",
          changed: 0,
          added: 0,
          removed: 0,
          tablesAdded: 0,
          tablesRemoved: 0,
          waiting: 1,
          requests: ["req-w"],
          waitingRequests: ["req-w"],
          blockIds: ["b-w"],
        },
      ],
    });
    await renderTurns([waitingCited]);
    expect(container.querySelector('[data-testid="note-column-made"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="reply-check"]')).toBeNull();
    expect(container.querySelector('[data-testid="note-column-put-in-note"]')).toBeNull();
  });

  // protects=in-library listing, file search (general, single-file with word, single-file without word), and Document read render plain Library wording with distinct icons in EN and zh-CN, reveal the raw command/path when opened, and leave outside/switch-off wording unchanged (#4392); fails_when=library/ paths leak onto closed rows, icons stay open-book, or opened steps hide the raw command/path
  test("words in-library listing, search, and read steps with Library wording and distinct icons in EN and zh-CN (#4392)", async () => {
    const turn = makeTurn("turn-search-list-read", {
      outcome: "landed",
      reply: "Alpha berth depth is 11.4 metres.",
      steps: [
        {
          kind: "own",
          action: {
            kind: "list",
            value: "library/Harbour",
            inFolder: true,
            command: "ls library/Harbour",
            library: { kind: "folder", name: "Harbour" },
          },
          output: "Alpha.txt\nBeta.txt",
        },
        {
          kind: "own",
          action: {
            kind: "list",
            value: "library",
            inFolder: true,
            library: { kind: "library" },
          },
        },
        {
          kind: "own",
          action: {
            kind: "find",
            value: "library/Harbour berth",
            inFolder: true,
            command: "rg berth library/Harbour",
            library: { kind: "documents", query: "berth" },
          },
          output: "Alpha.txt:1:Alpha berth depth is 11.4 metres.",
        },
        {
          kind: "own",
          action: {
            kind: "find",
            value: "library/Harbour/Alpha.txt 11.4",
            inFolder: true,
            library: { kind: "document", name: "Alpha", query: "11.4" },
          },
        },
        {
          kind: "own",
          action: {
            kind: "find",
            value: "library/Harbour/Alpha.txt",
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          },
        },
        readStep("doc-alpha", "Alpha"),
        {
          kind: "own",
          action: { kind: "list", value: "/outside/notes", inFolder: false },
        },
        {
          kind: "own",
          action: { kind: "find", value: "/outside/notes berth", inFolder: false },
        },
        { kind: "call", tool: "list_sorting", summary: "", done: true },
        { kind: "call", tool: "search", summary: "berth", done: true },
      ],
      workedMs: 3000,
    });
    await renderTurns([turn]);

    const toggle = container.querySelector('[data-testid="note-column-steps-toggle"]');
    expect(toggle).not.toBeNull();
    await act(async () => {
      (toggle as HTMLElement).click();
    });

    const stepRows = () =>
      Array.from(
        container.querySelectorAll('[data-testid="note-column-steps-list"] .note-column-step-row'),
      ).map((row) => ({
        icon: row.querySelector("[data-step-icon]")?.getAttribute("data-step-icon"),
        text: (row.querySelector(":scope > .note-column-step-label")?.textContent ?? "")
          .replace(/\s+/g, " ")
          .trim(),
      }));

    expect(stepRows()).toEqual([
      { icon: "list", text: "Looked through “Harbour”" },
      { icon: "list", text: "Looked through your Library" },
      { icon: "search", text: "Searched your Documents for “berth”" },
      { icon: "search", text: "Searched “Alpha” for “11.4”" },
      { icon: "search", text: "Searched “Alpha”" },
      { icon: "read", text: "Read “Alpha”" },
      { icon: "list", text: "Listed /outside/notes" },
      { icon: "search", text: "Searched /outside/notes berth" },
      { icon: "list", text: "Looked through your Library" },
      { icon: "search", text: "Searched your Documents for “berth”" },
    ]);
    expect(
      container.querySelector('[data-testid="note-column-steps-list"]')?.textContent,
    ).not.toContain("library/");

    // Opening an in-library step reveals its raw command/path and output.
    const firstToggle = container.querySelector(
      '[data-testid="note-column-steps-list"] button.note-column-step-toggle',
    ) as HTMLButtonElement | null;
    expect(firstToggle).not.toBeNull();
    await act(async () => {
      firstToggle?.click();
    });
    expect(container.querySelector('[data-testid="note-column-command-code"]')?.textContent).toBe(
      "ls library/Harbour",
    );
    expect(container.querySelector(".note-column-step-output")?.textContent).toContain("Alpha.txt");

    await act(async () => {
      setLanguage("zh-CN");
    });
    expect(stepRows()).toEqual([
      { icon: "list", text: "查看了“Harbour”" },
      { icon: "list", text: "查看了你的资料库" },
      { icon: "search", text: "在你的文档中搜索了“berth”" },
      { icon: "search", text: "在“Alpha”中搜索了“11.4”" },
      { icon: "search", text: "搜索了“Alpha”" },
      { icon: "read", text: "读了“Alpha”" },
      { icon: "list", text: "查看了目录 /outside/notes" },
      { icon: "search", text: "搜索了 /outside/notes berth" },
      { icon: "list", text: "查看了你的资料库" },
      { icon: "search", text: "在你的文档中搜索了“berth”" },
    ]);
  });
});

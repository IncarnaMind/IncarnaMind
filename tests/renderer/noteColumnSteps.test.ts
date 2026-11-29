/**
 * Note conversation working line and grouped steps (#3940): while working, one non-wrapping line
 * that opens and closes grouped steps on press, closed at the start of every request; after the
 * reply, "Worked for Ns" opening to the same grouped steps; failed steps and unreadable Documents
 * visible without opening anything; and question cards kept standalone with the waiting line.
 */
import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteQuestion, NoteStep, NoteTurn } from "../../src/core/api";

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

  // protects=while working, ten Documents including a multi-part long Document show as one line ("Reading 10 Documents"), closed by default, opening on press to one grouped "Read 10 Documents" row that expands to ten distinct names with no percentages, and closing on second press; fails_when=steps render open while working, duplicate a long Document, or show percentages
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
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-testid="note-column-steps-list"]')).toBeNull();
    expect(container.textContent).not.toContain("%");
    expect(container.textContent).not.toContain("it is long");

    // Press opens the steps so far: one "Read 10 Documents" row.
    await act(async () => {
      (toggle as HTMLButtonElement | null)?.click();
    });
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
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

    // Second press on the live line closes the steps.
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

  // protects=every new request starts with its steps closed even when the previous turn was opened, and after a reply lands it shows "Worked for Ns" opening to the same grouped steps; fails_when=a new turn inherits open state or a landed turn shows "only in part"
  test("starts every new request closed and collapses landed turns to Worked for Ns", async () => {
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

    // Open turn 1's landed steps; turn 2 stays closed.
    await act(async () => {
      (landedToggle as HTMLButtonElement | null)?.click();
    });
    expect(
      container.querySelector('[data-testid="note-column-reads-toggle"]')?.textContent,
    ).toContain("Read 10 Documents");
    const liveToggle = container.querySelector('[data-testid="note-column-live-toggle"]');
    expect(liveToggle?.getAttribute("aria-expanded")).toBe("false");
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
    expect(visibleFailures?.textContent).toContain("python3 totals.py");
    expect(visibleFailures?.textContent).toContain("couldn’t finish");

    // In Chinese, natural failure phrasing with no bare 失败.
    await act(async () => {
      setLanguage("zh-CN");
    });
    const zhFailures = container.querySelector('[data-testid="note-column-failed-steps"]');
    expect(zhFailures?.textContent).toContain("无法读取“Corrupt scan.pdf”");
    expect(zhFailures?.textContent).toContain("未能完成");
    expect(zhFailures?.textContent).not.toContain("失败");

    // Opening the steps moves the failures into chronological order without duplicating them.
    await act(async () => {
      (toggle as HTMLButtonElement | null)?.click();
    });
    expect(container.querySelector('[data-testid="note-column-failed-steps"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="note-column-steps-list"]')?.textContent,
    ).toContain("无法读取“Corrupt scan.pdf”");
  });

  // protects=a question the AI asks still shows its card by itself alongside the waiting line, and pressing the waiting line opens prior steps; fails_when=the question card disappears or prior steps cannot be opened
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
    expect(waiting?.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      (waiting as HTMLButtonElement | null)?.click();
    });
    expect(waiting?.getAttribute("aria-expanded")).toBe("true");
    expect(
      container.querySelector('[data-testid="note-column-reads-toggle"]')?.textContent,
    ).toContain("Read 2 Documents");
  });
});

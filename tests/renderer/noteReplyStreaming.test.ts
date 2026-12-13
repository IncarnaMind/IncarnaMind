/**
 * NoteConversationBody renders streamed chat replies in place while `state === "working"`,
 * shows verified Citation chips as they arrive, and preserves the exact same `note-column-reply`
 * DOM element and TipTap editor without remounting or jumping when the turn lands.
 */
import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteCitation, NoteTurn } from "../../src/core/api";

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
  }) => ReactNode;
} = await import(noteColumnPath);

const setLanguage = (language: "en" | "zh-CN") => {
  useAppStore.setState({
    status: { kind: "ready", workspaceId: "ws-1" },
    documents: [],
    minds: [
      {
        id: MIND_ID,
        title: "Field Study",
        autoTitle: "",
        kind: "mind",
        createdAt: "2026-12-05T00:00:00.000Z",
        updatedAt: "2026-12-05T00:00:00.000Z",
        folderId: null,
      },
    ],
    settings: { language, user: {}, device: { gettingStarted: {} }, meetingAudio: "mic" },
  } as never);
};

const CONV_ID = "conv-stream-1";
const MIND_ID = "mind-stream-1";
const PAIRING_ID = "pair-stream-1";

function makeCitation(token: string, documentName: string, quote: string): NoteCitation {
  return {
    token,
    documentName,
    quote,
    citation: {
      passageId: "p-1",
      documentId: "d-1",
      documentName,
      contentHash: "hash-1",
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page", from: 1, to: 1 },
      quote,
      check: "found",
      checkReason: null,
    },
  };
}

function makeTurn(id: string, overrides: Partial<NoteTurn> = {}): NoteTurn {
  return {
    id,
    mindId: MIND_ID,
    mindTitle: "Field Study",
    mindDeleted: false,
    request: "Compare Harborview and Qingwan",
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
    at: "2026-12-05T00:00:00.000Z",
    ...overrides,
  };
}

describe("NoteConversationBody chat reply streaming", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let editor: Editor;

  beforeEach(() => {
    container = page.createElement("div", undefined) as unknown as HTMLDivElement;
    page.body.appendChild(container as unknown as Node);
    root = createRoot(container);
    editor = new Editor({
      extensions: noteExtensions(),
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    setLanguage("en");
    useNoteColumns.setState({ at: null });
    useNoteAsks.setState({ byConversation: {}, pendingByPairing: {} });
    useNoteTrails.setState({ byTurn: {} });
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
        createElement(NoteConversationBody, {
          mindId: MIND_ID,
          pairingId: PAIRING_ID,
          conversationId: CONV_ID,
          editor,
          agent: "Claude Code",
          turns,
          className: "note-column-body",
        }),
      );
    });
  };

  test("preserves the same reply DOM node across working -> landed and switches EN/ZH cleanly", async () => {
    const turnId = "turn-stream-1";
    const startedAt = "2026-12-05T00:00:00.000Z";
    const workingTurn = makeTurn(turnId, { outcome: "working", reply: "" });

    // 1. Initial streamed text before Citation arrives
    useNoteTrails.setState({
      byTurn: {
        [turnId]: {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "working",
          doing: { kind: "said", text: "" },
          steps: [{ kind: "call", tool: "read_passages", summary: "Harborview.md", done: true }],
          reply: "Harborview recorded 19 excursions",
          citations: [],
          model: "claude-haiku-5-5",
          startedAt,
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
    await renderTurns([workingTurn]);

    const replyBox = container.querySelector('[data-testid="note-column-reply"]');
    expect(replyBox).not.toBeNull();
    expect(replyBox?.hasAttribute("data-streaming")).toBe(true);
    expect(replyBox?.textContent).toContain("Harborview recorded 19 excursions");
    expect(container.querySelector('[data-testid="note-column-live"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="note-column-copy"]')).toBeNull();

    // 2. Verified Citation chip arrives while still streaming
    const streamedCite = makeCitation("s1", "Harborview.md", "19 cold-room excursions");
    const firstTrail = useNoteTrails.getState().byTurn[turnId];
    if (!firstTrail) throw new Error("Expected initial trail");
    await act(async () => {
      useNoteTrails.setState({
        byTurn: {
          [turnId]: {
            ...firstTrail,
            reply: "Harborview recorded 19 excursions [cite:s1].",
            citations: [streamedCite],
          },
        },
      });
    });
    expect(container.querySelector('[data-testid="note-column-reply"]')).toBe(replyBox);
    expect(replyBox?.textContent).not.toContain("[cite:");

    // 3. Frame 0 of landing: trail flips to landed BEFORE turns reloads from SQLite — still no vanish!
    const persistedCite = makeCitation("a1b2c3d4", "Harborview.md", "19 cold-room excursions");
    const secondTrail = useNoteTrails.getState().byTurn[turnId];
    if (!secondTrail) throw new Error("Expected streaming trail");
    await act(async () => {
      useNoteTrails.setState({
        byTurn: {
          [turnId]: {
            ...secondTrail,
            state: "landed",
            doing: null,
            endedAt: "2026-12-05T00:00:05.000Z",
            reply: "Harborview recorded 19 excursions [cite:a1b2c3d4].",
            citations: [persistedCite],
          },
        },
      });
    });
    expect(container.querySelector('[data-testid="note-column-reply"]')).toBe(replyBox);
    expect(replyBox?.hasAttribute("data-streaming")).toBe(false);
    expect(replyBox?.textContent).toContain("Harborview recorded 19 excursions");
    expect(container.querySelector('[data-testid="note-column-copy"]')).not.toBeNull();

    // 4. Frame 1 of landing: SQLite turn arrives — still the exact same DOM node!
    await renderTurns([
      makeTurn(turnId, {
        outcome: "landed",
        reply: "Harborview recorded 19 excursions [cite:a1b2c3d4].",
        citations: [persistedCite],
      }),
    ]);
    expect(container.querySelector('[data-testid="note-column-reply"]')).toBe(replyBox);
  });

  test("streams Simplified Chinese reply cleanly while working", async () => {
    setLanguage("zh-CN");
    const turnId = "turn-stream-zh";
    const zhCite = makeCitation("s1", "青湾冷库.md", "青湾保税冷库累计发生27次温控偏差");
    useNoteTrails.setState({
      byTurn: {
        [turnId]: {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "working",
          doing: { kind: "said", text: "" },
          steps: [],
          reply: "青湾保税冷库累计发生27次温控偏差[cite:s1]。",
          citations: [zhCite],
          model: null,
          startedAt: "2026-12-05T00:00:00.000Z",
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
    await renderTurns([makeTurn(turnId, { request: "总结青湾冷库情况", outcome: "working" })]);

    const replyBox = container.querySelector('[data-testid="note-column-reply"]');
    expect(replyBox).not.toBeNull();
    expect(replyBox?.hasAttribute("data-streaming")).toBe(true);
    expect(replyBox?.textContent).toContain("青湾保税冷库累计发生27次温控偏差");
    expect(replyBox?.textContent).not.toContain("[cite:");
    expect(container.querySelector(".note-column-live-text")?.textContent).toBe("正在回复");
  });

  test("keeps partial reply above the stopped line when interrupted mid-stream", async () => {
    const turnId = "turn-stopped-partial";
    useNoteTrails.setState({
      byTurn: {
        [turnId]: {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "stopped",
          doing: null,
          steps: [],
          reply: "Visible partial answer before stopping.",
          citations: [],
          model: null,
          startedAt: "2026-12-05T00:00:00.000Z",
          endedAt: "2026-12-05T00:00:02.000Z",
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
    await renderTurns([
      makeTurn(turnId, {
        outcome: "stopped",
        reply: "Visible partial answer before stopping.",
      }),
    ]);

    const replyBox = container.querySelector('[data-testid="note-column-reply"]');
    const endLine = container.querySelector('[data-testid="note-column-interrupted"]');
    expect(replyBox?.textContent).toContain("Visible partial answer before stopping.");
    expect(endLine?.textContent).toContain("Stopped");
    expect(Boolean(replyBox && endLine && replyBox.compareDocumentPosition(endLine) & 4)).toBe(
      true,
    );
  });

  test("shows kept partial reply with program-specific usage-limit line for Codex and OpenCode in EN and ZH", async () => {
    for (const language of ["en", "zh-CN"] as const) {
      setLanguage(language);
      for (const agent of ["Codex", "OpenCode"] as const) {
        const turnId = `turn-limit-${language}-${agent}`;
        const partial =
          language === "en"
            ? "Harborview recorded 19 excursions."
            : "青湾冷库累计发生27次温控偏差。";
        await act(async () => {
          root.render(
            createElement(NoteConversationBody, {
              mindId: MIND_ID,
              pairingId: PAIRING_ID,
              conversationId: CONV_ID,
              editor,
              agent,
              turns: [
                makeTurn(turnId, {
                  outcome: "failed",
                  problem: "plan-limit",
                  reply: partial,
                }),
              ],
              className: "note-column-body",
            }),
          );
        });

        const replyBox = container.querySelector('[data-testid="note-column-reply"]');
        const problemLine = container.querySelector(".note-column-interrupted");
        expect(replyBox?.textContent).toContain(partial);
        expect(problemLine?.textContent).toContain(agent);
        expect(problemLine?.textContent).not.toContain("Claude");
        expect(
          Boolean(replyBox && problemLine && replyBox.compareDocumentPosition(problemLine) & 4),
        ).toBe(true);
      }
    }
  });

  test("never flashes a read-only failure reply before SQLite turn reload arrives", async () => {
    const turnId = "turn-read-only-frame0";
    const workingTurn = makeTurn(turnId, { outcome: "working", problem: null, reply: "" });

    useNoteTrails.setState({
      byTurn: {
        [turnId]: {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "failed",
          problem: "read-only",
          doing: null,
          steps: [],
          reply: "Words that must stay hidden on read-only failure.",
          citations: [],
          model: null,
          startedAt: "2026-12-05T00:00:00.000Z",
          endedAt: "2026-12-05T00:00:02.000Z",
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
    await renderTurns([workingTurn]);

    expect(container.querySelector('[data-testid="note-column-reply"]')).toBeNull();
    expect(container.querySelector(".note-column-interrupted")).not.toBeNull();
  });

  test("incrementally patches a 500-row streaming table without rebuilding existing rows or jumping on landing", async () => {
    const turnId = "turn-large-table";
    const startedAt = "2026-12-05T00:00:00.000Z";
    const workingTurn = makeTurn(turnId, { outcome: "working", reply: "" });
    const citePreview = makeCitation("s1", "Harborview.md", "19 cold-room excursions");
    const citeLanded = makeCitation("a1b2c3d4", "Harborview.md", "19 cold-room excursions");

    const header =
      "# Large Report\n\nIntro with [cite:s1].\n\n| # | Depot | Region | Detail |\n| --- | --- | --- | --- |\n";
    const makeRow = (n: number) =>
      `| ${n} | Harborview ${n} | North Bay ${n} | Temperature log entry number ${n} recorded |\n`;

    let text = header;
    for (let i = 1; i <= 490; i++) text += makeRow(i);

    useNoteTrails.setState({
      byTurn: {
        [turnId]: {
          conversationId: CONV_ID,
          mindId: MIND_ID,
          state: "working",
          doing: { kind: "said", text: "" },
          steps: [],
          reply: text,
          citations: [citePreview],
          model: null,
          startedAt,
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
    await renderTurns([workingTurn]);

    const firstRowBefore = container.querySelector("tbody tr");
    const hundredthRowBefore = container.querySelectorAll("tbody tr")[100];
    expect(firstRowBefore).not.toBeNull();
    expect(hundredthRowBefore).not.toBeNull();

    // Stream 10 more rows to reach 500 rows (> 30,000 chars) without rebuilding existing rows.
    for (let i = 491; i <= 500; i++) {
      text += makeRow(i);
      await act(async () => {
        const prev = useNoteTrails.getState().byTurn[turnId];
        if (!prev) throw new Error("Expected trail");
        useNoteTrails.setState({
          byTurn: { [turnId]: { ...prev, reply: text } },
        });
      });
    }

    expect(text.length).toBeGreaterThan(30_000);
    expect(container.querySelectorAll("tbody tr").length).toBe(501);
    expect(container.querySelector("tbody tr")).toBe(firstRowBefore);
    expect(container.querySelectorAll("tbody tr")[100]).toBe(hundredthRowBefore);

    // Land with persisted Citation token: existing DOM rows stay untouched (zero jump).
    const landedText = text.replace("[cite:s1]", "[cite:a1b2c3d4]");
    await renderTurns([
      makeTurn(turnId, {
        outcome: "landed",
        reply: landedText,
        citations: [citeLanded],
      }),
    ]);
    expect(container.querySelector("tbody tr")).toBe(firstRowBefore);
    expect(container.querySelectorAll("tbody tr")[100]).toBe(hundredthRowBefore);
  });
});

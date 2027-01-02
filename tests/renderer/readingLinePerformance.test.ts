/**
 * Measures NoteConversationBody + ReadingLine re-render cost with a 228-Document reading list
 * closed vs open across 28 turns and 600 Library Documents (Seed 179).
 */
import { Editor } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { Document, NoteReadDocument, NoteTurn, NoteTurnReading } from "../../src/core/api";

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
  language: "en-US",
  languages: ["en-US"],
  clipboard: { writeText: async () => undefined },
});

const { act, createElement, Profiler } = await import("react");
const { createRoot } = await import("react-dom/client");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { useNoteAsks, useNoteTrails } = await import("../../src/renderer/src/ownAiInNote");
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

const MIND_ID = "mind-perf";
const PAIRING_ID = "pairing-perf";
const CONV_ID = "conv-perf";

const makeDocs = (count: number): Document[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `doc-${i}`,
    name: `Harbour report ${i + 1}.pdf`,
    kind: "pdf",
    sourcePath: `/tmp/doc-${i}.pdf`,
    fileStatus: "available",
    status: "ready",
    folderId: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    tags: [],
    linkedFolderId: null,
    pageCount: 4,
    error: null,
    textLength: 1000,
    keepInside: false,
  })) as unknown as Document[];

const makeReading = (count: number): NoteTurnReading => {
  const documents: NoteReadDocument[] = Array.from({ length: count }, (_, i) => ({
    documentId: `doc-${i}`,
    name: `Harbour report ${i + 1}.pdf`,
    state: "untouched",
  }));
  return {
    kind: "scope",
    total: count,
    read: 0,
    readThisTurn: 0,
    readEarlier: 0,
    partial: 0,
    searched: 0,
    searchedSet: false,
    untouched: count,
    documents,
  };
};

const makeTurn = (i: number, reading?: NoteTurnReading): NoteTurn => ({
  id: `turn-${i}`,
  mindId: MIND_ID,
  mindTitle: "Harbour notes",
  mindDeleted: false,
  request: `Question ${i + 1}`,
  quote: "",
  reply: `Reply ${i + 1}: berth utilization reviewed.`,
  citations: [],
  checkDoc: null,
  outcome: "landed",
  problem: null,
  mode: null,
  workedMs: 1200,
  steps: [],
  reading: reading ?? null,
  questions: [],
  changedCount: 0,
  closed: [],
  at: "2027-01-01T00:00:00.000Z",
});

afterEach(() => {
  useAppStore.setState({ documents: [], minds: [] });
  useNoteTrails.setState({ byTurn: {} });
  useNoteAsks.setState({ byConversation: {}, pendingByPairing: {} });
});

describe("ReadingLine 228-Document re-render cost (Seed 179)", () => {
  test("measures closed vs open 228-Document reading list across unrelated updates", async () => {
    const docs = makeDocs(600);
    useAppStore.setState({ documents: docs });
    const turns = Array.from({ length: 28 }, (_, i) =>
      makeTurn(i, i === 27 ? makeReading(228) : undefined),
    );
    const editor = new Editor({
      extensions: noteExtensions(),
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
      },
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    let commitMs = 0;
    let commits = 0;
    const renderBody = (currentTurns: readonly NoteTurn[], mindId = MIND_ID) =>
      createElement(
        Profiler,
        {
          id: "note-column-body",
          onRender: (_id, _phase, actualDuration) => {
            commitMs += actualDuration;
            commits += 1;
          },
        },
        createElement(NoteConversationBody as never, {
          mindId,
          pairingId: PAIRING_ID,
          conversationId: CONV_ID,
          editor,
          agent: "Claude Code",
          turns: currentTurns,
          className: "note-column-body",
        }),
      );

    await act(async () => {
      root.render(renderBody(turns));
    });

    // Warm up JIT and initial effects before timing.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        useNoteAsks.setState({
          byConversation: {
            [CONV_ID]: {
              conversationId: CONV_ID,
              mindId: MIND_ID,
              pairingId: PAIRING_ID,
              agent: "Claude Code",
              turnId: "turn-27",
              state: "working",
              changed: i,
              questions: [],
              startedAt: 0,
            } as never,
          },
        });
      });
    }

    const measureUpdates = async () => {
      commitMs = 0;
      commits = 0;
      const start = performance.now();
      for (let i = 10; i < 40; i += 1) {
        await act(async () => {
          // Simulate unrelated editor/proposal/ask update (e.g. Reject, ask tick, Control+Tab)
          // and a Library documents list refresh while the 228-Doc reading list is mounted.
          useNoteAsks.setState({
            byConversation: {
              [CONV_ID]: {
                conversationId: CONV_ID,
                mindId: MIND_ID,
                pairingId: PAIRING_ID,
                agent: "Claude Code",
                turnId: "turn-27",
                state: "working",
                changed: i,
                questions: [],
                startedAt: 0,
              } as never,
            },
          });
          useAppStore.setState({ documents: [...docs] });
        });
      }
      const wallMs = performance.now() - start;
      const buttons = host.querySelectorAll('[data-testid="note-column-reading-doc"]').length;
      return { wallMs, commitMs, commits, buttons };
    };

    await measureUpdates();

    // Open the 228-Document reading list.
    const toggle = host.querySelector(
      '[data-testid="note-column-reading-toggle"]',
    ) as HTMLButtonElement | null;
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
    });
    expect(host.querySelector('[data-testid="note-column-reading-list"]')).not.toBeNull();

    const open = await measureUpdates();
    // Only the rows in sight are in the DOM when the 228-Document list is open (228 on main).
    expect(open.buttons).toBeGreaterThan(0);
    expect(open.buttons).toBeLessThan(40);
    expect(
      host.querySelector('[data-testid="note-column-reading-doc"][data-document-id="doc-0"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-testid="note-column-reading-doc"][data-document-id="doc-200"]'),
    ).toBeNull();

    // Scrolling the virtualized list brings later Documents into sight and drops earlier ones.
    const list = host.querySelector(
      '[data-testid="note-column-reading-list"]',
    ) as HTMLDivElement | null;
    expect(list?.hasAttribute("data-virtual")).toBe(true);
    await act(async () => {
      if (list) {
        list.scrollTop = 200 * 22;
        list.dispatchEvent(new Event("scroll"));
      }
    });
    expect(
      host.querySelector('[data-testid="note-column-reading-doc"][data-document-id="doc-200"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-testid="note-column-reading-doc"][data-document-id="doc-0"]'),
    ).toBeNull();

    // Unrelated updates to documents do not re-render closed ReadingLine components (count via Profiler).
    const probeHost = document.createElement("div");
    document.body.appendChild(probeHost);
    const probeRoot = createRoot(probeHost);
    const { ReadingLine } = await import("../../src/renderer/src/components/noteAsk/ReadingLine");
    const stableReading = makeReading(228);
    let closedRenders = 0;
    await act(async () => {
      probeRoot.render(
        createElement(
          Profiler,
          {
            id: "closed-reading-line",
            onRender: () => {
              closedRenders += 1;
            },
          },
          createElement(ReadingLine, { reading: stableReading }),
        ),
      );
    });
    expect(closedRenders).toBe(1);
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        useAppStore.setState({ documents: makeDocs(600) });
      });
    }
    expect(closedRenders).toBe(1);
    await act(async () => {
      probeRoot.unmount();
    });
    probeHost.remove();

    await act(async () => {
      root.unmount();
    });
    editor.destroy();
    host.remove();
  });
});

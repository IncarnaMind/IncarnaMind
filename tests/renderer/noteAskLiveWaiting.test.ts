/**
 * The line above the Ask box (`NoteAskPill` / `resolveNoteAskLine`) tracks what waiting changes
 * are really open: after each Accept or Reject, after Undo brings a waiting change back, after
 * another window decides a waiting change in Yjs, and after a restart.
 */
import type { Editor } from "@tiptap/react";
import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  MIND_CONTENT_FIELD,
  type Mind,
  type NoteTurn,
  type NoteTurnChange,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { decideProposals, targetHash } from "../../src/shared/proposals";

const page = new DOMParser().parseFromString(
  "<html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;
Object.assign(view.HTMLElement.prototype, {
  getClientRects: () => [{ width: 100, height: 20 }],
  setSelectionRange: () => undefined,
  scrollIntoView: () => undefined,
});
Object.assign(globalThis, {
  window: view,
  document: page,
  Node: view.Node,
  Element: view.Element,
  HTMLElement: view.HTMLElement,
  HTMLButtonElement: view.HTMLButtonElement,
  DocumentFragment: view.DocumentFragment,
  Event: view.Event,
  MouseEvent: view.MouseEvent,
  KeyboardEvent: view.KeyboardEvent,
});

const MIND_A: Mind = {
  id: "mind-a",
  title: "Pier Report",
  autoTitle: "",
  folderId: null,
  createdAt: "2026-12-27T00:00:00.000Z",
  updatedAt: "2026-12-27T00:00:00.000Z",
  kind: "note",
};

const MIND_B: Mind = {
  id: "mind-b",
  title: "Timetable",
  autoTitle: "",
  folderId: null,
  createdAt: "2026-12-27T00:00:00.000Z",
  updatedAt: "2026-12-27T00:00:00.000Z",
  kind: "note",
};

const copies = vi.hoisted(() => {
  const docs = new Map<string, Y.Doc>();
  return {
    set(id: string, doc: Y.Doc) {
      docs.set(id, doc);
    },
    get(id: string) {
      return docs.get(id) ?? null;
    },
    clear() {
      docs.clear();
    },
  };
});

const pendingState = vi.hoisted(() => {
  let items: { id: string; request: string; theirs?: boolean }[] = [];
  const listeners = new Set<() => void>();
  return {
    set(next: { id: string; request: string; theirs?: boolean }[]) {
      items = next;
      for (const listener of listeners) listener();
    },
    get: () => items,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock("@tiptap/react", async (original) => {
  const { useSyncExternalStore } = await import("react");
  const mod = await original<typeof import("@tiptap/react")>();
  return {
    ...mod,
    useEditorState: ({
      editor,
      selector,
    }: {
      editor: Editor;
      selector: (arg: { editor: Editor }) => unknown;
    }) => {
      useSyncExternalStore(pendingState.subscribe, pendingState.get);
      return selector({ editor });
    },
  };
});

vi.mock("../../src/renderer/src/editor/proposalReview", async (original) => ({
  ...(await original<typeof import("../../src/renderer/src/editor/proposalReview")>()),
  pendingIn: () => pendingState.get(),
}));

vi.mock("../../src/renderer/src/mindCopies", () => ({
  openMindCopy: (mindId: string, onReady: (arg: { doc: Y.Doc | null }) => void) => {
    onReady({ doc: copies.get(mindId) });
    return () => undefined;
  },
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: () => () => undefined,
    listNoteTurns: async () => [],
    markNoteTurnsSeen: async () => undefined,
  },
  files: {},
}));

import { NoteAskPill } from "../../src/renderer/src/components/noteAsk/NoteAskPill";
import { resolveNoteAskLine } from "../../src/renderer/src/components/noteAsk/noteAskStop";
import type { NoteAsk } from "../../src/renderer/src/ownAiInNote";
import { useAppStore } from "../../src/renderer/src/store";

function addWaitingProposal(doc: Y.Doc, id: string, request: string, words: string) {
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => {
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, words, {
      [PROPOSAL_INSERT_MARK]: { id, request, target: targetHash("") },
    });
    p.insert(0, [t]);
    blocks.insert(blocks.length, [p]);
  });
}

function makeAsk(overrides: Partial<NoteAsk> = {}): NoteAsk {
  return {
    conversationId: "conv-1",
    mindId: MIND_A.id,
    turnId: "turn-1",
    pairingId: "pairing-1",
    agent: "Claude Code",
    state: "landed",
    doing: null,
    startedAt: "2026-12-27T00:00:00.000Z",
    problem: null,
    versions: null,
    reply: "",
    citations: [],
    checkDoc: null,
    changed: 0,
    waiting: [],
    made: [],
    quiet: false,
    documentsFound: 0,
    questions: [],
    mode: null,
    queued: [],
    held: [],
    asked: { words: "Draft Section 2", quote: "", selection: null },
    ...overrides,
  };
}

function makeNoteChange(overrides: Partial<NoteTurnChange> = {}): NoteTurnChange {
  return {
    mindId: MIND_A.id,
    title: MIND_A.title,
    changed: 0,
    added: 0,
    removed: 0,
    tablesAdded: 0,
    tablesRemoved: 0,
    waiting: 2,
    requests: ["req-1", "req-2"],
    waitingRequests: ["req-1", "req-2"],
    blockIds: [],
    ...overrides,
  };
}

function makeTurn(overrides: Partial<NoteTurn> = {}): NoteTurn {
  return {
    id: "turn-1",
    mindId: MIND_A.id,
    mindTitle: MIND_A.title,
    mindDeleted: false,
    request: "Draft Section 2",
    quote: "",
    reply: "Proposed 2 change(s) (waiting).",
    citations: [],
    checkDoc: null,
    outcome: "landed",
    problem: null,
    at: "2026-12-27T00:00:00.000Z",
    questions: [],
    closed: [],
    mode: null,
    changedCount: 0,
    steps: [],
    noteChanges: [makeNoteChange()],
    ...overrides,
  };
}

const fakeEditor = { state: {} } as unknown as Editor;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
  copies.clear();
  pendingState.set([]);
});

describe("NoteAskPill live waiting changes", () => {
  test("tracks open changes in the current Note across accept, reject, and Undo", async () => {
    useAppStore.setState({ minds: [MIND_A, MIND_B] });
    pendingState.set([
      { id: "p1", request: "req-1" },
      { id: "p2", request: "req-2" },
    ]);

    const turn = makeTurn();
    const ask = makeAsk({
      reply: "Proposed 2 change(s) (waiting).",
      waiting: [{ mindId: MIND_A.id, title: MIND_A.title, count: 2 }],
    });

    const el = page.createElement("div", undefined) as unknown as HTMLElement;
    host = el;
    page.body.appendChild(el);
    root = createRoot(el);

    await act(async () => {
      root?.render(
        createElement(NoteAskPill, {
          ask,
          mindId: MIND_A.id,
          editor: fakeEditor,
          turn,
          onOpen: () => undefined,
        }),
      );
    });

    expect(el.querySelector('[data-testid="note-ask-pill"]')?.textContent).toContain(
      "2 changes wait",
    );

    // Accept first proposal -> 1 waits.
    await act(async () => {
      pendingState.set([{ id: "p2", request: "req-2" }]);
    });
    expect(el.querySelector('[data-testid="note-ask-pill"]')?.textContent).toContain(
      "1 change waits",
    );

    // Reject second proposal -> 0 wait -> waiting pill clears!
    await act(async () => {
      pendingState.set([]);
    });
    expect(el.querySelector('[data-testid="note-ask-pill"]')).toBeNull();

    // Undo brings a waiting proposal back -> line follows it back!
    await act(async () => {
      pendingState.set([{ id: "p2", request: "req-2" }]);
    });
    expect(el.querySelector('[data-testid="note-ask-pill"]')?.textContent).toContain(
      "1 change waits",
    );
  });

  test("tracks open changes in another Note when decided in another window and undone", async () => {
    useAppStore.setState({ minds: [MIND_A, MIND_B] });
    const otherDoc = new Y.Doc();
    addWaitingProposal(otherDoc, "ob-1", "req-b1", "First proposed paragraph.");
    addWaitingProposal(otherDoc, "ob-2", "req-b2", "Second proposed paragraph.");
    copies.set(MIND_B.id, otherDoc);

    const turn = makeTurn({
      reply: "",
      noteChanges: [
        makeNoteChange({
          mindId: MIND_B.id,
          title: MIND_B.title,
          waiting: 2,
          requests: ["req-b1", "req-b2"],
          waitingRequests: ["req-b1", "req-b2"],
        }),
      ],
    });
    const ask = makeAsk({
      reply: "",
      waiting: [{ mindId: MIND_B.id, title: MIND_B.title, count: 2 }],
    });

    const el = page.createElement("div", undefined) as unknown as HTMLElement;
    host = el;
    page.body.appendChild(el);
    root = createRoot(el);

    await act(async () => {
      root?.render(
        createElement(NoteAskPill, {
          ask,
          mindId: MIND_A.id,
          editor: fakeEditor,
          turn,
          onOpen: () => undefined,
        }),
      );
    });

    expect(el.querySelector('[data-testid="note-ask-facts"]')?.textContent).toContain(
      "2 changes wait for you in “Timetable”.",
    );

    // Another window accepts the first proposal via Yjs update.
    const otherBlocks = otherDoc.getXmlFragment(MIND_CONTENT_FIELD);
    await act(async () => {
      otherDoc.transact(() => {
        decideProposals(otherBlocks, (ref) => ref.id === "ob-1", "accept");
      });
    });
    expect(el.querySelector('[data-testid="note-ask-facts"]')?.textContent).toContain(
      "1 change waits for you in “Timetable”.",
    );

    // Another window rejects the second proposal -> 0 waiting -> waiting pill clears.
    await act(async () => {
      otherDoc.transact(() => {
        decideProposals(otherBlocks, (ref) => ref.id === "ob-2", "reject");
      });
    });
    expect(el.querySelector('[data-testid="note-ask-pill"]')).toBeNull();
  });

  test("after a restart, resolveNoteAskLine restores open waiting changes and omits settled ones", () => {
    const openTurn = makeTurn({
      noteChanges: [makeNoteChange({ waiting: 1, waitingRequests: ["req-2"] })],
    });
    const openResolved = resolveNoteAskLine({
      cachedTurns: [openTurn],
      footAsk: undefined,
      going: false,
      shownOpen: false,
      mindId: MIND_A.id,
      conversationId: "conv-1",
      agent: "Claude Code",
      pairingId: "pairing-1",
    });
    expect(openResolved.lineAsk?.waiting).toEqual([
      { mindId: MIND_A.id, title: MIND_A.title, count: 1 },
    ]);

    const settledTurn = makeTurn({
      noteChanges: [
        makeNoteChange({ waiting: 0, accepted: 1, waitingRequests: ["req-1", "req-2"] }),
      ],
    });
    const settledResolved = resolveNoteAskLine({
      cachedTurns: [settledTurn],
      footAsk: undefined,
      going: false,
      shownOpen: false,
      mindId: MIND_A.id,
      conversationId: "conv-1",
      agent: "Claude Code",
      pairingId: "pairing-1",
    });
    expect(settledResolved.lineAsk).toBeUndefined();
  });
});

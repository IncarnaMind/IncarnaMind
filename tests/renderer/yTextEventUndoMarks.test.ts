import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { prosemirrorToYXmlFragment, redo as yRedo, undo as yUndo } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CITATION_NODE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  type ProposalRequest,
  WORD_RUN_MARK,
} from "../../src/core/api";
import { trackPersistedTouch } from "../../src/core/mindContentAccess";
import { agentOwnChangeRequestId } from "../../src/shared/agentOwnChanges";
import { BRIDGE_KEY, FILES_BRIDGE_KEY } from "../../src/shared/bridge";
import { recordProposalRequest } from "../../src/shared/proposals";

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "getSelection", { value: () => null });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}
const page = domDocument();

const coreListeners = new Map<string, Set<(payload: unknown) => void>>();
const emitCore = (event: string, payload: unknown) => {
  for (const listener of coreListeners.get(event) ?? []) listener(payload);
};

const claimAgentChange = vi.fn(async () => true);
let onOpenMind: (mindId: string) => Promise<{ state: Uint8Array; access: "edit" }> = async () => ({
  state: new Uint8Array([0, 0]),
  access: "edit",
});
let onApplyMindUpdate: (mindId: string, update: Uint8Array) => Promise<void> = async () =>
  undefined;

const bridge = new Proxy(
  {
    on(event: string, listener: (payload: unknown) => void) {
      const set = coreListeners.get(event) ?? new Set();
      set.add(listener);
      coreListeners.set(event, set);
      return () => set.delete(listener);
    },
    claimAgentChange,
    openMind: (mindId: string) => onOpenMind(mindId),
    closeMind: async () => undefined,
    applyMindUpdate: (mindId: string, update: Uint8Array) => onApplyMindUpdate(mindId, update),
  },
  {
    get(target, prop: string) {
      if (prop in target) return target[prop as keyof typeof target];
      return () => Promise.resolve(undefined);
    },
  },
);

class SyntheticKeyboardEvent extends Event {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  constructor(type: string, init: KeyboardEventInit = {}) {
    super(type, { bubbles: true, cancelable: true });
    this.key = init.key ?? "";
    this.ctrlKey = Boolean(init.ctrlKey);
    this.metaKey = Boolean(init.metaKey);
    this.shiftKey = Boolean(init.shiftKey);
    this.altKey = Boolean(init.altKey);
  }
}

Object.assign(page.defaultView, {
  [BRIDGE_KEY]: bridge,
  [FILES_BRIDGE_KEY]: bridge,
  KeyboardEvent: SyntheticKeyboardEvent,
});
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  KeyboardEvent: SyntheticKeyboardEvent,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

let noteExtensions: typeof import("../../src/renderer/src/editor/noteSchema").noteExtensions;
let ProposalReview: typeof import("../../src/renderer/src/editor/proposalReview").ProposalReview;
let pendingIn: typeof import("../../src/renderer/src/editor/proposalReview").pendingIn;
let resolveInEditor: typeof import("../../src/renderer/src/editor/proposalReview").resolveInEditor;
let keepOthersWords: typeof import("../../src/renderer/src/editor/othersWords").keepOthersWords;
let takeAgentOwnChanges: typeof import("../../src/renderer/src/editor/agentOwnUndo").takeAgentOwnChanges;
let bindCapturedAgentStep: typeof import("../../src/renderer/src/editor/agentOwnUndo").bindCapturedAgentStep;
let useUndo: typeof import("../../src/renderer/src/undo").useUndo;
let drawHistory: typeof import("../../src/renderer/src/editor/keptHistories").drawHistory;
let keepHistory: typeof import("../../src/renderer/src/editor/keptHistories").keepHistory;
let registerMindEditor: typeof import("../../src/renderer/src/editor/openEditors").registerMindEditor;
let undoStackOf: typeof import("../../src/renderer/src/editor/editorUndo").undoStackOf;
let FROM_CORE: typeof import("../../src/renderer/src/mindCopies").FROM_CORE;
let EDIT_FROM_CORE: typeof import("../../src/renderer/src/mindCopies").EDIT_FROM_CORE;
let openMindCopy: typeof import("../../src/renderer/src/mindCopies").openMindCopy;

beforeAll(async () => {
  const [
    schemaMod,
    reviewMod,
    othersMod,
    ownMod,
    openMod,
    undoMod,
    copiesMod,
    appUndoMod,
    keptMod,
  ] = await Promise.all([
    import("../../src/renderer/src/editor/noteSchema"),
    import("../../src/renderer/src/editor/proposalReview"),
    import("../../src/renderer/src/editor/othersWords"),
    import("../../src/renderer/src/editor/agentOwnUndo"),
    import("../../src/renderer/src/editor/openEditors"),
    import("../../src/renderer/src/editor/editorUndo"),
    import("../../src/renderer/src/mindCopies"),
    import("../../src/renderer/src/undo"),
    import("../../src/renderer/src/editor/keptHistories"),
  ]);
  ({ noteExtensions } = schemaMod);
  ({ ProposalReview, pendingIn, resolveInEditor } = reviewMod);
  ({ keepOthersWords } = othersMod);
  ({ takeAgentOwnChanges, bindCapturedAgentStep } = ownMod);
  ({ registerMindEditor } = openMod);
  ({ undoStackOf } = undoMod);
  ({ FROM_CORE, EDIT_FROM_CORE, openMindCopy } = copiesMod);
  ({ useUndo } = appUndoMod);
  ({ drawHistory, keepHistory } = keptMod);
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  claimAgentChange.mockClear();
  onOpenMind = async () => ({ state: new Uint8Array([0, 0]), access: "edit" });
  onApplyMindUpdate = async () => undefined;
});

interface SyncedWindow {
  doc: Y.Doc;
  editor: Editor;
  updatesEmitted: number;
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

/**
 * Connects one or two editor windows to an in-memory core Y.Doc over async microtask delivery
 * (matching Electron IPC so incoming core updates arrive outside the sender's Yjs transaction).
 */
function createSyncedSetup(
  mindId: string,
  initial: JSONContent[],
  options: {
    withCoreTouch?: boolean;
    windows?: number;
    requests?: Record<string, ProposalRequest>;
    attachOthersWords?: boolean;
    attachAgentOwn?: boolean;
  } = {},
) {
  const coreDoc = new Y.Doc();
  const schema = new Editor({ element: null, extensions: noteExtensions() });
  cleanups.push(() => schema.destroy());
  prosemirrorToYXmlFragment(
    schema.schema.nodeFromJSON({ type: "doc", content: initial }),
    coreDoc.getXmlFragment(MIND_CONTENT_FIELD),
  );
  for (const [request, made] of Object.entries(options.requests ?? {})) {
    recordProposalRequest(coreDoc, request, made);
  }
  if (options.withCoreTouch !== false) trackPersistedTouch(coreDoc, false);

  const windows: SyncedWindow[] = [];
  let coreUpdates = 0;

  coreDoc.on("update", (update: Uint8Array, origin: unknown) => {
    coreUpdates++;
    const sender = origin instanceof Y.Doc ? origin : null;
    queueMicrotask(() => {
      for (const win of windows) {
        if (win.doc === sender) continue;
        Y.applyUpdate(win.doc, update, FROM_CORE);
      }
    });
  });

  const count = options.windows ?? 1;
  const initialState = Y.encodeStateAsUpdate(coreDoc);
  for (let i = 0; i < count; i++) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, initialState, FROM_CORE);
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
        ProposalReview,
      ],
    });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    cleanups.push(() => editor.destroy());
    cleanups.push(registerMindEditor(mindId, editor));

    const history = undoStackOf(editor);
    if (!history) throw new Error("expected undo stack");
    if (options.attachOthersWords !== false) cleanups.push(keepOthersWords(doc, history));
    if (options.attachAgentOwn !== false) {
      cleanups.push(takeAgentOwnChanges(mindId, doc, history));
    }

    const win: SyncedWindow = { doc, editor, updatesEmitted: 0 };
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_CORE || origin === EDIT_FROM_CORE) return;
      win.updatesEmitted++;
      queueMicrotask(() => {
        Y.applyUpdate(coreDoc, update, doc);
      });
    };
    doc.on("update", onUpdate);
    cleanups.push(() => doc.off("update", onUpdate));
    windows.push(win);
  }

  return {
    coreDoc,
    windows,
    getCoreUpdates: () => coreUpdates,
    resetCounts: () => {
      coreUpdates = 0;
      for (const w of windows) w.updatesEmitted = 0;
    },
  };
}

const textNode = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks && { marks }),
});

describe("Note Undo preserves marks across all watchers and edit paths", () => {
  test.each([
    { label: "bold", marks: [{ type: "bold" }] },
    { label: "italic", marks: [{ type: "italic" }] },
    { label: "link", marks: [{ type: "link", attrs: { href: "https://example.com" } }] },
    { label: "AI-marked text", marks: [{ type: GENERATED_MARK }] },
    {
      label: "Word run format",
      marks: [{ type: "bold" }, { type: WORD_RUN_MARK, attrs: { k: "r1" } }],
    },
  ])("removing the middle by a key keeps $label whole after Undo and Redo", async ({ marks }) => {
    const setup = createSyncedSetup("m-key", [
      {
        type: "paragraph",
        content: [textNode("Alpha ", marks), textNode("middle "), textNode("Beta", marks)],
      },
    ]);
    const [win] = setup.windows;
    if (!win) throw new Error("expected window");
    const before = win.editor.getJSON();
    setup.resetCounts();

    win.editor.commands.setTextSelection({ from: 7, to: 14 });
    await flushMicrotasks();
    setup.resetCounts();
    const handled = win.editor.commands.keyboardShortcut("Backspace");
    expect(handled).toBe(true);
    await flushMicrotasks();

    expect(win.editor.getText()).toBe("Alpha Beta");
    expect(win.updatesEmitted).toBe(1);
    expect(setup.getCoreUpdates()).toBe(1);

    const afterDelete = win.editor.getJSON();
    yUndo(win.editor.state);
    await flushMicrotasks();
    expect(win.editor.getJSON()).toEqual(before);

    yRedo(win.editor.state);
    await flushMicrotasks();
    expect(win.editor.getJSON()).toEqual(afterDelete);

    yUndo(win.editor.state);
    await flushMicrotasks();
    expect(win.editor.getJSON()).toEqual(before);
  });

  test("removing the middle by a cut keeps bold and a Citation beside it whole on Undo and Redo", async () => {
    const bold = [{ type: "bold" }];
    const setup = createSyncedSetup("m-cut", [
      {
        type: "paragraph",
        content: [
          textNode("Alpha ", bold),
          textNode("middle "),
          textNode("Beta", bold),
          { type: CITATION_NODE, attrs: { citationId: "cit-1" } },
        ],
      },
    ]);
    const [win] = setup.windows;
    if (!win) throw new Error("expected window");
    const before = win.editor.getJSON();
    setup.resetCounts();

    win.editor.commands.setTextSelection({ from: 7, to: 14 });
    await flushMicrotasks();
    setup.resetCounts();
    const tr = win.editor.state.tr.deleteSelection().setMeta("uiEvent", "cut");
    win.editor.view.dispatch(tr);
    await flushMicrotasks();

    expect(win.editor.getText()).toContain("Alpha Beta");
    expect(win.updatesEmitted).toBe(1);
    expect(setup.getCoreUpdates()).toBe(1);

    const afterCut = win.editor.getJSON();
    yUndo(win.editor.state);
    await flushMicrotasks();
    expect(win.editor.getJSON()).toEqual(before);

    yRedo(win.editor.state);
    await flushMicrotasks();
    expect(win.editor.getJSON()).toEqual(afterCut);
  });

  test("accepting a Proposal that deletes the middle and undoing keeps bold whole", async () => {
    const bold = [{ type: "bold" }];
    const req: ProposalRequest = {
      source: "outside-agent",
      agent: "Codex",
      pairingId: "p1",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const setup = createSyncedSetup(
      "m-prop",
      [
        {
          type: "paragraph",
          attrs: { id: "p-1" },
          content: [
            textNode("Alpha ", bold),
            textNode("middle ", [
              { type: PROPOSAL_DELETE_MARK, attrs: { id: "c1", request: "r1" } },
            ]),
            textNode("Beta", bold),
          ],
        },
      ],
      { requests: { r1: req } },
    );
    const [win] = setup.windows;
    if (!win) throw new Error("expected window");
    const before = win.editor.getJSON();
    setup.resetCounts();

    const pending = pendingIn(win.editor.state);
    expect(pending).toHaveLength(1);
    const [firstPending] = pending;
    if (!firstPending) throw new Error("expected pending proposal");
    resolveInEditor(win.editor, new Set([firstPending.id]), "accept");
    await flushMicrotasks();

    expect(win.editor.getText()).toBe("Alpha Beta");
    expect(setup.getCoreUpdates()).toBe(1);

    const afterAccept = win.editor.getJSON();
    yUndo(win.editor.state);
    await flushMicrotasks();
    expect(win.editor.getJSON()).toEqual(before);

    yRedo(win.editor.state);
    await flushMicrotasks();
    expect(win.editor.getJSON()).toEqual(afterAccept);
  });

  test("two windows on the same Note: keepOthersWords emits zero extra updates and Undo keeps bold whole", async () => {
    const bold = [{ type: "bold" }];
    // Core touch disabled to isolate othersWords.ts (the v0.1.0-alpha.14 path).
    const setup = createSyncedSetup(
      "m-two-others",
      [
        {
          type: "paragraph",
          content: [textNode("Alpha ", bold), textNode("middle "), textNode("Beta", bold)],
        },
        {
          type: "paragraph",
          content: [textNode("Second line")],
        },
      ],
      { withCoreTouch: false, windows: 2, attachOthersWords: true, attachAgentOwn: false },
    );
    const [winA, winB] = setup.windows as [SyncedWindow, SyncedWindow];
    // Give Window B an undo step so keepOthersWords inspects incoming FROM_CORE updates.
    winB.editor.commands.insertContentAt(winB.editor.state.doc.content.size - 1, "!");
    await flushMicrotasks();
    const before = winA.editor.getJSON();
    setup.resetCounts();

    winA.editor.commands.setTextSelection({ from: 7, to: 14 });
    winA.editor.commands.keyboardShortcut("Backspace");
    await flushMicrotasks();

    expect(winA.editor.getText()).toContain("Alpha Beta");
    expect(winB.updatesEmitted).toBe(0);
    expect(winA.updatesEmitted).toBe(1);
    expect(setup.getCoreUpdates()).toBe(1);

    const afterDelete = winA.editor.getJSON();
    yUndo(winA.editor.state);
    await flushMicrotasks();
    expect(winA.editor.getJSON()).toEqual(before);
    expect(winB.editor.getJSON()).toEqual(before);

    yRedo(winA.editor.state);
    await flushMicrotasks();
    expect(winA.editor.getJSON()).toEqual(afterDelete);
  });

  test("connected AI edit and undo of it (with second window tracking agentOwnUndo + putsBack) keeps bold whole", async () => {
    const bold = [{ type: "bold" }];
    const mindId = "m-agent-own";
    const coreDoc = new Y.Doc();
    const schema = new Editor({ element: null, extensions: noteExtensions() });
    cleanups.push(() => schema.destroy());
    prosemirrorToYXmlFragment(
      schema.schema.nodeFromJSON({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [textNode("Alpha ", bold), textNode("middle "), textNode("Beta", bold)],
          },
          {
            type: "paragraph",
            content: [textNode("Second line")],
          },
        ],
      }),
      coreDoc.getXmlFragment(MIND_CONTENT_FIELD),
    );
    // Core touch and keepOthersWords are both off so this isolates agentOwnUndo.ts + keptTyping.ts putsBack.
    let coreUpdates = 0;
    let extraWindowUpdates = 0;
    onOpenMind = async () => ({ state: Y.encodeStateAsUpdate(coreDoc), access: "edit" });
    onApplyMindUpdate = async (_id, update) => {
      extraWindowUpdates++;
      coreUpdates++;
      Y.applyUpdate(coreDoc, update, "from-window");
      emitCore("mind.update", { mindId, update });
    };

    const openWin = async (tabId: string) => {
      const doc = await new Promise<Y.Doc>((resolve, reject) => {
        const stop = openMindCopy(
          mindId,
          (opened) => {
            if (opened.doc) resolve(opened.doc);
            else reject(new Error("expected editable doc"));
          },
          reject,
        );
        cleanups.push(stop);
      });
      const editor = new Editor({
        element: document.createElement("div"),
        extensions: [
          ...noteExtensions(),
          Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
        ],
      });
      editor.view.updateState(
        editor.state.reconfigure({ plugins: editor.extensionManager.plugins }),
      );
      cleanups.push(() => editor.destroy());
      cleanups.push(registerMindEditor(mindId, editor));
      const history = undoStackOf(editor);
      if (!history) throw new Error("expected undo stack");
      cleanups.push(keepHistory(history, tabId, mindId));
      cleanups.push(drawHistory(history, editor));
      cleanups.push(takeAgentOwnChanges(mindId, doc, history));
      return { doc, editor, history };
    };

    const winA = await openWin("tab-a");
    const winB = await openWin("tab-b");
    const reqId = agentOwnChangeRequestId(mindId);

    // Step 1: Connected AI writes in paragraph 2; winA owns it (so winA has tracked.size === 1).
    const beforeStep1 = Y.encodeStateVector(coreDoc);
    coreDoc.transact(() => {
      const p2 = coreDoc.getXmlFragment(MIND_CONTENT_FIELD).get(1) as Y.XmlElement;
      (p2.get(0) as Y.XmlText).insert(0, "AI: ");
    });
    const step1Update = Y.encodeStateAsUpdate(coreDoc, beforeStep1);
    emitCore("mind.update", {
      mindId,
      update: step1Update,
      cause: { requestId: reqId, request: "agent-step-1" },
    });
    await flushMicrotasks();

    // Step 2: Connected AI deletes "middle " in paragraph 1; focus winB so winB owns step 2 and
    // winA receives step 2 as FROM_CORE while tracking step 1 (running textTouchedByStep + putsBack!).
    const beforeStep2 = winB.editor.getJSON();
    extraWindowUpdates = 0;
    coreUpdates = 0;
    const beforeVec2 = Y.encodeStateVector(coreDoc);
    coreDoc.transact(() => {
      const p1 = coreDoc.getXmlFragment(MIND_CONTENT_FIELD).get(0) as Y.XmlElement;
      (p1.get(0) as Y.XmlText).delete(6, 7);
    });
    const step2Update = Y.encodeStateAsUpdate(coreDoc, beforeVec2);
    // Focus winB so electOwner picks winB, sending step 2 to winA with FROM_CORE.
    Object.defineProperty(winB.editor, "isFocused", { value: true, configurable: true });
    emitCore("mind.update", {
      mindId,
      update: step2Update,
      cause: { requestId: reqId, request: "agent-step-2" },
    });
    await flushMicrotasks();

    expect(winB.editor.getText()).toContain("Alpha Beta");
    // winA must NOT emit a secondary origin=null update when agentOwnUndo / putsBack observes step 2!
    expect(extraWindowUpdates).toBe(0);
    expect(coreUpdates).toBe(0);

    const afterStep2 = winB.editor.getJSON();
    // User clicks "Undo" on the connected AI's edit (step 2) via the app undo stack.
    useUndo.setState({ done: [], undone: [], line: null, running: null, making: 0, places: [] });
    expect(bindCapturedAgentStep("agent-step-2", () => "Edited by AI")).toBe(true);
    await useUndo.getState().undo();
    await flushMicrotasks();
    expect(winB.editor.getJSON()).toEqual(beforeStep2);
    expect(winA.editor.getJSON()).toEqual(beforeStep2);

    await useUndo.getState().redo();
    await flushMicrotasks();
    expect(winB.editor.getJSON()).toEqual(afterStep2);
  });
});

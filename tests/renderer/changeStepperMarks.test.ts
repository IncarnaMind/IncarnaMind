import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";

const page = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;
Object.assign(view.HTMLElement.prototype, {
  getClientRects: () => [{ width: 80, height: 18, top: 0, left: 0, right: 80, bottom: 18 }],
  getBoundingClientRect: () => ({
    width: 800,
    height: 600,
    top: 0,
    left: 0,
    right: 800,
    bottom: 600,
  }),
  scrollIntoView: () => undefined,
  focus: () => undefined,
});

const bridge = {
  on: () => () => undefined,
  listApprovalRequests: async () => [],
  listUserQuestions: async () => [],
  saveCheckpoint: async () => undefined,
  recordAiUse: async () => undefined,
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});

class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

Object.assign(view, {
  incarnamind: methods,
  incarnamindFiles: methods,
  reportError: () => undefined,
  getSelection: () => null,
  ResizeObserver: NoopObserver,
  MutationObserver: NoopObserver,
  IntersectionObserver: NoopObserver,
});

for (const [key, value] of Object.entries({
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  CustomEvent: view.CustomEvent,
  Node: view.Node,
  ResizeObserver: NoopObserver,
  MutationObserver: NoopObserver,
  IntersectionObserver: NoopObserver,
  getComputedStyle: () => ({
    fontStyle: "",
    fontWeight: "",
    fontSize: "",
    fontFamily: "",
    overflow: "visible",
    overflowX: "visible",
    overflowY: "visible",
    display: "block",
    position: "static",
    transform: "none",
  }),
  navigator: { languages: ["en-US"], language: "en-US", userAgent: "mac" },
  localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const {
  ChangeCardMarks,
  selectedCardIdsIn,
  setSelectedCardIds,
  setShortcutTargetIds,
  shortcutProposalIdsIn,
  shortcutTargetIdsIn,
} = await import("../../src/renderer/src/editor/changeCardDecorations");
const { setChangeCardsLayoutInfo } = await import(
  "../../src/renderer/src/editor/changeCardsLayout"
);
const { resolveCardsAndAdvance } = await import("../../src/renderer/src/editor/changeStepper");
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { ProposalReview, pendingIn } = await import("../../src/renderer/src/editor/proposalReview");
const proposalBarsPath = "../../src/renderer/src/editor/ProposalBars.tsx";
const { ProposalControls } = (await import(/* @vite-ignore */ proposalBarsPath)) as {
  ProposalControls: ComponentType<{ editor: Editor; mindId: string; doc: Y.Doc }>;
};

let mountedRoot: Root | null = null;
let mountedHost: HTMLElement | null = null;

afterEach(() => {
  if (mountedRoot) {
    act(() => {
      mountedRoot?.unmount();
    });
    mountedRoot = null;
  }
  mountedHost?.remove();
  mountedHost = null;
});

function openEditor(doc: Y.Doc, { wide = false }: { wide?: boolean } = {}): Editor {
  const element = document.createElement("div");
  if (wide) {
    const column = document.createElement("div");
    column.className = "mind-column";
    column.getBoundingClientRect = () =>
      ({ left: 0, right: 1440, top: 0, bottom: 860, width: 1440, height: 860 }) as DOMRect;
    const frame = document.createElement("div");
    frame.className = "mind-editor-frame";
    frame.getBoundingClientRect = () =>
      ({ left: 300, right: 1000, top: 0, bottom: 860, width: 700, height: 860 }) as DOMRect;
    frame.appendChild(element);
    column.appendChild(frame);
  }
  const editor = new Editor({
    element,
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview,
      ChangeCardMarks,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => editor.destroy());
  return editor;
}

function mountProposalControls(editor: Editor, mindId: string, doc: Y.Doc): void {
  mountedHost = document.createElement("div");
  document.body.appendChild(mountedHost);
  mountedRoot = createRoot(mountedHost);
  act(() => {
    mountedRoot?.render(createElement(ProposalControls, { editor, mindId, doc }));
  });
}

describe("changeStepper and ProposalBars card-mark transitions (#4243)", () => {
  // protects=resolving a change in wide mode sets both selectedIds and shortcutTargetIds to the next waiting card (MD2), and resolving the last change empties both selectedIds and shortcutTargetIds (MD1) (#4243); fails_when=wide advance leaves selectedIds empty or resolving the last change leaves stale selectedIds/shortcutTargetIds behind
  test("resolveCardsAndAdvance sets selectedIds in wide mode (MD2) and clears selectedIds and shortcutTargetIds after the last change (MD1)", () => {
    const mindId = "mind-stepper-md";
    const doc = new Y.Doc();
    onTestFinished(() => {
      setChangeCardsLayoutInfo(mindId, null);
      doc.destroy();
    });
    setChangeCardsLayoutInfo(mindId, { beside: true, waitingCardCount: 2, hasApplied: false });
    const editor = openEditor(doc, { wide: true });
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");

    const tr = editor.state.tr
      .insert(1, editor.schema.text("AAA", [insertMark.create({ id: "a", request: "req-a" })]))
      .insert(4, editor.schema.text("BBB", [insertMark.create({ id: "b", request: "req-b" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 2)));

    // MD2: resolving "a" in wide mode advances to "b" and sets BOTH selectedIds and shortcutTargetIds to ["b"].
    const first = resolveCardsAndAdvance(editor, mindId, ["a"], "accept");
    expect(first.resolved).toBe(true);
    expect(first.nextCard?.ids).toEqual(["b"]);
    expect([...selectedCardIdsIn(editor.state)]).toEqual(["b"]);
    expect([...shortcutTargetIdsIn(editor.state)]).toEqual(["b"]);

    // MD1: resolving the last remaining change ("b") clears BOTH selectedIds and shortcutTargetIds to empty.
    const last = resolveCardsAndAdvance(editor, mindId, ["b"], "accept");
    expect(last.resolved).toBe(true);
    expect(last.nextCard).toBeNull();
    expect([...selectedCardIdsIn(editor.state)]).toEqual([]);
    expect([...shortcutTargetIdsIn(editor.state)]).toEqual([]);
  });

  // protects=Undo restoring a resolved change in wide mode restores both wide selectedIds (MC1) and shortcutTargetIds (MC2) onto the restored card (#4243); fails_when=Undo leaves selectedIds or shortcutTargetIds empty so a boundary caret flips to the neighbouring change
  test("Undo restore in wide mode sets both selectedIds (MC1) and shortcutTargetIds (MC2)", () => {
    const mindId = "mind-undo-wide";
    const doc = new Y.Doc();
    onTestFinished(() => {
      setChangeCardsLayoutInfo(mindId, null);
      doc.destroy();
    });
    setChangeCardsLayoutInfo(mindId, { beside: true, waitingCardCount: 2, hasApplied: false });
    const editor = openEditor(doc, { wide: true });
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");

    const tr = editor.state.tr
      .insert(1, editor.schema.text("AAA", [insertMark.create({ id: "a", request: "req-a" })]))
      .insert(4, editor.schema.text("CCC", [insertMark.create({ id: "c", request: "req-c" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 4)));
    setSelectedCardIds(editor, ["c"]);
    setShortcutTargetIds(editor, ["c"]);

    mountProposalControls(editor, mindId, doc);

    // Resolve "c" cleanly as its own Undo step, then Undo it.
    act(() => {
      resolveCardsAndAdvance(editor, mindId, ["c"], "accept");
    });
    expect(pendingIn(editor.state).map((each) => each.id)).toEqual(["a"]);

    act(() => {
      editor.commands.undo();
    });
    expect(pendingIn(editor.state).map((each) => each.id)).toEqual(["a", "c"]);
    expect([...selectedCardIdsIn(editor.state)]).toEqual(["c"]);
    expect([...shortcutTargetIdsIn(editor.state)]).toEqual(["c"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);
  });

  // protects=Undo restoring a resolved change in narrow hidden-bar mode ([Word][!]) sets shortcutTargetIds (MC2) so Cmd+Enter at the boundary resolves only the restored change (#4243); fails_when=Undo leaves shortcutTargetIds empty and falls back to the preceding Word change
  test("Undo restore in narrow hidden-bar mode sets shortcutTargetIds (MC2)", () => {
    const mindId = "mind-undo-narrow";
    const doc = new Y.Doc();
    onTestFinished(() => {
      setChangeCardsLayoutInfo(mindId, null);
      doc.destroy();
    });
    setChangeCardsLayoutInfo(mindId, { beside: false, waitingCardCount: 1, hasApplied: false });
    const editor = openEditor(doc);
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");

    const tr = editor.state.tr
      .insert(
        1,
        editor.schema.text("Word", [insertMark.create({ id: "word:1", request: "req-word" })]),
      )
      .insert(5, editor.schema.text("!", [insertMark.create({ id: "c", request: "req-c" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 5)));
    setShortcutTargetIds(editor, ["c"]);

    mountProposalControls(editor, mindId, doc);

    act(() => {
      resolveCardsAndAdvance(editor, mindId, ["c"], "accept");
    });
    expect(pendingIn(editor.state).map((each) => each.id)).toEqual(["word:1"]);

    act(() => {
      editor.commands.undo();
    });
    expect(pendingIn(editor.state).map((each) => each.id)).toEqual(["word:1", "c"]);
    expect([...shortcutTargetIdsIn(editor.state)]).toEqual(["c"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);
  });

  // protects=hovering another card in ChangeCardsLayer never moves `.proposal-current` or the shortcut target off the caret's change (#4243); fails_when=card hover highlights the hovered card's words as current
  test("hovering another card in wide mode keeps current highlight and shortcut target on the caret's change", () => {
    const mindId = "mind-hover-wide";
    const doc = new Y.Doc();
    onTestFinished(() => {
      setChangeCardsLayoutInfo(mindId, null);
      doc.destroy();
    });
    setChangeCardsLayoutInfo(mindId, { beside: true, waitingCardCount: 3, hasApplied: false });
    const editor = openEditor(doc, { wide: true });
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");

    const tr = editor.state.tr
      .insert(1, editor.schema.text("AAA", [insertMark.create({ id: "a", request: "req-a" })]))
      .insert(4, editor.schema.text("BBB", [insertMark.create({ id: "b", request: "req-b" })]))
      .insert(7, editor.schema.text("CCC", [insertMark.create({ id: "c", request: "req-c" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 4)));

    mountProposalControls(editor, mindId, doc);

    const cards = mountedHost?.querySelectorAll('[data-testid="change-card"]') ?? [];
    expect(cards.length).toBe(3);
    const currentTexts = () =>
      [...editor.view.dom.querySelectorAll(".proposal-current")].map((el) => el.textContent);
    expect(currentTexts()).toEqual(["AAA"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["a"]);

    act(() => {
      cards[2]?.dispatchEvent(new view.Event("mouseover", { bubbles: true }));
    });
    expect(currentTexts()).toEqual(["AAA"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["a"]);
  });
});

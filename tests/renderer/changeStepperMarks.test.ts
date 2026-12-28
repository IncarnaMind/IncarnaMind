import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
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
  setSteppedCardIds,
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
    for (const [box, left, width] of [
      [column, 0, 1440],
      [frame, 300, 700],
    ] as const) {
      Object.defineProperty(box, "offsetLeft", { value: left });
      Object.defineProperty(box, "offsetWidth", { value: width });
      Object.defineProperty(box, "offsetParent", { value: null });
    }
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

  // protects=Prev from the first of three adjacent touching changes in narrow layout wraps to the third (3/3), highlights C, and targets C for Accept/Reject (#4263); fails_when=Prev lands on the middle change (2/3) at the B|C boundary
  test("Prev from the first of three touching changes wraps to the last in narrow layout (#4263)", () => {
    const mindId = "mind-prev-touching-narrow";
    const doc = new Y.Doc();
    onTestFinished(() => {
      setChangeCardsLayoutInfo(mindId, null);
      doc.destroy();
    });
    setChangeCardsLayoutInfo(mindId, { beside: false, waitingCardCount: 3, hasApplied: false });
    const editor = openEditor(doc);
    const insertMark = editor.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");

    const tr = editor.state.tr
      .insert(1, editor.schema.text("AAA", [insertMark.create({ id: "a", request: "req-a" })]))
      .insert(4, editor.schema.text("BBB", [insertMark.create({ id: "b", request: "req-b" })]))
      .insert(7, editor.schema.text("CCC", [insertMark.create({ id: "c", request: "req-c" })]));
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 2)));

    mountProposalControls(editor, mindId, doc);

    const position = () =>
      mountedHost?.querySelector('[data-testid="changes-foot-position"]')?.textContent ?? "";
    const currentTexts = () =>
      [...editor.view.dom.querySelectorAll(".proposal-current")].map((el) => el.textContent);

    expect(position()).toBe("1/3");
    expect(currentTexts()).toEqual(["AAA"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["a"]);

    const prevBtn = mountedHost?.querySelector<HTMLButtonElement>(
      '[data-testid="changes-foot-prev"]',
    );
    if (!prevBtn) throw new Error("changes-foot-prev missing");
    act(() => {
      prevBtn.click();
    });

    expect(position()).toBe("3/3");
    expect(currentTexts()).toEqual(["CCC"]);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["c"]);
  });

  // protects=whenever the wide margin foot bar shows a position (including after Undo of own typing or after the AI withdraws the current change), the change at that position is drawn as `.proposal-current` (#4263); fails_when=wide margin shows "2 of 4" or "2 of 3" with no `.proposal-current` in the Note
  test("wide margin with a position counter keeps the change at that position highlighted after Undo of typing and after AI withdraws current (#4263)", () => {
    const mindId = "mind-wide-counter-current";
    const doc = new Y.Doc();
    onTestFinished(() => {
      setChangeCardsLayoutInfo(mindId, null);
      doc.destroy();
    });
    setChangeCardsLayoutInfo(mindId, { beside: true, waitingCardCount: 4, hasApplied: false });
    const editor = openEditor(doc, { wide: true });
    const insertMark = editor.schema.marks.proposalInsert;
    const paragraph = editor.schema.nodes.paragraph;
    if (!insertMark || !paragraph) throw new Error("proposalInsert mark or paragraph node missing");

    const p = (text: string, id?: string, req?: string) =>
      paragraph.create(
        null,
        id && req
          ? editor.schema.text(text, [insertMark.create({ id, request: req })])
          : editor.schema.text(text),
      );
    const body = [
      p("First", "p1", "req-1"),
      p("Second", "p2", "req-2"),
      p("Third", "p3", "req-3"),
      p("Fourth", "p4", "req-4"),
      p("Plain own paragraph"),
    ];
    const seedTr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, body);
    editor.view.dispatch(seedTr.setSelection(TextSelection.create(seedTr.doc, 2)));
    yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();

    mountProposalControls(editor, mindId, doc);

    const position = () =>
      mountedHost?.querySelector('[data-testid="changes-foot-position"]')?.textContent ?? "";
    const currentTexts = () =>
      [...editor.view.dom.querySelectorAll(".proposal-current")].map((el) => el.textContent);

    // Step to "2 of 4" ("Second").
    const nextBtn = mountedHost?.querySelector<HTMLButtonElement>(
      '[data-testid="changes-foot-next"]',
    );
    if (!nextBtn) throw new Error("changes-foot-next missing");
    act(() => {
      nextBtn.click();
    });
    expect(position()).toBe("2 of 4");
    expect(currentTexts()).toEqual(["Second"]);

    // 1. Move to plain paragraph, type, and Undo own typing -> still "2 of 4" and "Second" stays highlighted.
    act(() => {
      const endPos = editor.state.doc.content.size - 1;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, endPos)),
      );
    });
    act(() => {
      editor.commands.insertContent(" extra");
    });
    act(() => {
      editor.commands.undo();
    });
    expect(position()).toBe("2 of 4");
    expect(currentTexts()).toEqual(["Second"]);

    // 2. AI withdraws the current change ("Second" / p2) -> counter moves to "2 of 3" ("Third") and "Third" is drawn current.
    act(() => {
      const second = pendingIn(editor.state).find((each) => each.id === "p2");
      if (!second) throw new Error("p2 missing");
      editor.view.dispatch(editor.state.tr.delete(second.from, second.to));
    });
    expect(position()).toBe("2 of 3");
    expect(currentTexts()).toEqual(["Third"]);
  });

  // protects=a multi-change selection placed right after Undo restores changes (before ProposalBars's effect runs) is never collapsed back to the first restored card (#4263); fails_when=restoredCard effect calls focusProposal over a non-empty selection and leaves only the first change highlighted
  test.each(["narrow", "wide"] as const)(
    "Undo restore in %s mode does not clobber a multi-change selection made before the stepper effect flushes (#4263)",
    (mode) => {
      const mindId = `mind-undo-selection-race-${mode}`;
      const doc = new Y.Doc();
      onTestFinished(() => {
        setChangeCardsLayoutInfo(mindId, null);
        doc.destroy();
      });
      setChangeCardsLayoutInfo(mindId, {
        beside: mode === "wide",
        waitingCardCount: 4,
        hasApplied: false,
      });
      const editor = openEditor(doc, { wide: mode === "wide" });
      const insertMark = editor.schema.marks.proposalInsert;
      const paragraph = editor.schema.nodes.paragraph;
      if (!insertMark || !paragraph) {
        throw new Error("proposalInsert mark or paragraph node missing");
      }

      const p = (text: string, id: string, req: string) =>
        paragraph.create(null, editor.schema.text(text, [insertMark.create({ id, request: req })]));
      const seedTr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, [
        p("First", "p1", "req-1"),
        p("Second", "p2", "req-2"),
        p("Third", "p3", "req-3"),
        p("Fourth", "p4", "req-4"),
      ]);
      editor.view.dispatch(seedTr.setSelection(TextSelection.create(seedTr.doc, 2)));
      yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();

      mountProposalControls(editor, mindId, doc);

      const selectFirstThree = () => {
        const pending = pendingIn(editor.state);
        const first = pending.find((each) => each.id === "p1");
        const third = pending.find((each) => each.id === "p3");
        if (!first || !third) throw new Error("p1/p3 missing");
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, first.from + 1, third.to - 1),
          ),
        );
      };
      const currentTexts = () =>
        [...editor.view.dom.querySelectorAll(".proposal-current")].map((el) => el.textContent);

      act(() => {
        selectFirstThree();
      });
      expect(currentTexts()).toEqual(["First", "Second", "Third"]);

      act(() => {
        resolveCardsAndAdvance(editor, mindId, ["p1", "p2", "p3"], "accept");
      });
      expect(pendingIn(editor.state).map((each) => each.id)).toEqual(["p4"]);

      // Undo restores p1..p3 synchronously, and a multi-change selection lands across p1..p3 before
      // WaitingChangesFootBar's passive effect flushes (as happened in Linux CI run 48471005316).
      act(() => {
        editor.commands.undo();
        selectFirstThree();
      });

      expect(editor.state.selection.empty).toBe(false);
      expect(shortcutProposalIdsIn(editor.state)).toEqual(["p1", "p2", "p3"]);
      expect(currentTexts()).toEqual(["First", "Second", "Third"]);
    },
  );

  // protects=clicking to place a collapsed caret right after Undo restores changes keeps the caret where the person clicked rather than yanking it back to the first restored card (#4263); fails_when=restoredCard effect runs focusProposal over a user caret move
  test.each(["narrow", "wide"] as const)(
    "Undo restore in %s mode keeps a clicked collapsed caret where the person placed it (#4263)",
    (mode) => {
      const mindId = `mind-undo-caret-reverse-${mode}`;
      const doc = new Y.Doc();
      onTestFinished(() => {
        setChangeCardsLayoutInfo(mindId, null);
        doc.destroy();
      });
      setChangeCardsLayoutInfo(mindId, {
        beside: mode === "wide",
        waitingCardCount: 4,
        hasApplied: false,
      });
      const editor = openEditor(doc, { wide: mode === "wide" });
      const insertMark = editor.schema.marks.proposalInsert;
      const paragraph = editor.schema.nodes.paragraph;
      if (!insertMark || !paragraph) {
        throw new Error("proposalInsert mark or paragraph node missing");
      }

      const p = (text: string, id?: string, req?: string) =>
        paragraph.create(
          null,
          id && req
            ? editor.schema.text(text, [insertMark.create({ id, request: req })])
            : editor.schema.text(text),
        );
      const seedTr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, [
        p("Plain intro"),
        p("First", "p1", "req-1"),
        p("Second", "p2", "req-2"),
        p("Third", "p3", "req-3"),
        p("Fourth", "p4", "req-4"),
      ]);
      editor.view.dispatch(seedTr.setSelection(TextSelection.create(seedTr.doc, 2)));
      yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing();

      mountProposalControls(editor, mindId, doc);

      act(() => {
        resolveCardsAndAdvance(editor, mindId, ["p1", "p2", "p3"], "accept");
      });
      expect(pendingIn(editor.state).map((each) => each.id)).toEqual(["p4"]);

      // Person clicks to place a collapsed caret inside p3 right after Undo restores p1..p3.
      let clickedPos = 0;
      act(() => {
        editor.commands.undo();
        const third = pendingIn(editor.state).find((each) => each.id === "p3");
        if (!third) throw new Error("p3 missing");
        clickedPos = third.from + 2;
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, clickedPos)),
        );
      });

      expect(editor.state.selection.empty).toBe(true);
      expect(editor.state.selection.from).toBe(clickedPos);
      expect(shortcutProposalIdsIn(editor.state)).toEqual(["p3"]);
      const currentTexts = [...editor.view.dom.querySelectorAll(".proposal-current")].map(
        (el) => el.textContent,
      );
      expect(currentTexts).toEqual(["Third"]);
    },
  );

  // protects=setSteppedCardIds / dispatchMarkMeta syncs a live DOM selection only when focused and not composing IME, and skips stale DOM selections when unfocused or composing (#4263); fails_when=dispatchMarkMeta wipes a focused live DOM range or applies a stale range while unfocused or composing
  test("setSteppedCardIds syncs a focused live DOM range before selectionchange, and ignores stale DOM ranges while unfocused or composing (#4263)", () => {
    const mindId = "mind-pending-dom-sel";
    const doc = new Y.Doc();
    onTestFinished(() => {
      setChangeCardsLayoutInfo(mindId, null);
      doc.destroy();
    });
    const editor = openEditor(doc);
    const insertMark = editor.schema.marks.proposalInsert;
    const paragraph = editor.schema.nodes.paragraph;
    if (!insertMark || !paragraph) throw new Error("proposalInsert mark or paragraph node missing");

    const p = (text: string, id: string, req: string) =>
      paragraph.create(null, editor.schema.text(text, [insertMark.create({ id, request: req })]));
    const seedTr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, [
      p("First", "p1", "req-1"),
      p("Second", "p2", "req-2"),
      p("Third", "p3", "req-3"),
    ]);
    // Keep ProseMirror's selection collapsed at paragraph 1, simulating the gap before selectionchange.
    editor.view.dispatch(seedTr.setSelection(TextSelection.create(seedTr.doc, 2)));
    expect(editor.state.selection.empty).toBe(true);

    const paragraphs = editor.view.dom.querySelectorAll("p");
    const firstTextOf = (el: Element | undefined): Node | null => {
      if (!el) return null;
      let node: Node | null = el.firstChild;
      while (node && node.nodeType !== 3) node = node.firstChild;
      return node;
    };
    const anchorNode = firstTextOf(paragraphs[0]);
    const focusNode = firstTextOf(paragraphs[2]);
    if (!anchorNode || !focusNode) throw new Error("proposal text nodes missing");

    const ownerDoc = editor.view.dom.ownerDocument;
    const prevGetSelection = ownerDoc.getSelection;
    const prevCreateRange = ownerDoc.createRange;
    const prevHasFocus = editor.view.hasFocus.bind(editor.view);
    let focused = false;
    editor.view.hasFocus = () => focused;
    Object.defineProperty(ownerDoc, "createRange", {
      configurable: true,
      writable: true,
      value: () => ({ setStart: () => undefined, setEnd: () => undefined }),
    });
    Object.defineProperty(ownerDoc, "getSelection", {
      configurable: true,
      writable: true,
      value: () => ({
        isCollapsed: false,
        anchorNode,
        anchorOffset: 1,
        focusNode,
        focusOffset: 3,
        setBaseAndExtent: () => undefined,
        removeAllRanges: () => undefined,
        addRange: () => undefined,
      }),
    });
    onTestFinished(() => {
      editor.view.hasFocus = prevHasFocus;
      Object.defineProperty(ownerDoc, "createRange", {
        configurable: true,
        writable: true,
        value: prevCreateRange,
      });
      Object.defineProperty(ownerDoc, "getSelection", {
        configurable: true,
        writable: true,
        value: prevGetSelection,
      });
    });

    // 1. Unfocused editor: stale DOM range is ignored by setSelectedCardIds.
    focused = false;
    setSelectedCardIds(editor, ["p1"]);
    expect(editor.state.selection.empty).toBe(true);

    // 2. Active IME composition: DOM range is ignored by setSteppedCardIds.
    focused = true;
    const prevComposing = Object.getOwnPropertyDescriptor(editor.view, "composing");
    Object.defineProperty(editor.view, "composing", { configurable: true, value: true });
    setSteppedCardIds(editor, ["p2"]);
    expect(editor.state.selection.empty).toBe(true);
    if (prevComposing) {
      Object.defineProperty(editor.view, "composing", prevComposing);
    } else {
      Object.defineProperty(editor.view, "composing", { configurable: true, value: false });
    }

    // 3. Focused, non-composing editor: live DOM range is preserved and highlights all three.
    setSteppedCardIds(editor, ["p1"]);
    expect(editor.state.selection.empty).toBe(false);
    expect(shortcutProposalIdsIn(editor.state)).toEqual(["p1", "p2", "p3"]);
    const currentTexts = [...editor.view.dom.querySelectorAll(".proposal-current")].map(
      (el) => el.textContent,
    );
    expect(currentTexts).toEqual(["First", "Second", "Third"]);
  });

  // protects=undoing an Accept in one split pane keeps keyboard focus in that pane rather than letting the other split pane steal focus when the undone proposal syncs back; fails_when=the unfocused split pane calls editor.view.focus() on the restored proposal, sending subsequent Redo keys to the wrong pane
  test("undoing an Accept in one split pane does not let the other pane steal focus", () => {
    const mindId = "mind-split-undo-focus";
    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();
    const sync1 = (update: Uint8Array, origin: unknown) => {
      if (origin !== "sync") Y.applyUpdate(doc2, update, "sync");
    };
    const sync2 = (update: Uint8Array, origin: unknown) => {
      if (origin !== "sync") Y.applyUpdate(doc1, update, "sync");
    };
    doc1.on("update", sync1);
    doc2.on("update", sync2);
    const host2 = document.createElement("div");
    document.body.appendChild(host2);
    const root2 = createRoot(host2);
    onTestFinished(() => {
      doc1.off("update", sync1);
      doc2.off("update", sync2);
      act(() => root2.unmount());
      host2.remove();
      setChangeCardsLayoutInfo(mindId, null);
      doc1.destroy();
      doc2.destroy();
    });

    const editor1 = openEditor(doc1);
    const editor2 = openEditor(doc2);
    const insertMark = editor1.schema.marks.proposalInsert;
    if (!insertMark) throw new Error("proposalInsert mark missing");

    const tr = editor1.state.tr
      .insert(1, editor1.schema.text("AAA", [insertMark.create({ id: "a", request: "req-a" })]))
      .insert(4, editor1.schema.text("BBB", [insertMark.create({ id: "b", request: "req-b" })]));
    editor1.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 2)));

    mountProposalControls(editor1, mindId, doc1);
    act(() => {
      root2.render(createElement(ProposalControls, { editor: editor2, mindId, doc: doc2 }));
    });

    let pane1Focused = 0;
    let pane2Focused = 0;
    editor1.view.focus = () => {
      pane1Focused += 1;
    };
    editor2.view.focus = () => {
      pane2Focused += 1;
    };

    act(() => {
      resolveCardsAndAdvance(editor1, mindId, ["a"], "accept");
    });
    pane1Focused = 0;
    pane2Focused = 0;

    act(() => {
      yUndoPluginKey.getState(editor1.state)?.undoManager.undo();
    });

    expect(pane1Focused).toBeGreaterThan(0);
    expect(pane2Focused).toBe(0);
  });
});

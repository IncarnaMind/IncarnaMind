import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { recordProposalRequest } from "../../src/shared/proposals";

const page = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
Object.defineProperty(page, "getSelection", { value: () => null });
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

const { ChangeCardMarks } = await import("../../src/renderer/src/editor/changeCardDecorations");
const { setChangeCardsLayoutInfo } = await import(
  "../../src/renderer/src/editor/changeCardsLayout"
);
const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
const { ProposalReview } = await import("../../src/renderer/src/editor/proposalReview");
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

function openWideEditor(doc: Y.Doc): { editor: Editor; frame: HTMLElement } {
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
  const element = document.createElement("div");
  frame.appendChild(element);
  column.appendChild(frame);
  document.body.appendChild(column);
  onTestFinished(() => column.remove());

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
  return { editor, frame };
}

describe("ChangeCardsLayer live positions on non-typing re-renders", () => {
  // protects=re-rendering ChangeCardsLayer after typing, backspacing, or deleting a whole paragraph above 49 waiting changes reads live positions against editor.state.doc so takesOutMost and uncitedSentences stay exact and never read past doc end; fails_when=a card names wrong words, drops its held/uncited marker, or throws RangeError
  test("49 waiting cards keep exact words, held notes, and uncited sentences after typing, backspace, and paragraph removal above", () => {
    const mindId = "mind-live-positions";
    const doc = new Y.Doc();
    onTestFinished(() => {
      setChangeCardsLayoutInfo(mindId, null);
      doc.destroy();
    });

    const { editor, frame } = openWideEditor(doc);
    const delMark = editor.schema.marks.proposalDelete;
    const insMark = editor.schema.marks.proposalInsert;
    const paraType = editor.schema.nodes.paragraph;
    if (!delMark || !insMark || !paraType) throw new Error("Required editor schema nodes missing");

    const blocks = [
      paraType.create(
        { id: "intro-0" },
        editor.schema.text(`Intro line for editing above waiting changes. ${"a".repeat(200)}`),
      ),
      paraType.create(
        { id: "removable-1" },
        editor.schema.text(`Removable paragraph above all cards: ${"b".repeat(260)}`),
      ),
    ];

    const expectedHeldCount = 25;
    const expectedUncitedCount = 24;
    for (let i = 0; i < 49; i += 1) {
      const req = `req-${i}`;
      const id = `prop-${i}`;
      recordProposalRequest(doc, req, {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pairing-1",
        createdAt: "2026-12-28T00:00:00.000Z",
        ...(i % 2 === 0 && { held: true }),
      });
      if (i % 2 === 0) {
        // Takes out most of the paragraph's own words so takesOutMost returns true.
        blocks.push(
          paraType.create({ id: `card-para-${i}` }, [
            editor.schema.text(`Removed block ${i} original words here.`, [
              delMark.create({ id, request: req }),
            ]),
            editor.schema.text(" Keep."),
          ]),
        );
      } else {
        // Outside-agent insertion with an uncited sentence so uncitedSentences returns a span.
        blocks.push(
          paraType.create({ id: `card-para-${i}` }, [
            editor.schema.text(`Berth ${i} logged ${100 + i} vessel calls last quarter.`, [
              insMark.create({ id, request: req }),
            ]),
          ]),
        );
      }
    }

    const initialDoc = editor.schema.nodes.doc?.create(null, blocks);
    if (!initialDoc) throw new Error("Failed to construct test doc");
    editor.view.dispatch(
      editor.state.tr.replaceWith(0, editor.state.doc.content.size, initialDoc.content),
    );

    mountedHost = document.createElement("div");
    frame.appendChild(mountedHost);
    mountedRoot = createRoot(mountedHost);
    const renderControls = () => {
      act(() => {
        mountedRoot?.render(createElement(ProposalControls, { editor, mindId, doc }));
      });
    };
    renderControls();

    const assertAllCardsAccurate = () => {
      const cards = mountedHost?.querySelectorAll<HTMLElement>('[data-testid="change-card"]');
      expect(cards?.length).toBe(49);
      const summaries = [...(cards ?? [])].map(
        (el) => el.querySelector('[data-testid="change-card-summary"]')?.textContent ?? "",
      );
      expect(summaries[0]).toContain("Removed block 0");
      expect(summaries[1]).toContain("Berth 1 logged 101");
      expect(summaries[47]).toContain("Berth 47 logged 147");
      expect(summaries[48]).toContain("Removed block 48");

      const heldNotes = mountedHost?.querySelectorAll('[data-testid="change-bar-held"]');
      expect(heldNotes?.length).toBe(expectedHeldCount);

      const uncitedButtons = mountedHost?.querySelectorAll<HTMLButtonElement>(
        '[data-testid="change-bar-uncited"]',
      );
      expect(uncitedButtons?.length).toBe(expectedUncitedCount);
      return uncitedButtons;
    };

    assertAllCardsAccurate();

    // 1. Type 200 characters above all 49 cards, then trigger a non-typing re-render.
    act(() => {
      const insertAt = 5;
      editor.view.dispatch(editor.state.tr.insertText("x".repeat(200), insertAt));
    });
    renderControls();
    assertAllCardsAccurate();

    // 2. Backspace 150 characters above all 49 cards, then trigger a non-typing re-render.
    act(() => {
      editor.view.dispatch(editor.state.tr.delete(5, 155));
    });
    renderControls();
    assertAllCardsAccurate();

    // 3. Remove the entire 260-char paragraph above all 49 cards (stale positions would exceed doc end),
    //    then trigger a non-typing re-render and click the last uncited button.
    const removable = editor.state.doc.child(1);
    const removableFrom = editor.state.doc.child(0).nodeSize;
    act(() => {
      editor.view.dispatch(
        editor.state.tr.delete(removableFrom, removableFrom + removable.nodeSize),
      );
    });
    renderControls();
    const uncitedButtons = assertAllCardsAccurate();

    const lastUncited = uncitedButtons?.[uncitedButtons.length - 1];
    expect(lastUncited).toBeDefined();
    act(() => {
      lastUncited?.click();
    });
    const { from, to } = editor.state.selection;
    expect(editor.state.doc.textBetween(from, to)).toContain("Berth 47 logged 147");
  });
});

/**
 * Render-only ProseMirror decoration layer, incremental DOM builder, and per-window scroll-follow
 * for streamed `propose_changes` Note drafts (#4046).
 */

import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { act, createElement, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";

await vi.hoisted(async () => {
  const { DOMParser } = await import("linkedom");
  const dom = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  const win = dom.defaultView;
  Object.assign(globalThis, {
    window: win,
    document: dom,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Event: win.Event,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const emptySelection = () => ({
    rangeCount: 0,
    anchorNode: null,
    focusNode: null,
    removeAllRanges() {},
    addRange() {},
  });
  Object.assign(dom, { getSelection: emptySelection });
  Object.assign(win, {
    getSelection: emptySelection,
    incarnamind: {
      on: () => () => {},
      noteDrafts: async () => [],
    },
  });
});

import { MIND_CONTENT_FIELD, type NoteDraftEvent } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { StreamedDraft, streamedDraftKey } from "../../src/renderer/src/editor/streamedDraft";
import {
  IncrementalDraftDom,
  stripStreamedCitations,
} from "../../src/renderer/src/editor/streamedDraftDom";
import { useDraftScrollFollow } from "../../src/renderer/src/editor/useDraftScrollFollow";
import {
  handleNoteDraftEvent,
  hasNoteDraft,
  resetNoteDraftsForTest,
} from "../../src/renderer/src/noteDrafts";
import { recordProposalRequest } from "../../src/shared/proposals";
import { setMindLook } from "../../src/shared/wordLook";

function makeDoc(content: JSONContent[]): Y.Doc {
  const doc = new Y.Doc();
  const seed = new Editor({
    element: null,
    extensions: noteExtensions(),
    content: { type: "doc", content },
  });
  prosemirrorToYXmlFragment(seed.state.doc, doc.getXmlFragment(MIND_CONTENT_FIELD));
  seed.destroy();
  onTestFinished(() => doc.destroy());
  return doc;
}

function mountEditor(mindId: string, doc: Y.Doc): { editor: Editor; host: HTMLDivElement } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      StreamedDraft.configure({ mindId, doc }),
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => {
    editor.destroy();
    host.remove();
  });
  return { editor, host };
}

function emit(event: NoteDraftEvent): void {
  handleNoteDraftEvent(event);
}

describe("Streamed Note draft renderer (#4046)", () => {
  beforeEach(() => {
    resetNoteDraftsForTest();
  });

  // protects=streamed citations (complete and partial trailing [cite:…]) never flash raw tokens in draft ink (#4046); fails_when=raw [cite:…] tags or truncated [cite: fragments leak into rendered text
  it("strips complete and partial trailing citation tokens cleanly (Case 2)", () => {
    expect(stripStreamedCitations("Ferries carried 212,000 [cite:abc123].", false)).toBe(
      "Ferries carried 212,000.",
    );
    expect(stripStreamedCitations("Ferries carried 212,000 [cite:abc", true)).toBe(
      "Ferries carried 212,000",
    );
    expect(stripStreamedCitations("Brackets [plain] stay intact [cite", true)).toBe(
      "Brackets [plain] stay intact",
    );
    expect(stripStreamedCitations("Brackets [plain] stay intact.", true)).toBe(
      "Brackets [plain] stay intact.",
    );
  });

  // protects=streamed drafts never mutate Yjs, ProseMirror doc, or UndoManager, are non-editable and aria-hidden with no aria-live (#4046); fails_when=streaming touches Yjs bytes/Undo or exposes a live region
  it("renders strictly as non-editable, aria-hidden decorations without mutating Yjs or Undo (Cases 3, 5, 13)", () => {
    const doc = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Existing." }] },
    ]);
    const undo = new Y.UndoManager(doc.getXmlFragment(MIND_CONTENT_FIELD));
    onTestFinished(() => undo.destroy());
    const beforeBytes = Y.encodeStateAsUpdate(doc);
    const { editor, host } = mountEditor("mind-1", doc);

    emit({
      kind: "delta",
      draftId: "c1:call1",
      conversationId: "c1",
      mindId: "mind-1",
      mode: "apply",
      parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Streamed words." }],
    });

    const widget = host.querySelector('[data-testid="streamed-draft"]');
    expect(widget).not.toBeNull();
    expect(widget?.textContent).toBe("Streamed words.");
    expect(widget?.getAttribute("contenteditable")).toBe("false");
    expect(widget?.getAttribute("aria-hidden")).toBe("true");
    expect(widget?.getAttribute("aria-live")).toBeNull();
    expect(widget?.querySelector("[aria-live]")).toBeNull();

    // Yjs, ProseMirror doc, and UndoManager are completely untouched.
    expect(Y.encodeStateAsUpdate(doc)).toEqual(beforeBytes);
    expect(editor.getText()).toBe("Existing.");
    expect(undo.undoStack).toHaveLength(0);

    // Stop / clear removes the widget immediately with zero document trace.
    emit({ kind: "clear", draftId: "c1:call1", mindId: "mind-1" });
    expect(host.querySelector('[data-testid="streamed-draft"]')).toBeNull();
    expect(hasNoteDraft("mind-1")).toBe(false);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(beforeBytes);
    expect(undo.undoStack).toHaveLength(0);
  });

  // protects=a 200-row Markdown table streams row-by-row holding incomplete rows until newline, appends <tr> without rebuilding <table>/<tbody>, and keeps every row well under 50 ms (#4046); fails_when=partial rows appear mid-row, the table DOM rebuilds on every row, or a row append stalls
  it("streams a 200-row table row-by-row with partial row holdback and O(1) DOM appends (Cases 1, 17)", () => {
    const dom = new IncrementalDraftDom({
      doc: document,
      mode: "apply",
      wordLookKey: null,
      draftId: "c1:tbl",
      partIndex: 0,
    });
    dom.append("| Port | Trips |\n| --- | --- |\n");
    const table = dom.root.querySelector("table");
    const tbody = dom.root.querySelector("tbody");
    expect(table).not.toBeNull();
    expect(tbody).not.toBeNull();
    // Header row is present; no body rows yet.
    expect(tbody?.querySelectorAll("tr").length).toBe(1);

    let maxRowMs = 0;
    for (let i = 1; i <= 200; i += 1) {
      // Mid-row fragment (no trailing newline yet): must NOT render until \n arrives.
      dom.append(`| Port ${i} |`);
      expect(tbody?.querySelectorAll("tr").length).toBe(i);

      const started = performance.now();
      dom.append(` ${i * 10} |\n`);
      const elapsed = performance.now() - started;
      if (elapsed > maxRowMs) maxRowMs = elapsed;

      expect(tbody?.querySelectorAll("tr").length).toBe(i + 1);
      // Same <table> and <tbody> DOM nodes reused — never rebuilt!
      expect(dom.root.querySelector("table")).toBe(table);
      expect(dom.root.querySelector("tbody")).toBe(tbody);
    }

    expect(tbody?.querySelectorAll("tr").length).toBe(201);
    expect(maxRowMs).toBeLessThan(50);
  });

  // protects=word-by-word tokens ending in spaces preserve spaces and keep a 100,000-character stream O(delta) well under 50 ms per chunk (#4046); fails_when=spaces drop between chunks or growing paragraphs re-parse O(N^2)
  it("preserves trailing spaces across chunks and streams 100,000 characters in O(delta) (Cases 2, 16)", () => {
    const dom = new IncrementalDraftDom({
      doc: document,
      mode: "apply",
      wordLookKey: null,
      draftId: "c1:big",
      partIndex: 0,
    });
    for (const token of ["The ", "ferry ", "carried ", "212,000."]) {
      dom.append(token);
    }
    expect(dom.root.textContent).toBe("The ferry carried 212,000.");

    const unit = "North Harbor seasonal route carried steady traffic across all crossings. ";
    const pNode = dom.root.querySelector("p");
    expect(pNode).not.toBeNull();
    let maxChunkMs = 0;
    const totalStarted = performance.now();
    for (let i = 0; i < 1400; i += 1) {
      const t0 = performance.now();
      dom.append(unit);
      const dt = performance.now() - t0;
      if (dt > maxChunkMs) maxChunkMs = dt;
    }
    const totalMs = performance.now() - totalStarted;
    expect(dom.root.textContent?.length).toBeGreaterThan(100_000);
    // Same <p> DOM node reused across the entire 100K-char paragraph.
    expect(dom.root.querySelector("p")).toBe(pNode);
    expect(maxChunkMs).toBeLessThan(50);
    expect(totalMs).toBeLessThan(200);
  });

  // protects=user typing at the insertion point or inside a paragraph being rewritten never moves the caret, preserves the user edit in Yjs, and maps decorations cleanly (#4046); fails_when=streaming resets selection or drops user typing
  it("keeps caret intact and preserves User typing while streaming into and rewriting a paragraph (Cases 3, 11)", () => {
    const doc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "Original paragraph." }],
      },
    ]);
    const { editor, host } = mountEditor("mind-edit", doc);
    editor.commands.setTextSelection(9); // Right after "Original"

    emit({
      kind: "delta",
      draftId: "c1:rw",
      conversationId: "c1",
      mindId: "mind-edit",
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "replace", blockId: "p1" },
          remove: false,
          textDelta: "Replacement ",
        },
      ],
    });

    // Caret did NOT move on initial delta.
    expect(editor.state.selection.from).toBe(9);
    expect(host.querySelector(".mind-rewriting")).not.toBeNull();
    expect(host.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe("Replacement ");

    // User types directly inside the paragraph being rewritten.
    editor.commands.insertContent(" edited");
    expect(editor.state.selection.from).toBe(16);
    expect(editor.getText()).toBe("Original edited paragraph.");

    // More streamed replacement arrives -> caret stays at 16 and draft continues cleanly.
    emit({
      kind: "delta",
      draftId: "c1:rw",
      conversationId: "c1",
      mindId: "mind-edit",
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "replace", blockId: "p1" },
          remove: false,
          textDelta: "version.",
        },
      ],
    });
    expect(editor.state.selection.from).toBe(16);
    expect(editor.getText()).toBe("Original edited paragraph.");
    expect(host.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe(
      "Replacement version.",
    );
  });

  // protects=straight-in mode uses .mind-rewriting, waiting mode uses .proposal-node--delete and .proposal-node--insert.mind-streamed-draft--waiting, remove:true omits widget, and multi-change calls render all parts simultaneously (#4046); fails_when=wrong CSS classes apply, remove renders an empty draft, or multi-change parts collide
  it("applies straight-in vs waiting classes, remove:true, and multi-change calls cleanly (Cases 6, 7)", () => {
    const doc = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "First." }] },
      { type: "paragraph", attrs: { id: "p2" }, content: [{ type: "text", text: "Second." }] },
      { type: "paragraph", attrs: { id: "p3" }, content: [{ type: "text", text: "Third." }] },
    ]);
    const { host } = mountEditor("mind-multi", doc);

    emit({
      kind: "delta",
      draftId: "c1:w",
      conversationId: "c1",
      mindId: "mind-multi",
      mode: "waiting",
      parts: [
        {
          index: 0,
          anchor: { kind: "replace", blockId: "p1" },
          remove: false,
          textDelta: "First revised.",
        },
        { index: 1, anchor: { kind: "replace", blockId: "p2" }, remove: true },
        {
          index: 2,
          anchor: { kind: "after", blockId: "p3" },
          remove: false,
          textDelta: "Fourth added.",
        },
      ],
    });

    const deletedNodes = host.querySelectorAll(".proposal-node--delete");
    expect(deletedNodes).toHaveLength(2); // p1 (replaced) + p2 (removed)
    const widgets = host.querySelectorAll('[data-testid="streamed-draft"]');
    expect(widgets).toHaveLength(2); // p1 replacement + p3+ addition (no widget for remove:true)
    expect(widgets[0]?.classList.contains("proposal-node--insert")).toBe(true);
    expect(widgets[0]?.classList.contains("mind-streamed-draft--waiting")).toBe(true);
    expect(widgets[0]?.textContent).toBe("First revised.");
    expect(widgets[1]?.textContent).toBe("Fourth added.");
  });

  // protects=a landing event holds the draft visible until the Yjs update arrives, then drops it in the exact same ProseMirror transaction so there is zero empty frame and zero duplicate text; non-streamed updates do no draft work (#4046); fails_when=draft clears before Yjs lands, stays duplicated after Yjs lands, or breaks when no draft is active
  it("swaps draft atomically on incoming Yjs landing update with zero empty or duplicate frame (Case 12 & Landing)", () => {
    const doc = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Intro." }] },
    ]);
    const { editor, host } = mountEditor("mind-land", doc);

    // Case 12: normal Yjs update with no active draft does zero draft work.
    expect(streamedDraftKey.getState(editor.state)?.entries.size).toBe(0);
    doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", "p-normal");
      p.insert(0, [new Y.XmlText("No draft.")]);
      doc.getXmlFragment(MIND_CONTENT_FIELD).push([p]);
    }, "remote-sync");
    expect(editor.getText()).toContain("No draft.");
    expect(host.querySelector('[data-testid="streamed-draft"]')).toBeNull();

    // Now stream a draft and arm landing.
    emit({
      kind: "delta",
      draftId: "c1:land",
      conversationId: "c1",
      mindId: "mind-land",
      mode: "apply",
      parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Landed sentence." }],
    });
    expect(host.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe(
      "Landed sentence.",
    );

    emit({ kind: "landing", draftId: "c1:land", mindId: "mind-land", requestId: "req-1" });
    // Still visible before Yjs commits — zero empty frame!
    expect(host.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe(
      "Landed sentence.",
    );

    // Incoming Yjs update commits the real paragraph + request -> atomic swap in the SAME transaction!
    doc.transact(() => {
      recordProposalRequest(doc, "req-1", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-01T00:00:00.000Z",
      });
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", "p-landed");
      p.insert(0, [new Y.XmlText("Landed sentence.")]);
      doc.getXmlFragment(MIND_CONTENT_FIELD).push([p]);
    }, "remote-sync");

    expect(host.querySelector('[data-testid="streamed-draft"]')).toBeNull();
    expect(editor.getText()).toContain("Landed sentence.");
    expect(hasNoteDraft("mind-land")).toBe(false);
  });

  // protects=a Note opened mid-write hydrates the active draft immediately and Word-look Notes inherit data-word-look onto streamed paragraphs (#4046); fails_when=a late-opened editor misses text streamed before mount or drops wordLook styling
  it("hydrates mid-write on a newly opened editor and inherits Word-look style keys (Case 4 & Word look)", () => {
    const doc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p1", wordLook: "BodyText" },
        content: [{ type: "text", text: "Body paragraph." }],
      },
    ]);
    setMindLook(doc, "word");

    // Stream arrives BEFORE the editor mounts (Note was in background or opened in second window).
    emit({
      kind: "delta",
      draftId: "c1:wl",
      conversationId: "c1",
      mindId: "mind-wl",
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "after", blockId: "p1" },
          remove: false,
          textDelta: "Second Word-look paragraph.",
        },
      ],
    });

    const { editor, host } = mountEditor("mind-wl", doc);
    const widget = host.querySelector('[data-testid="streamed-draft"]');
    expect(widget?.textContent).toBe("Second Word-look paragraph.");
    expect(widget?.querySelector("p")?.getAttribute("data-word-look")).toBe("BodyText");

    // Reconfiguring ProseMirror plugins mid-stream (e.g., on language change) recreates the
    // plugin view with a fresh DOM instance; future deltas must still render in the mounted DOM.
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    emit({
      kind: "delta",
      draftId: "c1:wl",
      conversationId: "c1",
      mindId: "mind-wl",
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "after", blockId: "p1" },
          remove: false,
          textDelta: " Continued after reconfigure.",
        },
      ],
    });
    expect(host.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe(
      "Second Word-look paragraph. Continued after reconfigure.",
    );
  });

  // protects=two tabs/windows viewing the same Note own independent scroll-follow state so scrolling up in Window A pauses follow and shows Go to writing only in Window A while Window B keeps following (#4046); fails_when=two views fight over scrollTop or share Go to writing state
  it("keeps scroll-follow and Go to writing independent across two windows on the same Note (Cases 8, 15)", () => {
    const docA = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Top." }] },
    ]);
    const docB = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Top." }] },
    ]);

    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(performance.now());
      return 1;
    };
    onTestFinished(() => {
      globalThis.requestAnimationFrame = origRaf;
    });

    function mountPane(mindId: string, doc: Y.Doc) {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const scroller = document.createElement("div");
      Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
      Object.defineProperty(scroller, "scrollHeight", { value: 1200, configurable: true });
      scroller.scrollTop = 800; // starts at bottom
      scroller.getBoundingClientRect = () =>
        ({
          top: 0,
          bottom: 400,
          left: 0,
          right: 600,
          width: 600,
          height: 400,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
      container.appendChild(scroller);

      const editorHost = document.createElement("div");
      scroller.appendChild(editorHost);
      const editor = new Editor({
        element: editorHost,
        extensions: [
          ...noteExtensions(),
          Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
          StreamedDraft.configure({ mindId, doc }),
        ],
      });
      editor.view.updateState(
        editor.state.reconfigure({ plugins: editor.extensionManager.plugins }),
      );

      const stateRef: { showGoToWriting: boolean; goToWriting: () => void } = {
        showGoToWriting: false,
        goToWriting: () => {},
      };
      const hookHost = document.createElement("div");
      container.appendChild(hookHost);
      const root = createRoot(hookHost);

      function Probe() {
        const result = useDraftScrollFollow(scroller, mindId);
        const latest = useRef(result);
        latest.current = result;
        useEffect(() => {
          stateRef.showGoToWriting = result.showGoToWriting;
          stateRef.goToWriting = result.goToWriting;
        });
        return createElement("div", {
          "data-show": String(result.showGoToWriting),
        });
      }

      act(() => {
        root.render(createElement(Probe));
      });

      onTestFinished(() => {
        act(() => root.unmount());
        editor.destroy();
        container.remove();
      });

      return { scroller, editorHost, stateRef };
    }

    const paneA = mountPane("mind-two", docA);
    const paneB = mountPane("mind-two", docB);

    // Start streaming into mind-two: both panes receive growth and start at bottom.
    act(() => {
      emit({
        kind: "delta",
        draftId: "c1:two",
        conversationId: "c1",
        mindId: "mind-two",
        mode: "apply",
        parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Line 1\n" }],
      });
    });

    // Mock widget rect below viewport when scrolled to top, in view when at bottom.
    const mockWidgetRect = (pane: { scroller: HTMLDivElement; editorHost: HTMLDivElement }) => {
      const widget = pane.editorHost.querySelector<HTMLElement>('[data-testid="streamed-draft"]');
      if (widget) {
        widget.getBoundingClientRect = () => {
          const bottom = 1150 - pane.scroller.scrollTop;
          return {
            top: bottom - 40,
            bottom,
            left: 0,
            right: 500,
            width: 500,
            height: 40,
            x: 0,
            y: bottom - 40,
            toJSON: () => ({}),
          } as DOMRect;
        };
      }
    };
    mockWidgetRect(paneA);
    mockWidgetRect(paneB);
    // Re-anchor Pane B at the bottom once layout rects are mocked (Pane A will scroll up below).
    paneB.scroller.scrollTop = 800;

    // User scrolls Window A up to the top; Window B stays at bottom.
    act(() => {
      paneA.scroller.scrollTop = 0;
      paneA.scroller.dispatchEvent(new Event("scroll"));
    });

    expect(paneA.stateRef.showGoToWriting).toBe(true);
    expect(paneB.stateRef.showGoToWriting).toBe(false);

    // Next delta arrives: Window A stays at scrollTop 0; Window B follows.
    act(() => {
      emit({
        kind: "delta",
        draftId: "c1:two",
        conversationId: "c1",
        mindId: "mind-two",
        mode: "apply",
        parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Line 2\n" }],
      });
    });
    expect(paneA.scroller.scrollTop).toBe(0);
    expect(paneA.stateRef.showGoToWriting).toBe(true);
    expect(paneB.stateRef.showGoToWriting).toBe(false);
    expect(paneB.scroller.scrollTop).toBeGreaterThanOrEqual(790);

    // User clicks "Go to writing" in Window A -> jumps back and hides button.
    act(() => {
      paneA.stateRef.goToWriting();
    });
    expect(paneA.scroller.scrollTop).toBeGreaterThan(0);
    expect(paneA.stateRef.showGoToWriting).toBe(false);
  });
});

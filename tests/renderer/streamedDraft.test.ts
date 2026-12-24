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
  Object.assign(dom, {
    getSelection: emptySelection,
    implementation: {
      createHTMLDocument: () =>
        new DOMParser().parseFromString(
          "<!doctype html><html><head></head><body></body></html>",
          "text/html",
        ),
    },
  });
  Object.assign(win, {
    getSelection: emptySelection,
    incarnamind: {
      on: () => () => {},
      noteDrafts: async () => [],
    },
  });
});

import { newBlocks } from "../../src/core/agents/proposals";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import {
  MIND_CONTENT_FIELD,
  type NoteDraftEvent,
  type NoteDraftSnapshot,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { StreamedDraft, streamedDraftKey } from "../../src/renderer/src/editor/streamedDraft";
import { stripStreamedCitations } from "../../src/renderer/src/editor/streamedDraftCitations";
import {
  IncrementalDraftDom,
  renderNodeJson,
} from "../../src/renderer/src/editor/streamedDraftDom";
import { useDraftScrollFollow } from "../../src/renderer/src/editor/useDraftScrollFollow";
import {
  applyNoteDraftSnapshot,
  draftsForMind,
  handleNoteDraftEvent,
  hasNoteDraft,
  installNoteDrafts,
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

type TestDraftEvent =
  | (Omit<Extract<NoteDraftEvent, { kind: "delta" }>, "revision"> & { revision?: number })
  | (Omit<Extract<NoteDraftEvent, { kind: "landing" }>, "revision"> & { revision?: number })
  | (Omit<Extract<NoteDraftEvent, { kind: "clear" }>, "revision"> & { revision?: number });

let testRevision = 0;

function emit(event: TestDraftEvent): void {
  const revision = event.revision ?? ++testRevision;
  handleNoteDraftEvent({ ...event, revision } as NoteDraftEvent);
}

describe("Streamed Note draft renderer (#4046)", () => {
  beforeEach(() => {
    testRevision = 0;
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

  // protects=a 200-row Markdown table streams row-by-row holding incomplete rows until newline, appends <tr> without rebuilding <table>/<tbody>/earlier <tr> nodes, and scales linearly with row count (#4046); fails_when=partial rows appear mid-row, the table DOM rebuilds on every row, or row appends become O(N²)
  it("streams a 200-row table row-by-row with partial row holdback and O(1) DOM appends (Cases 1, 17)", () => {
    const streamTable = (rowCount: number, tag: string, verifyNodes: boolean) => {
      const dom = new IncrementalDraftDom({
        doc: document,
        mode: "apply",
        wordLookKey: null,
        draftId: `c1:tbl:${tag}`,
        partIndex: 0,
      });
      dom.append("| Port | Trips |\n| --- | --- |\n");
      const table = dom.root.querySelector("table");
      const tbody = dom.root.querySelector("tbody");
      const headerRow = tbody?.querySelector("tr") ?? null;
      if (verifyNodes) {
        expect(table).not.toBeNull();
        expect(tbody).not.toBeNull();
        expect(tbody?.querySelectorAll("tr").length).toBe(1);
      }

      const keptRows: HTMLTableRowElement[] = [];
      for (let i = 1; i <= rowCount; i += 1) {
        // Mid-row fragment (no trailing newline yet): must NOT render until \n arrives.
        dom.append(`| Port ${i} |`);
        if (verifyNodes) expect(tbody?.querySelectorAll("tr").length).toBe(i);

        dom.append(` ${i * 10} |\n`);
        if (verifyNodes) {
          const rows = tbody?.querySelectorAll("tr");
          expect(rows?.length).toBe(i + 1);
          // Same <table>, <tbody>, header <tr>, and earlier body <tr> nodes reused — never rebuilt!
          expect(dom.root.querySelector("table")).toBe(table);
          expect(dom.root.querySelector("tbody")).toBe(tbody);
          expect(rows?.[0]).toBe(headerRow);
          if (i === 1 && rows?.[1]) keptRows.push(rows[1]);
          else if (keptRows[0]) expect(rows?.[1]).toBe(keptRows[0]);
        }
      }
      if (verifyNodes) expect(tbody?.querySelectorAll("tr").length).toBe(rowCount + 1);
    };

    const timeTables = (counts: readonly number[], tag: string) => {
      const started = performance.now();
      for (const [idx, n] of counts.entries()) streamTable(n, `${tag}-${idx}`, false);
      return performance.now() - started;
    };

    // Structural & identity check on the full 200-row table.
    streamTable(200, "check", true);

    // Warm up JIT, then compare four 50-row tables (200 rows) against one 200-row table, best of three.
    timeTables([50], "warm");
    const smallSamples: number[] = [];
    const bigSamples: number[] = [];
    for (let r = 0; r < 3; r += 1) {
      smallSamples.push(timeTables([50, 50, 50, 50], `s${r}`));
      bigSamples.push(timeTables([200], `b${r}`));
    }
    // Same 200 total rows: O(1) per-row appends stay near 1×; O(N²) rebuilds scale ~4×.
    expect(Math.min(...bigSamples)).toBeLessThan(Math.min(...smallSamples) * 2.5);
  });

  // protects=full-width pipe tables (｜) stream as real <table> rows with incomplete-row holdback and O(1) appends, matching the landed Markdown AST with zero jump (#4046); fails_when=full-width pipe rows render as plain paragraphs while streaming or lose holdback
  it("streams full-width pipe (｜) tables row-by-row with holdback and matches landed HTML (#4046)", () => {
    const dom = new IncrementalDraftDom({
      doc: document,
      mode: "apply",
      wordLookKey: null,
      draftId: "c1:fw-tbl",
      partIndex: 0,
    });
    // Header line alone must stay held back (no flash of raw ｜ pipes).
    dom.append("｜ 港口 ｜ 冬季航次 ｜ 准点率 ｜\n");
    expect(dom.root.querySelector("table")).toBeNull();
    expect(dom.root.textContent).toBe("");

    // Delimiter line completes the table start -> <table> with 1 header row appears immediately.
    dom.append("｜ --- ｜ ---: ｜ ---: ｜\n");
    const table = dom.root.querySelector("table");
    const tbody = dom.root.querySelector("tbody");
    expect(table).not.toBeNull();
    expect(tbody?.querySelectorAll("tr").length).toBe(1);

    // Partial first body row (no trailing newline) is held back.
    dom.append("｜ 北港 ｜");
    expect(tbody?.querySelectorAll("tr").length).toBe(1);
    expect(dom.root.textContent).not.toContain("北港");

    // Completing the row appends <tr> in place on the same <tbody>.
    dom.append(" 212,000 ｜ 96% ｜\n｜ 南港 ｜");
    expect(dom.root.querySelector("table")).toBe(table);
    expect(dom.root.querySelector("tbody")).toBe(tbody);
    expect(tbody?.querySelectorAll("tr").length).toBe(2);
    expect(dom.root.textContent).toContain("北港");
    expect(dom.root.textContent).not.toContain("南港");

    // Second row and following paragraph close the table cleanly.
    dom.append(" 148,500 ｜ 94% ｜\n\n冬季航次保持稳定。\n");
    expect(tbody?.querySelectorAll("tr").length).toBe(3);
    expect(dom.root.lastElementChild?.tagName).toBe("P");
    expect(dom.root.lastElementChild?.textContent).toBe("冬季航次保持稳定。");

    // Borderless full-width pipe table directly after a paragraph also promotes cleanly.
    const borderless = new IncrementalDraftDom({
      doc: document,
      mode: "apply",
      wordLookKey: null,
      draftId: "c1:fw-borderless",
      partIndex: 0,
    });
    const borderlessMd = "摘要如下：\n指标 ｜ 数值\n--- ｜ ---\n一月 ｜ 100\n二月 ｜ 120\n";
    for (const ch of borderlessMd) borderless.append(ch);
    const landed = document.createElement("div");
    for (const block of markdownToBlocks(borderlessMd)) {
      landed.appendChild(renderNodeJson(block, document, null));
    }
    expect(borderless.root.innerHTML).toBe(landed.innerHTML);
  });

  // protects=word-by-word tokens ending in spaces preserve spaces and keep a 100,000-character stream O(delta) (#4046); fails_when=spaces drop between chunks or growing paragraphs re-parse O(N^2)
  it("preserves trailing spaces across chunks and streams 100,000 characters in O(delta) (Cases 2, 16)", () => {
    const unit = "North Harbor seasonal route carried steady traffic across all crossings. ";
    const runStream = (chunks: number, tag: string) => {
      const dom = new IncrementalDraftDom({
        doc: document,
        mode: "apply",
        wordLookKey: null,
        draftId: `c1:big:${tag}`,
        partIndex: 0,
      });
      for (const token of ["The ", "ferry ", "carried ", "212,000."]) {
        dom.append(token);
      }
      if (tag === "check") expect(dom.root.textContent).toBe("The ferry carried 212,000.");
      const pNode = dom.root.querySelector("p");
      const textNode = pNode?.firstChild ?? null;
      for (let i = 0; i < chunks; i += 1) dom.append(unit);
      return { dom, pNode, textNode };
    };

    const checked = runStream(1400, "check");
    expect(checked.pNode).not.toBeNull();
    expect(checked.textNode).not.toBeNull();
    expect(checked.dom.root.textContent?.length).toBeGreaterThan(100_000);
    // Same <p> and Text DOM nodes reused across the entire 100K-char paragraph (fastTailText O(delta) path).
    expect(checked.dom.root.querySelector("p")).toBe(checked.pNode);
    expect(checked.pNode?.firstChild).toBe(checked.textNode);

    const timeStreams = (counts: readonly number[], tag: string) => {
      const started = performance.now();
      for (const [idx, n] of counts.entries()) runStream(n, `${tag}-${idx}`);
      return performance.now() - started;
    };
    // Warm up JIT, then compare four 350-chunk streams (~100k total) against one 1,400-chunk stream, best of three.
    timeStreams([350], "warm");
    const smallSamples: number[] = [];
    const bigSamples: number[] = [];
    for (let r = 0; r < 3; r += 1) {
      smallSamples.push(timeStreams([350, 350, 350, 350], `s${r}`));
      bigSamples.push(timeStreams([1400], `b${r}`));
    }
    // Reusing fastTailText stays well below O(N²) full-paragraph Markdown re-parsing (which scales 20×+).
    expect(Math.min(...bigSamples)).toBeLessThan(Math.min(...smallSamples) * 8);
  });

  // protects=straight-in replacement hides the old paragraph without mutating Yjs, excludes it from selection and copy, preserves its height as min-height, and restores it cleanly on clear; user typing in another paragraph never moves the caret (#4046); fails_when=old paragraph stays visible or copyable, min-height is missing, clear fails to restore it, or typing elsewhere moves caret
  it("hides replaced paragraph in place, excludes it from select/copy, keeps min-height, restores on clear, and preserves caret elsewhere (Cases 3, 11)", () => {
    const doc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p0" },
        content: [{ type: "text", text: "Intro paragraph." }],
      },
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "Old paragraph text that is replaced." }],
      },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [{ type: "text", text: "Following paragraph." }],
      },
    ]);
    const beforeBytes = Y.encodeStateAsUpdate(doc);
    const { editor, host } = mountEditor("mind-edit", doc);

    // Mock the old paragraph's rendered height before replacement hides it.
    const oldP = host.querySelectorAll("p")[1] as HTMLElement | undefined;
    expect(oldP).toBeDefined();
    if (oldP) {
      oldP.getBoundingClientRect = () =>
        ({
          top: 40,
          bottom: 118,
          left: 0,
          right: 680,
          width: 680,
          height: 78,
          x: 0,
          y: 40,
          toJSON: () => ({}),
        }) as DOMRect;
    }

    // Place caret inside the following paragraph (p2).
    const p2CaretPos = editor.state.doc.content.size - 2;
    editor.commands.setTextSelection(p2CaretPos);

    // Phase 1: announcement before first words arrives -> old paragraph stays visible (no blank flash).
    emit({
      kind: "delta",
      draftId: "c1:rw",
      conversationId: "c1",
      mindId: "mind-edit",
      mode: "apply",
      parts: [{ index: 0, anchor: { kind: "replace", blockId: "p1" }, remove: false }],
    });
    expect(host.querySelector(".mind-rewriting-hidden")).toBeNull();
    expect(host.querySelector('[data-testid="streamed-draft"]')).toBeNull();

    // Phase 2: first replacement words arrive -> old paragraph hides, draft takes its place with min-height: 78px.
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

    // Caret in p2 did NOT move on initial delta.
    expect(editor.state.selection.from).toBe(p2CaretPos);
    const hiddenEl = host.querySelector(".mind-rewriting-hidden");
    expect(hiddenEl).not.toBeNull();
    expect(hiddenEl?.getAttribute("aria-hidden")).toBe("true");
    expect(host.querySelector(".mind-rewriting")).toBeNull();
    const widget = host.querySelector<HTMLElement>('[data-testid="streamed-draft"]');
    expect(widget?.textContent).toBe("Replacement ");
    expect(widget?.style.minHeight).toBe("78px");
    // Document and Yjs bytes remain untouched.
    expect(Y.encodeStateAsUpdate(doc)).toEqual(beforeBytes);

    // Select All + copy excludes the hidden old paragraph completely.
    editor.commands.selectAll();
    const copied = editor.view.serializeForClipboard(editor.state.selection.content());
    expect(copied.text).toContain("Intro paragraph.");
    expect(copied.text).toContain("Following paragraph.");
    expect(copied.text).not.toContain("Old paragraph text");
    expect(copied.text).not.toContain("Replacement");

    // User types in p2 while more draft words arrive -> caret stays, edit is preserved.
    editor.commands.setTextSelection(p2CaretPos);
    editor.commands.insertContent(" edited");
    const afterTyping = editor.state.selection.from;
    expect(editor.getText()).toContain("Following paragraph edited.");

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
    expect(editor.state.selection.from).toBe(afterTyping);
    expect(widget?.textContent).toBe("Replacement version.");

    // Stop / clear restores the old paragraph intact and selectable again.
    emit({ kind: "clear", draftId: "c1:rw", mindId: "mind-edit" });
    expect(host.querySelector(".mind-rewriting-hidden")).toBeNull();
    expect(host.querySelector('[data-testid="streamed-draft"]')).toBeNull();
    editor.commands.selectAll();
    const afterClearCopy = editor.view.serializeForClipboard(editor.state.selection.content());
    expect(afterClearCopy.text).toContain("Old paragraph text that is replaced.");
  });

  // protects=straight-in single-paragraph replacement copies empty text on Select All and remove:true keeps the dimmed .mind-rewriting look (#4046); fails_when=copy leaks hidden text in a one-paragraph Note or remove hides the paragraph instead of dimming
  it("copies nothing when the only paragraph is hidden by a straight-in rewrite, and dims remove:true in straight-in mode", () => {
    const doc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "Sole paragraph." }],
      },
    ]);
    const { editor, host } = mountEditor("mind-sole", doc);

    emit({
      kind: "delta",
      draftId: "c1:sole",
      conversationId: "c1",
      mindId: "mind-sole",
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "replace", blockId: "p1" },
          remove: false,
          textDelta: "Fresh sole text.",
        },
      ],
    });
    expect(host.querySelector(".mind-rewriting-hidden")).not.toBeNull();
    expect(
      host
        .querySelector('[data-testid="streamed-draft"]')
        ?.classList.contains("mind-streamed-draft--first"),
    ).toBe(true);
    editor.commands.selectAll();
    const copied = editor.view.serializeForClipboard(editor.state.selection.content());
    expect(copied.text).toBe("");

    emit({ kind: "clear", draftId: "c1:sole", mindId: "mind-sole" });
    expect(host.querySelector(".mind-rewriting-hidden")).toBeNull();

    // Removal in straight-in mode keeps the dimmed .mind-rewriting look with no replacement widget.
    emit({
      kind: "delta",
      draftId: "c1:rm",
      conversationId: "c1",
      mindId: "mind-sole",
      mode: "apply",
      parts: [{ index: 0, anchor: { kind: "replace", blockId: "p1" }, remove: true }],
    });
    expect(host.querySelector(".mind-rewriting")).not.toBeNull();
    expect(host.querySelector(".mind-rewriting-hidden")).toBeNull();
    expect(host.querySelector('[data-testid="streamed-draft"]')).toBeNull();
  });

  // protects=straight-in replacement hides the old paragraph while remove:true dims it, waiting mode uses .proposal-node--delete and .proposal-node--insert.mind-streamed-draft--waiting, and multi-change calls render all parts simultaneously (#4046); fails_when=wrong CSS classes apply, remove renders an empty draft, or multi-change parts collide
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

    // Straight-in Word-look replacement keeps min-height on the single child <p> (preserving Word
    // margin collapsing), moves it to root when multi-block, and preserves height across reconfigure.
    emit({ kind: "clear", draftId: "c1:wl", mindId: "mind-wl" });
    const oldWordP = host.querySelector("p") as HTMLElement | null;
    expect(oldWordP).not.toBeNull();
    if (oldWordP) {
      oldWordP.getBoundingClientRect = () =>
        ({
          top: 0,
          bottom: 64,
          left: 0,
          right: 600,
          width: 600,
          height: 64,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
    }
    emit({
      kind: "delta",
      draftId: "c1:wl-rw",
      conversationId: "c1",
      mindId: "mind-wl",
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "replace", blockId: "p1" },
          remove: false,
          textDelta: "Updated clause.",
        },
      ],
    });
    const wlRoot = host.querySelector<HTMLElement>('[data-testid="streamed-draft"]');
    expect(wlRoot?.classList.contains("mind-streamed-draft--word-look")).toBe(true);
    expect(wlRoot?.style.minHeight).toBe("");
    expect(wlRoot?.querySelector<HTMLElement>("p")?.style.minHeight).toBe("64px");

    // Simulate reconfigure while old paragraph is hidden (rect.height === 0): cached height survives.
    if (oldWordP) {
      oldWordP.getBoundingClientRect = () =>
        ({
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          width: 0,
          height: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
    }
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    const wlRootAfter = host.querySelector<HTMLElement>('[data-testid="streamed-draft"]');
    expect(wlRootAfter?.querySelector<HTMLElement>("p")?.style.minHeight).toBe("64px");

    // Multi-block growth moves min-height onto root and clears child min-height.
    emit({
      kind: "delta",
      draftId: "c1:wl-rw",
      conversationId: "c1",
      mindId: "mind-wl",
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "replace", blockId: "p1" },
          remove: false,
          textDelta: "\n\nSecond replacement paragraph.",
        },
      ],
    });
    expect(wlRootAfter?.style.minHeight).toBe("64px");
    expect(wlRootAfter?.querySelector<HTMLElement>("p")?.style.minHeight).toBe("");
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

  // protects=pausing scroll-follow coalesces tail-in-view checks to rAF and stops reading layout once Go to writing is shown (#1741); fails_when=growth deltas synchronously force layout via getBoundingClientRect while paused
  it("skips synchronous layout reads on draft growth once scroll-follow is paused (#1741)", () => {
    const doc = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Top." }] },
    ]);

    const origRaf = globalThis.requestAnimationFrame;
    const origCancelRaf = globalThis.cancelAnimationFrame;
    const queued = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      queued.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number) => {
      queued.delete(id);
    };
    const flushRaf = () => {
      const batch = [...queued.values()];
      queued.clear();
      for (const cb of batch) cb(performance.now());
    };
    onTestFinished(() => {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancelRaf;
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const scroller = document.createElement("div");
    Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(scroller, "scrollHeight", { value: 1200, configurable: true });
    scroller.scrollTop = 800;
    let scrollerRectReads = 0;
    scroller.getBoundingClientRect = () => {
      scrollerRectReads += 1;
      return {
        top: 0,
        bottom: 400,
        left: 0,
        right: 600,
        width: 600,
        height: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    };
    container.appendChild(scroller);

    const editorHost = document.createElement("div");
    scroller.appendChild(editorHost);
    const editor = new Editor({
      element: editorHost,
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
        StreamedDraft.configure({ mindId: "mind-paused", doc }),
      ],
    });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));

    let showGoTo = false;
    const hookHost = document.createElement("div");
    container.appendChild(hookHost);
    const root = createRoot(hookHost);
    function Probe() {
      const result = useDraftScrollFollow(scroller, "mind-paused");
      useEffect(() => {
        showGoTo = result.showGoToWriting;
      });
      return createElement("div", { "data-show": String(result.showGoToWriting) });
    }
    act(() => {
      root.render(createElement(Probe));
    });
    onTestFinished(() => {
      act(() => root.unmount());
      editor.destroy();
      container.remove();
    });

    act(() => {
      emit({
        kind: "delta",
        draftId: "c1:paused",
        conversationId: "c1",
        mindId: "mind-paused",
        mode: "apply",
        parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Line 1\n" }],
      });
      flushRaf();
      flushRaf();
    });

    const widget = editorHost.querySelector<HTMLElement>('[data-testid="streamed-draft"]');
    expect(widget).not.toBeNull();
    let tailBottom = 350;
    let widgetRectReads = 0;
    if (widget) {
      widget.getBoundingClientRect = () => {
        widgetRectReads += 1;
        return {
          top: tailBottom - 40,
          bottom: tailBottom,
          left: 0,
          right: 500,
          width: 500,
          height: 40,
          x: 0,
          y: tailBottom - 40,
          toJSON: () => ({}),
        } as DOMRect;
      };
    }

    // Scroll slightly off the foot while the draft tail is still visible: follow pauses, button stays hidden.
    act(() => {
      scroller.scrollTop = 700;
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(showGoTo).toBe(false);

    // Ten deltas while the tail moves below the viewport must not read layout synchronously,
    // and must coalesce into a single rAF check that reveals "Go to writing".
    scrollerRectReads = 0;
    widgetRectReads = 0;
    tailBottom = 600;
    act(() => {
      for (let i = 0; i < 10; i += 1) {
        emit({
          kind: "delta",
          draftId: "c1:paused",
          conversationId: "c1",
          mindId: "mind-paused",
          mode: "apply",
          parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: `Chunk ${i}\n` }],
        });
      }
    });
    expect(scrollerRectReads).toBe(0);
    expect(widgetRectReads).toBe(0);

    act(() => {
      flushRaf();
    });
    expect(showGoTo).toBe(true);
    expect(scrollerRectReads).toBe(1);
    expect(widgetRectReads).toBe(1);

    // Once "Go to writing" is already shown, further deltas must read layout zero times.
    scrollerRectReads = 0;
    widgetRectReads = 0;
    act(() => {
      for (let i = 0; i < 20; i += 1) {
        emit({
          kind: "delta",
          draftId: "c1:paused",
          conversationId: "c1",
          mindId: "mind-paused",
          mode: "apply",
          parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: `More ${i}\n` }],
        });
      }
      flushRaf();
    });
    expect(showGoTo).toBe(true);
    expect(scrollerRectReads).toBe(0);
    expect(widgetRectReads).toBe(0);
  });

  // protects=reconciling snapshots and live events never resurrects a cleared draft in a second window and never loses the prefix when a live suffix arrives before its snapshot (#4046); fails_when=a stale snapshot restores a stopped draft or drops the prefix before a live suffix
  it("never lets an older snapshot resurrect a cleared draft or lose a prefix when a live suffix arrives first", async () => {
    const bridge = (
      window as unknown as {
        incarnamind: {
          on: (event: string, listener: (payload: NoteDraftEvent) => void) => () => void;
          noteDrafts: () => Promise<NoteDraftSnapshot[]>;
        };
      }
    ).incarnamind;
    const origOn = bridge.on;
    const origNoteDrafts = bridge.noteDrafts;
    onTestFinished(() => {
      bridge.on = origOn;
      bridge.noteDrafts = origNoteDrafts;
    });

    // Race A: second window requests snapshot while draft exists, Stop sends clear before snapshot resolves.
    const subscribed: { listener: ((payload: NoteDraftEvent) => void) | null } = {
      listener: null,
    };
    let resolveSnapA: (snaps: NoteDraftSnapshot[]) => void = () => {};
    bridge.on = (_event, listener) => {
      subscribed.listener = listener;
      return () => {
        subscribed.listener = null;
      };
    };
    bridge.noteDrafts = () =>
      new Promise<NoteDraftSnapshot[]>((resolve) => {
        resolveSnapA = resolve;
      });

    const docA = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Existing." }] },
    ]);
    const { host: hostA } = mountEditor("mind-race-a", docA);
    installNoteDrafts();

    // Stop clears draft (revision 2) BEFORE older snapshot reply (revision 1) lands.
    subscribed.listener?.({
      kind: "clear",
      draftId: "c1:stopped",
      mindId: "mind-race-a",
      revision: 2,
    });
    resolveSnapA([
      {
        draftId: "c1:stopped",
        conversationId: "c1",
        mindId: "mind-race-a",
        mode: "apply",
        revision: 1,
        parts: [{ index: 0, anchor: { kind: "end" }, remove: false, text: "Old stopped text." }],
      },
    ]);
    await Promise.resolve();
    await Promise.resolve();

    expect(hasNoteDraft("mind-race-a")).toBe(false);
    expect(hostA.querySelector('[data-testid="streamed-draft"]')).toBeNull();

    // Even a late direct snapshot after hydration cannot resurrect the cleared draft.
    applyNoteDraftSnapshot({
      draftId: "c1:stopped",
      conversationId: "c1",
      mindId: "mind-race-a",
      mode: "apply",
      revision: 1,
      parts: [{ index: 0, anchor: { kind: "end" }, remove: false, text: "Stale zombie." }],
    });
    expect(hasNoteDraft("mind-race-a")).toBe(false);

    // Race B: live suffix (revision 2) arrives BEFORE older snapshot (revision 1) resolves -> full "Hello world" renders.
    resetNoteDraftsForTest();
    let resolveSnapB: (snaps: NoteDraftSnapshot[]) => void = () => {};
    bridge.noteDrafts = () =>
      new Promise<NoteDraftSnapshot[]>((resolve) => {
        resolveSnapB = resolve;
      });

    const docB = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Existing." }] },
    ]);
    const { host: hostB } = mountEditor("mind-race-b", docB);
    installNoteDrafts();

    subscribed.listener?.({
      kind: "delta",
      draftId: "c1:suffix",
      conversationId: "c1",
      mindId: "mind-race-b",
      mode: "apply",
      revision: 2,
      parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: " world" }],
    });
    resolveSnapB([
      {
        draftId: "c1:suffix",
        conversationId: "c1",
        mindId: "mind-race-b",
        mode: "apply",
        revision: 1,
        parts: [{ index: 0, anchor: { kind: "end" }, remove: false, text: "Hello" }],
      },
    ]);
    await Promise.resolve();
    await Promise.resolve();

    expect(hostB.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe("Hello world");

    // Direct out-of-order snapshot (revision 1) arriving after live suffix (revision 2) also preserves prefix.
    resetNoteDraftsForTest();
    const docC = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Existing." }] },
    ]);
    const { host: hostC } = mountEditor("mind-race-c", docC);
    handleNoteDraftEvent({
      kind: "delta",
      draftId: "c1:direct",
      conversationId: "c1",
      mindId: "mind-race-c",
      mode: "apply",
      revision: 2,
      parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: " suffix" }],
    });
    applyNoteDraftSnapshot({
      draftId: "c1:direct",
      conversationId: "c1",
      mindId: "mind-race-c",
      mode: "apply",
      revision: 1,
      parts: [{ index: 0, anchor: { kind: "end" }, remove: false, text: "Prefix" }],
    });
    expect(hostC.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe(
      "Prefix suffix",
    );
  });

  // protects=closing a Note before landing resolves the pending landing with no mounted editor and reopening checks for an already-landed request before hydrating (#4046); fails_when=a closed Note retains a stale draft widget on its next opening
  it("resolves a pending landing with no mounted editor and skips already-landed requests before hydrating", () => {
    const doc = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Intro." }] },
    ]);
    const first = mountEditor("mind-closed", doc);

    emit({
      kind: "delta",
      draftId: "c1:closed",
      conversationId: "c1",
      mindId: "mind-closed",
      mode: "apply",
      parts: [
        { index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Landed while closed." },
      ],
    });
    expect(first.host.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe(
      "Landed while closed.",
    );

    // User closes the Note tab (editor unmounts) while the window stays open.
    first.editor.destroy();
    first.host.remove();

    // Draft lands while no editor is mounted for mind-closed, then Yjs commits the request.
    emit({ kind: "landing", draftId: "c1:closed", mindId: "mind-closed", requestId: "req-closed" });
    doc.transact(() => {
      recordProposalRequest(doc, "req-closed", {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-01T00:00:00.000Z",
      });
      const p = new Y.XmlElement("paragraph");
      p.setAttribute("id", "p-closed-landed");
      p.insert(0, [new Y.XmlText("Landed while closed.")]);
      doc.getXmlFragment(MIND_CONTENT_FIELD).push([p]);
    }, "remote-sync");

    // Reopening the Note must NOT show any stale draft widget.
    expect(hasNoteDraft("mind-closed")).toBe(false);
    const second = mountEditor("mind-closed", doc);
    expect(second.host.querySelector('[data-testid="streamed-draft"]')).toBeNull();
    expect(second.editor.getText()).toContain("Landed while closed.");

    // Also verify hydration directly skips a pending landing whose request is already in Yjs.
    emit({
      kind: "delta",
      draftId: "c1:already",
      conversationId: "c1",
      mindId: "mind-already",
      mode: "apply",
      parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Already in Yjs." }],
    });
    const pending = draftsForMind("mind-already")[0];
    expect(pending).toBeDefined();
    if (pending) pending.pendingLandingRequestId = "req-closed";
    const third = mountEditor("mind-already", doc);
    expect(third.host.querySelector('[data-testid="streamed-draft"]')).toBeNull();
    expect(hasNoteDraft("mind-already")).toBe(false);
  });

  // protects=inside a fenced code block a half [cite:... tag is never rendered while a complete [cite:...] tag renders literally to match propose_changes (#4046); fails_when=a half citation fragment appears inside <code> or a complete citation tag inside a fence diverges from the landed write
  it("holds back half citation tags inside fenced code blocks while keeping complete tags literal", () => {
    const dom = new IncrementalDraftDom({
      doc: document,
      mode: "apply",
      wordLookKey: null,
      draftId: "c1:fence-cite",
      partIndex: 0,
    });
    dom.append("```\n[cite:abc");
    expect(dom.root.textContent ?? "").not.toContain("[cite");

    dom.append("]\n");
    expect(dom.root.querySelector("code")?.textContent).toBe("[cite:abc]");

    dom.append("const x = [cite:part");
    expect(dom.root.querySelector("code")?.textContent).toBe("[cite:abc]\nconst x = ");

    dom.append("] + [cite:two");
    expect(dom.root.querySelector("code")?.textContent).toBe(
      "[cite:abc]\nconst x = [cite:part] + ",
    );

    dom.append("]\n```\n");
    expect(dom.root.querySelector("code")?.textContent).toBe(
      "[cite:abc]\nconst x = [cite:part] + [cite:two]",
    );

    // Pin character-for-character equivalence with the write path (`newBlocks`) when `[cite:abc`
    // is followed by a newline inside a fenced code block (a Citation tag cannot contain a newline).
    for (const fenced of [
      "```\n[cite:abc\ncontinuation\n```",
      "```\n[cite:abc\ncontinuation]\n```",
    ]) {
      const streamDom = new IncrementalDraftDom({
        doc: document,
        mode: "apply",
        wordLookKey: null,
        draftId: "c1:fence-nl",
        partIndex: 0,
      });
      const cut = fenced.indexOf("\ncontinuation");
      streamDom.append(fenced.slice(0, cut));
      // Before the newline arrives, the incomplete single-line `[cite:abc` is still held back.
      expect(streamDom.root.textContent ?? "").not.toContain("[cite");
      streamDom.append(fenced.slice(cut));
      const draftCode = streamDom.root.querySelector("code")?.textContent ?? "";

      const written = newBlocks(fenced, "¶end+", {
        cited: () => null,
        notFound: "[not found]",
      });
      const writtenCode = (written.nodes[0]?.content ?? []).map((n) => n.text ?? "").join("");
      expect(draftCode).toBe(writtenCode);
    }
  });

  // protects=scroll-follow engages only when the User was at the Note foot when writing began and never re-engages once the User scrolls away (#4046); fails_when=streaming a visible mid-Note paragraph moves scrollTop or scrolling back near writing re-enables auto-scroll
  it("follows only if the User was at the foot when writing began, and never again once they scroll away", () => {
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(performance.now());
      return 1;
    };
    onTestFinished(() => {
      globalThis.requestAnimationFrame = origRaf;
    });

    function mountScrollTest(
      mindId: string,
      initialScrollTop: number,
      widgetContentBottom: number,
    ) {
      const doc = makeDoc([
        { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "One." }] },
        { type: "paragraph", attrs: { id: "p2" }, content: [{ type: "text", text: "Two." }] },
      ]);
      const container = document.createElement("div");
      document.body.appendChild(container);
      const scroller = document.createElement("div");
      let currentScrollHeight = 1200;
      Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
      Object.defineProperty(scroller, "scrollHeight", {
        get: () => currentScrollHeight,
        configurable: true,
      });
      scroller.scrollTop = initialScrollTop;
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

      let widgetBottom = widgetContentBottom;
      const origCreateElement = document.createElement.bind(document);
      const patchedCreateElement = ((tag: string, options?: ElementCreationOptions) => {
        const el = origCreateElement(tag, options);
        if (tag === "div") {
          const origGetRect = el.getBoundingClientRect.bind(el);
          el.getBoundingClientRect = () => {
            if (el.getAttribute("data-testid") === "streamed-draft") {
              const bottom = widgetBottom - scroller.scrollTop;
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
            }
            return origGetRect();
          };
        }
        return el;
      }) as typeof document.createElement;
      document.createElement = patchedCreateElement;

      const hookHost = document.createElement("div");
      container.appendChild(hookHost);
      const root = createRoot(hookHost);
      function Probe() {
        const result = useDraftScrollFollow(scroller, mindId);
        return createElement("div", { "data-show": String(result.showGoToWriting) });
      }
      act(() => {
        root.render(createElement(Probe));
      });
      onTestFinished(() => {
        if (document.createElement === patchedCreateElement) {
          document.createElement = origCreateElement;
        }
        act(() => root.unmount());
        editor.destroy();
        container.remove();
      });

      return {
        scroller,
        restoreCreateElement() {
          if (document.createElement === patchedCreateElement) {
            document.createElement = origCreateElement;
          }
        },
        setHeights(scrollHeight: number, nextWidgetBottom: number) {
          currentScrollHeight = scrollHeight;
          widgetBottom = nextWidgetBottom;
        },
      };
    }

    // 1. User scrolled to middle (scrollTop 400, not at foot 800) with ¶2 visible in viewport (bottom=580 -> viewport y=180).
    const mid = mountScrollTest("mind-mid", 400, 580);
    act(() => {
      emit({
        kind: "delta",
        draftId: "c1:mid",
        conversationId: "c1",
        mindId: "mind-mid",
        mode: "apply",
        parts: [
          {
            index: 0,
            anchor: { kind: "replace", blockId: "p2" },
            remove: false,
            textDelta: "First words",
          },
        ],
      });
    });
    act(() => {
      emit({
        kind: "delta",
        draftId: "c1:mid",
        conversationId: "c1",
        mindId: "mind-mid",
        mode: "apply",
        parts: [
          {
            index: 0,
            anchor: { kind: "replace", blockId: "p2" },
            remove: false,
            textDelta: " more words",
          },
        ],
      });
    });
    mid.restoreCreateElement();
    // Must NOT have scrolled away from 400!
    expect(mid.scroller.scrollTop).toBe(400);

    // 2. User started at foot (scrollTop 800), scrolled away (scrollTop 100), then scrolled back near writing (scrollTop 780):
    //    auto-follow must stay permanently off for this draft!
    const away = mountScrollTest("mind-away", 800, 1180);
    act(() => {
      emit({
        kind: "delta",
        draftId: "c1:away",
        conversationId: "c1",
        mindId: "mind-away",
        mode: "apply",
        parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Line 1\n" }],
      });
    });
    // User scrolls away to top.
    act(() => {
      away.scroller.scrollTop = 100;
      away.scroller.dispatchEvent(new Event("scroll"));
    });
    // User scrolls back down so the writing tail is visible in view (scrollTop 780, still not auto-following).
    act(() => {
      away.scroller.scrollTop = 780;
      away.scroller.dispatchEvent(new Event("scroll"));
    });
    // Draft grows further down -> scrollTop MUST stay at 780 (never follow again once scrolled away).
    away.setHeights(1500, 1480);
    act(() => {
      emit({
        kind: "delta",
        draftId: "c1:away",
        conversationId: "c1",
        mindId: "mind-away",
        mode: "apply",
        parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Line 2\n" }],
      });
    });
    away.restoreCreateElement();
    expect(away.scroller.scrollTop).toBe(780);
  });
});

describe("Short Citation handles in a streamed Note draft (#4153)", () => {
  const draftOf = (draftId: string) =>
    new IncrementalDraftDom({
      doc: document,
      mode: "apply",
      wordLookKey: null,
      draftId,
      partIndex: 0,
    });

  const htmlOf = (markdown: string) => {
    const host = document.createElement("div");
    for (const block of markdownToBlocks(markdown)) {
      host.appendChild(renderNodeJson(block, document, null));
    }
    return host.innerHTML;
  };

  const note = (lines: string[]) => `${lines.join("\n")}\n\nEnd of the brief.\n\n`;

  // protects=no complete or partial [:P.Sxx] handle or list of them shows in a heading, paragraph, list item, quote or table cell while an AI program writes (#4153); fails_when=raw handle text appears at any point of the stream, or the finished draft differs from the text without its handles
  it("never shows a handle in a stream arriving one character at a time", () => {
    const written = note([
      "## Crossings [:81.2qq]",
      "",
      "Ferries carried 212,000 [:81.2qq]. Evenings held [:7.2ka, .3bd] and mornings [:7.2ka, 8.1rc][cite:abcd2345].",
      "",
      "- Winter sailings rose [:81.3ab]",
      "- [:81.4cd] Spring sailings fell",
      "",
      "> Quoted from the log [:81.5ef].",
      "",
      "| Terminal | Sailings [:81.2qq] |",
      "| --- | --- |",
      "| North Harbor [:81.2qq] | 212,000 [:81.3ab, .4cd] |",
      "| [:81.5ef] | 96% [cite:wxyz2345] |",
    ]);
    const expected = note([
      "## Crossings",
      "",
      "Ferries carried 212,000. Evenings held and mornings.",
      "",
      "- Winter sailings rose",
      "- Spring sailings fell",
      "",
      "> Quoted from the log.",
      "",
      "| Terminal | Sailings |",
      "| --- | --- |",
      "| North Harbor | 212,000 |",
      "| | 96% |",
    ]);
    const dom = draftOf("c1:handles");
    let soFar = "";
    for (const char of written) {
      dom.append(char);
      soFar += char;
      expect(dom.root.textContent, soFar).not.toMatch(/\[[:c]/);
    }
    expect(dom.root.innerHTML).toBe(htmlOf(expected));
  });

  // protects=a half-typed handle or handle list at the open end is held back (#4153); fails_when=a fragment such as [:12. shows while it is typed
  it("holds back every half-typed handle at the open end", () => {
    for (const half of [
      "[",
      "[:",
      "[:1",
      "[:12",
      "[:12.",
      "[:12.3",
      "[:12.3a",
      "[:12.3ab",
      "[:12.3ab,",
      "[:12.3ab, .",
      "[:12.3ab, .13b",
      "[:12.3ab, 8.1rc",
    ]) {
      expect(stripStreamedCitations(`Ferries sailed ${half}`, true), half).toBe("Ferries sailed");
    }
  });

  // protects=a slipped handle, which the write strips and reports, doesn't flash either (#4153); fails_when=a malformed [:…] handle shows in the draft
  it("hides slipped handles, as the finished write does", () => {
    expect(stripStreamedCitations("One [:1.2] two [:12ab] three [:1.2KA].", false)).toBe(
      "One two three.",
    );
  });

  // protects=text that only looks like a handle stays on screen (#4153); fails_when=[1], [:)], a time such as [:30] or other brackets are hidden
  it("leaves text that only looks similar", () => {
    for (const text of [
      "See [1].",
      "Smile [:) now",
      "Doors close at [:30].",
      "The [:alpha:] class",
      "Slice a[:n] here",
      "Item [3.14a] noted",
    ]) {
      expect(stripStreamedCitations(text, false), text).toBe(text);
      expect(stripStreamedCitations(text, true), text).toBe(text);
    }
    for (const unfinished of ["See [1", "Smile [:)", "Slice a[:n"]) {
      expect(stripStreamedCitations(unfinished, true), unfinished).toBe(unfinished);
    }
  });

  // protects=a tag left unclosed on one line holds back nothing on the lines after it (#4153); fails_when=lines written after an unclosed [:3 or [cite: stay hidden while the list streams, or the cut-off tag differs from what lands
  it("holds nothing back past a line break", () => {
    const itemsOf = (written: string) => {
      const dom = draftOf("c1:handle-lines");
      dom.append(written);
      return [...dom.root.querySelectorAll("li")].map((each) => each.textContent);
    };
    const later = "\n- South Pier followed\n- West Quay was last";
    expect(itemsOf(`- Ratio [:3${later}`)).toEqual([
      "Ratio [:3",
      "South Pier followed",
      "West Quay was last",
    ]);
    expect(itemsOf(`- Ratio [cite:abc${later}`)).toEqual([
      "Ratio",
      "South Pier followed",
      "West Quay was last",
    ]);
  });

  // protects=inside code a complete handle among other code stays literal and only a half-typed one is held back, while standalone wrapped handles are hidden in the draft as the write resolves them (#4153, #4383); fails_when=code loses a handle among other code, shows half of one, or flashes standalone wrapped handles or a lone trailing backtick
  it("keeps handles in code literal and holds back only a half-typed one", () => {
    const dom = draftOf("c1:handle-code");
    dom.append("Write `x = [:1.2ka]` after it.\n\n```\nx = [:81.2");
    expect(dom.root.querySelector("p code")?.textContent).toBe("x = [:1.2ka]");
    const code = () => dom.root.querySelector(".code-block code")?.textContent;
    expect(code()).toBe("x = ");

    dom.append("qq]");
    expect(code()).toBe("x = [:81.2qq]");

    dom.append(" + y[:3");
    expect(code()).toBe("x = [:81.2qq] + y");

    dom.append("]\n[:12.");
    expect(code()).toBe("x = [:81.2qq] + y[:3]");

    dom.append("3ab]\n```\n");
    expect(code()).toBe("x = [:81.2qq] + y[:3]\n[:12.3ab]");
  });

  // protects=wrapped standalone handles, wrapped lists, and wrapped passage quote tags do not flash as inline code while a Note draft streams, and half-typed wrapped handles never leave a lone backtick (#4383); fails_when=backtick-wrapped handles or a stray trailing backtick appear in streamed draft text
  it("strips wrapped handles, lists, and quote tags and holds back half-typed wrapped handles without a lone backtick (#4383)", () => {
    expect(stripStreamedCitations("Ferries sailed `[:1.2ka]`.", false)).toBe("Ferries sailed.");
    expect(stripStreamedCitations("Ferries sailed `[:1.2ka, 1.3ab]`.", false)).toBe(
      "Ferries sailed.",
    );
    expect(stripStreamedCitations("Ferries sailed `[cite:p-1: exact quote]`.", false)).toBe(
      "Ferries sailed.",
    );
    expect(stripStreamedCitations("Ferries sailed `[cite:abc12345]`.", false)).toBe(
      "Ferries sailed.",
    );
    expect(stripStreamedCitations("Ferries sailed `[:1.2", true)).toBe("Ferries sailed");
    expect(stripStreamedCitations("Ferries sailed `[:1.2ka]", true)).toBe("Ferries sailed");
    expect(stripStreamedCitations("Code `a[:1]` and `[:1.2ka] + x` stay.", false)).toBe(
      "Code `a[:1]` and `[:1.2ka] + x` stay.",
    );
  });

  // protects=a checklist an AI writes shows its boxes while it streams, as the editor draws it once landed (#3602); fails_when=the items show as bullets or as “[ ]” until the write lands
  it("draws a checklist with its boxes while it streams (#3602)", () => {
    const dom = new IncrementalDraftDom({
      doc: document,
      mode: "apply",
      wordLookKey: null,
      draftId: "c1:tasks",
      partIndex: 0,
    });
    for (const part of ["- [", "x] Send the rota\n- [ ", "] Book the ", "room"]) dom.append(part);
    const items = [...dom.root.querySelectorAll("li")];
    expect(items.map((each) => each.getAttribute("data-checked"))).toEqual(["true", "false"]);
    expect(items.map((each) => each.querySelector("label > input")?.getAttribute("type"))).toEqual([
      "checkbox",
      "checkbox",
    ]);
    expect(items.map((each) => each.querySelector("div")?.textContent)).toEqual([
      "Send the rota",
      "Book the room",
    ]);
  });

  // protects=StreamedDraft toggles data-streamed-draft on .mind-editor and .mind-editor-frame while a draft widget is active so styles.css needs no :has() on the editor frame (#1741); fails_when=data-streamed-draft is missing while streaming or sticks after drop/destroy
  it("toggles data-streamed-draft on .mind-editor and .mind-editor-frame while a draft widget is mounted (#1741)", () => {
    const frame = document.createElement("div");
    frame.className = "mind-editor-frame";
    const host = document.createElement("div");
    frame.appendChild(host);
    document.body.appendChild(frame);
    const doc = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Intro." }] },
    ]);
    const editor = new Editor({
      element: host,
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
        StreamedDraft.configure({ mindId: "mind-attr", doc }),
      ],
    });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    onTestFinished(() => {
      if (!editor.isDestroyed) editor.destroy();
      frame.remove();
    });

    expect(editor.view.dom.dataset.streamedDraft).toBeUndefined();
    expect(frame.dataset.streamedDraft).toBeUndefined();

    emit({
      kind: "delta",
      draftId: "c1:attr",
      conversationId: "c1",
      mindId: "mind-attr",
      mode: "apply",
      parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "Draft line." }],
    });
    expect(editor.view.dom.dataset.streamedDraft).toBe("true");
    expect(frame.dataset.streamedDraft).toBe("true");

    emit({
      kind: "clear",
      draftId: "c1:attr",
      mindId: "mind-attr",
    });
    expect(editor.view.dom.dataset.streamedDraft).toBeUndefined();
    expect(frame.dataset.streamedDraft).toBeUndefined();
  });

  // protects=#4893: a full-text replacement on an existing streamed draft part resets the rendered widget cleanly so earlier words (spacing shifts or mid-stream Settings name changes) update in place without losing words
  it("replaces an existing draft part in place when an incoming delta carries full text (#4893)", () => {
    const doc = makeDoc([
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: "Notes" }] },
    ]);
    const { host } = mountEditor("mind-replace-text", doc);

    emit({
      kind: "delta",
      draftId: "c1:name",
      conversationId: "c1",
      mindId: "mind-replace-text",
      mode: "apply",
      parts: [{ index: 0, anchor: { kind: "end" }, remove: false, textDelta: "由**" }],
    });
    expect(host.querySelector('[data-testid="streamed-draft"]')?.textContent).toContain("由");

    emit({
      kind: "delta",
      draftId: "c1:name",
      conversationId: "c1",
      mindId: "mind-replace-text",
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "end" },
          remove: false,
          text: "由 **Dana** 负责草稿",
        },
      ],
    });
    expect(host.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe(
      "由 Dana 负责草稿",
    );

    emit({
      kind: "delta",
      draftId: "c1:name",
      conversationId: "c1",
      mindId: "mind-replace-text",
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "end" },
          remove: false,
          text: "由 **Morgan** 负责草稿",
        },
      ],
    });
    expect(host.querySelector('[data-testid="streamed-draft"]')?.textContent).toBe(
      "由 Morgan 负责草稿",
    );
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Editor, type Extensions } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { DOMParser } from "linkedom";
import { act, createElement as reactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import { createElement } from "../../src/core/answers/blocks";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  FOOTNOTE_NODE,
  MIND_CONTENT_FIELD,
  MIND_FIGURE_RUNS_FIELD,
  PICTURE_NODE,
  type RetainedFigureAnalysis,
} from "../../src/core/api";
import {
  BlockCommands,
  contextFlag,
  setContextFlag,
} from "../../src/renderer/src/editor/blockCommands";
import { CitationNumbers } from "../../src/renderer/src/editor/citationNumbers";
import { CopyCitations } from "../../src/renderer/src/editor/copyCitations";
import { wordFootnoteHtml } from "../../src/renderer/src/editor/copyNotes";
import { FigureEvidence } from "../../src/renderer/src/editor/figureEvidence";
import { findFootnote, footnoteText } from "../../src/renderer/src/editor/footnoteSchema";
import { insertBlock } from "../../src/renderer/src/editor/insertBlock";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { Pictures } from "../../src/renderer/src/editor/pictures";
import { noteSlashItems } from "../../src/renderer/src/editor/slashItems";
import { emptyTable, TableKeys } from "../../src/renderer/src/editor/tableCommands";
import { TitleLine } from "../../src/renderer/src/editor/titleLine";
import { UndoBoundaries } from "../../src/renderer/src/editor/undoBoundaries";
import { WordPaste } from "../../src/renderer/src/editor/wordPaste";
import type { PreparedPicture } from "../../src/renderer/src/pictureFile";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { figureRunsFor, installFigureRuns } from "../../src/shared/figureRuns";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { meetingSummaryExtensions } from "../../src/shared/meetingSummaryContent";
import { installDom } from "../helpers/clipboard";
import { typeText } from "../helpers/editor";

const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const fieldReport = readFileSync(
  join(__dirname, "../fixtures/formats/word-clipboard-field-report.html"),
  "utf8",
);

const preparePictureMock = vi.hoisted(() =>
  vi.fn(
    async (): Promise<PreparedPicture> => ({
      picture: { src: PIXEL, width: 120, height: 80 },
    }),
  ),
);

vi.mock("../../src/renderer/src/core", () => ({
  core: new Proxy({}, { get: () => () => () => undefined }),
  files: { decodePicture: vi.fn(async () => null) },
}));

vi.mock("../../src/renderer/src/pictureFile", () => ({
  isHeicPicture: () => false,
  preparePicture: preparePictureMock,
}));

beforeEach(() => {
  installDom();
  Object.defineProperty(document, "getSelection", {
    configurable: true,
    value: () => ({ isCollapsed: true, rangeCount: 0, focusNode: null, anchorNode: null }),
  });
  vi.stubGlobal("DOMParser", DOMParser);
  preparePictureMock.mockReset();
  preparePictureMock.mockResolvedValue({
    picture: { src: PIXEL, width: 120, height: 80 },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function createNoteEditor(
  initial: Parameters<typeof createElement>[0][] = [{ type: "paragraph" }],
  extra: Extensions = [],
): { doc: Y.Doc; editor: Editor } {
  const doc = new Y.Doc();
  doc.getXmlFragment(MIND_CONTENT_FIELD).push(initial.map(createElement));
  const editor = new Editor({
    element: document.createElement("div"),
    editorProps: { handleScrollToSelection: () => true },
    extensions: [
      ...noteExtensions(),
      Pictures,
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      TitleLine,
      UndoBoundaries,
      WordPaste,
      BlockCommands,
      TableKeys,
      ...extra,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => {
    if (!editor.isDestroyed) editor.destroy();
    doc.destroy();
  });
  return { doc, editor };
}

function pasteClipboard(
  editor: Editor,
  { html = "", text = "", files = [] }: { html?: string; text?: string; files?: File[] },
): void {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (type: string) => (type === "text/html" ? html : type === "text/plain" ? text : ""),
      files,
      items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
    },
  });
  editor.view.dispatchEvent(event);
}

function dropClipboard(
  editor: Editor,
  { html = "", text = "", files = [] }: { html?: string; text?: string; files?: File[] },
): void {
  const event = new window.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clientX", { value: 0 });
  Object.defineProperty(event, "clientY", { value: 0 });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      getData: (type: string) => (type === "text/html" ? html : type === "text/plain" ? text : ""),
      files,
      items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
    },
  });
  // linkedom has no layout geometry; resolve the drop to the current caret.
  const at = editor.state.selection.to;
  const origPosAtCoords = editor.view.posAtCoords.bind(editor.view);
  editor.view.posAtCoords = () => ({ pos: at, inside: -1 });
  try {
    editor.view.dispatchEvent(event);
  } finally {
    editor.view.posAtCoords = origPosAtCoords;
  }
}

function cutSelection(editor: Editor): void {
  const event = new window.Event("cut", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      clearData: () => {},
      setData: () => {},
    },
  });
  editor.view.dispatchEvent(event);
}

function pictureCount(editor: Editor): number {
  let count = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name === PICTURE_NODE) count++;
    return true;
  });
  return count;
}

describe("paste, drop and image paste stand as their own Undo steps", () => {
  // protects=typing a list and pasting Word HTML within the Yjs capture window keeps the typed list on one Undo and restores the paste on Redo; fails_when=Undo removes both the typed list and the pasted HTML together
  test.each([
    {
      language: "English",
      typed: "Review the timetable",
      html: fieldReport,
      pastedNeedle: "Reject gaps longer than a month.",
    },
    {
      language: "Chinese",
      typed: "核对渡轮时刻表",
      html: "<p>北部河口防波堤加高 40 厘米后，预期年损失减半。</p>",
      pastedNeedle: "预期年损失减半",
    },
  ])(
    "typing a bullet list then pasting Word HTML within the capture window undoes only the paste ($language)",
    ({ typed, html, pastedNeedle }) => {
      const { editor } = createNoteEditor();
      editor.commands.setTextSelection(1);

      typeText(editor, `- ${typed}`);
      expect(editor.state.doc.firstChild?.type.name).toBe("bulletList");
      expect(editor.getText()).toContain(typed);

      pasteClipboard(editor, { html, text: pastedNeedle });
      expect(editor.getText()).toContain(pastedNeedle);
      expect(editor.getText()).toContain(typed);

      expect(editor.commands.undo()).toBe(true);
      expect(editor.getText()).not.toContain(pastedNeedle);
      expect(editor.getText()).toContain(typed);
      expect(editor.state.doc.firstChild?.type.name).toBe("bulletList");

      expect(editor.commands.redo()).toBe(true);
      expect(editor.getText()).toContain(pastedNeedle);
      expect(editor.getText()).toContain(typed);
    },
  );

  test("typing immediately after a paste starts a new Undo step rather than merging into the paste", () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Before ");
    pasteClipboard(editor, { text: "Pasted" });
    typeText(editor, " After");
    expect(editor.getText()).toBe("Before Pasted After");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Before Pasted");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Before ");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Before Pasted");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Before Pasted After");
  });

  test("pasting a URL onto selected text or a plain-text numbered list within the window is its own Undo step", () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "See link");
    editor.commands.setTextSelection({ from: 5, to: 9 });
    pasteClipboard(editor, { text: "https://example.com" });
    expect(editor.isActive("link")).toBe(true);

    expect(editor.commands.undo()).toBe(true);
    expect(editor.isActive("link")).toBe(false);
    expect(editor.getText()).toBe("See link");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.isActive("link")).toBe(true);

    // Plain-text numbered list handled by @tiptap/extension-list's handlePaste.
    const listEditor = createNoteEditor().editor;
    listEditor.commands.setTextSelection(1);
    typeText(listEditor, "Plan:");
    listEditor.commands.splitBlock();
    pasteClipboard(listEditor, { text: "1. First\n2. Second" });
    expect(listEditor.getText()).toContain("First");
    expect(listEditor.getText()).toContain("Second");

    expect(listEditor.commands.undo()).toBe(true);
    expect(listEditor.getText()).not.toContain("First");
    expect(listEditor.getText()).toContain("Plan:");

    expect(listEditor.commands.redo()).toBe(true);
    expect(listEditor.getText()).toContain("First");
  });

  test("pasting multi-line Word HTML over an empty title undoes back to the empty title in one step", () => {
    const { editor } = createNoteEditor([{ type: "heading", attrs: { level: 1 } }]);
    editor.commands.setTextSelection(1);

    pasteClipboard(editor, { html: fieldReport, text: "Field Report: Northern Estuary" });
    expect(editor.getText()).toContain("Reject gaps longer than a month.");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("");
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.firstChild?.type.name).toBe("heading");
    expect(editor.state.doc.firstChild?.attrs.level).toBe(1);

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toContain("Reject gaps longer than a month.");
  });

  test("dropping text within the capture window undoes only the drop, and Redo restores it", () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Harbour draft ");
    dropClipboard(editor, { text: "dropped phrase" });
    expect(editor.getText()).toContain("Harbour draft");
    expect(editor.getText()).toContain("dropped phrase");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Harbour draft ");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toContain("dropped phrase");
  });

  test("cutting selected text within the capture window undoes only the cut", () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Harbour draft");
    editor.commands.setTextSelection({ from: 9, to: 14 });
    cutSelection(editor);
    expect(editor.getText()).toBe("Harbour ");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Harbour draft");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Harbour ");
  });

  test("pasting an image within the capture window undoes only the image, and Redo restores it", async () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Harbour survey notes");
    const png = new File([new Uint8Array([137, 80, 78, 71])], "map.png", { type: "image/png" });
    pasteClipboard(editor, { files: [png] });

    await vi.waitFor(() => expect(pictureCount(editor)).toBe(1));
    expect(editor.getText()).toContain("Harbour survey notes");

    editor.view.dispatch(editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)));
    typeText(editor, "Caption line");
    expect(editor.getText()).toContain("Caption line");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain("Caption line");
    expect(pictureCount(editor)).toBe(1);

    expect(editor.commands.undo()).toBe(true);
    expect(pictureCount(editor)).toBe(0);
    expect(editor.getText()).toContain("Harbour survey notes");

    expect(editor.commands.redo()).toBe(true);
    expect(pictureCount(editor)).toBe(1);
    expect(editor.getText()).toContain("Harbour survey notes");
  });

  test("typing while a pasted image prepares keeps the typing grouped and the image separate", async () => {
    const pending = Promise.withResolvers<PreparedPicture>();
    preparePictureMock.mockImplementationOnce(() => pending.promise);
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    const png = new File([new Uint8Array([137, 80, 78, 71])], "map.png", { type: "image/png" });
    pasteClipboard(editor, { files: [png] });
    typeText(editor, "Early.");
    expect(editor.getText()).toBe("Early.");

    pending.resolve({ picture: { src: PIXEL, width: 120, height: 80 } });
    await vi.waitFor(() => expect(pictureCount(editor)).toBe(1));

    expect(editor.commands.undo()).toBe(true);
    expect(pictureCount(editor)).toBe(0);
    expect(editor.getText()).toBe("Early.");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("");
  });

  test("dropping an image within the capture window undoes only the image, and Redo restores it", async () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Harbour survey notes");
    const png = new File([new Uint8Array([137, 80, 78, 71])], "map.png", { type: "image/png" });
    dropClipboard(editor, { files: [png] });

    await vi.waitFor(() => expect(pictureCount(editor)).toBe(1));
    expect(editor.getText()).toContain("Harbour survey notes");

    expect(editor.commands.undo()).toBe(true);
    expect(pictureCount(editor)).toBe(0);
    expect(editor.getText()).toContain("Harbour survey notes");

    expect(editor.commands.redo()).toBe(true);
    expect(pictureCount(editor)).toBe(1);
    expect(editor.getText()).toContain("Harbour survey notes");
  });

  test("pasting a calculated figure isolates both pre- and post-paste typing", () => {
    const run: RetainedFigureAnalysis = {
      id: "run-1",
      title: "Total",
      language: "python",
      code: "result('total', 10)",
      inputs: [],
      versions: null,
      codeSha256: "a".repeat(64),
      ranAt: "2026-10-27T00:00:00.000Z",
      values: [{ kind: "figure", name: "total", label: "Total", unit: null, value: 10 }],
    };
    const sourceDoc = new Y.Doc();
    sourceDoc.transact(() => {
      sourceDoc.getXmlFragment(MIND_CONTENT_FIELD).push([
        createElement({
          type: "paragraph",
          content: [
            calculatedFigureNode(
              {
                label: "Total",
                formula: "",
                inputs: [],
                value: 10,
                unit: { kind: "plain" },
                approximate: false,
                shown: "10",
                show: { language: "en", as: "number", decimals: 0, scale: null },
                literals: [],
                engine: FORMULA_VERSION,
                written: null,
                analysis: { analysis: 1, result: "total" },
              },
              "figure-1",
              "run-1",
            ),
          ],
        }),
      ]);
      installFigureRuns(sourceDoc, [run]);
    });
    const source = new Editor({
      element: document.createElement("div"),
      editorProps: { handleScrollToSelection: () => true },
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: sourceDoc, field: MIND_CONTENT_FIELD }),
        CopyCitations.configure({ figureRuns: (selected) => figureRunsFor(sourceDoc, selected) }),
      ],
    });
    source.view.updateState(source.state.reconfigure({ plugins: source.extensionManager.plugins }));
    onTestFinished(() => {
      if (!source.isDestroyed) source.destroy();
      sourceDoc.destroy();
    });
    source.commands.setNodeSelection(1);
    const html = wordFootnoteHtml(
      source.view.serializeForClipboard(source.state.selection.content()).dom.innerHTML,
    );

    const targetDoc = new Y.Doc();
    targetDoc.getXmlFragment(MIND_CONTENT_FIELD).push([createElement({ type: "paragraph" })]);
    const target = new Editor({
      element: document.createElement("div"),
      editorProps: { handleScrollToSelection: () => true },
      extensions: [
        ...noteExtensions(),
        Collaboration.configure({ document: targetDoc, field: MIND_CONTENT_FIELD }),
        FigureEvidence.configure({ doc: targetDoc }),
        UndoBoundaries,
      ],
    });
    target.view.updateState(target.state.reconfigure({ plugins: target.extensionManager.plugins }));
    onTestFinished(() => {
      if (!target.isDestroyed) target.destroy();
      targetDoc.destroy();
    });
    target.commands.setTextSelection(1);

    typeText(target, "Total: ");
    pasteClipboard(target, { html, text: "10" });
    typeText(target, " ships");

    expect(targetDoc.getMap(MIND_FIGURE_RUNS_FIELD).size).toBeGreaterThan(0);
    expect(target.getText()).toContain(" ships");

    expect(target.commands.undo()).toBe(true);
    expect(target.getText()).not.toContain(" ships");
    expect(targetDoc.getMap(MIND_FIGURE_RUNS_FIELD).size).toBeGreaterThan(0);

    expect(target.commands.undo()).toBe(true);
    expect(targetDoc.getMap(MIND_FIGURE_RUNS_FIELD).size).toBe(0);
    expect(target.getText()).toBe("Total: ");

    expect(target.commands.redo()).toBe(true);
    expect(targetDoc.getMap(MIND_FIGURE_RUNS_FIELD).size).toBeGreaterThan(0);
  });

  test("editing an Answer block in a Note uses the same paste Undo rule", () => {
    const { editor } = createNoteEditor([
      { type: "paragraph", content: [{ type: "text", text: "Question" }] },
      {
        type: ANSWER_BLOCK,
        attrs: { id: "answer-1", questionId: "q-1", status: "done" },
        content: [{ type: "paragraph", content: [{ type: "text", text: "Base answer. " }] }],
      },
    ]);
    editor.view.dispatch(editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)));

    typeText(editor, "Added note ");
    pasteClipboard(editor, { text: "pasted detail" });
    expect(editor.getText()).toContain("Added note pasted detail");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toContain("Added note ");
    expect(editor.getText()).not.toContain("pasted detail");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toContain("Added note pasted detail");
  });

  test("BlockCommands deleteBlock and setContextFlag stand apart from typing before them", () => {
    const { editor } = createNoteEditor([
      {
        type: "paragraph",
        attrs: { [BLOCK_ID_ATTRIBUTE]: "p-1" },
        content: [{ type: "text", text: "First" }],
      },
      {
        type: "paragraph",
        attrs: { [BLOCK_ID_ATTRIBUTE]: "p-2" },
        content: [{ type: "text", text: "Second" }],
      },
    ]);
    editor.commands.setTextSelection(6);
    typeText(editor, " line");
    setContextFlag(editor, "p-1", false);
    expect(contextFlag(editor, "p-1")).toBe(false);

    expect(editor.commands.undo()).toBe(true);
    expect(contextFlag(editor, "p-1")).toBe(true);
    expect(editor.getText()).toContain("First line");

    editor.commands.deleteBlock(0);
    expect(editor.getText()).not.toContain("First line");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toContain("First line");
  });

  test("Meeting summary editor (ProseMirror history) uses the same paste Undo rule", () => {
    const editor = new Editor({
      element: document.createElement("div"),
      editorProps: { handleScrollToSelection: () => true },
      extensions: [...meetingSummaryExtensions(), UndoBoundaries],
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    onTestFinished(() => {
      if (!editor.isDestroyed) editor.destroy();
    });
    editor.commands.setTextSelection(1);

    typeText(editor, "Summary ");
    pasteClipboard(editor, { text: "pasted point" });
    typeText(editor, " end");
    expect(editor.getText()).toBe("Summary pasted point end");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Summary pasted point");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Summary ");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Summary pasted point");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Summary pasted point end");
  });

  test("normal typing within the capture window still groups into one Undo step", () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Harbour notes");
    expect(editor.getText()).toBe("Harbour notes");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("");
  });

  // protects=typing a title, sentence, inserting /table, typing Crossing, Tab, Riders, and pressing Undo removes only Riders while keeping Crossing, the table, the sentence and the title (and further Undos step back through Crossing, the table, and earlier lines); fails_when=one Undo wipes the table, sentence and title together
  test("typing title, sentence, /table, Crossing, Tab, Riders undoes cell by cell and keeps the table and text", () => {
    const { editor } = createNoteEditor([{ type: "heading", attrs: { level: 1 } }]);
    editor.commands.setTextSelection(1);

    const pressKey = (key: string, mods: Partial<KeyboardEvent> = {}) => {
      const event = {
        type: "keydown",
        key,
        keyCode: key === "Enter" ? 13 : key === "Tab" ? 9 : key.toUpperCase().charCodeAt(0),
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        preventDefault() {},
        getModifierState: () => false,
        ...mods,
      };
      editor.state.plugins.some((plugin) =>
        plugin.props.handleKeyDown?.call(plugin, editor.view, event as never),
      );
    };

    const insertTable = (range: { from: number; to: number }) => {
      const pos = insertBlock(editor, range, emptyTable());
      if (pos !== null) {
        editor.commands.setTextSelection(
          TextSelection.near(editor.state.doc.resolve(pos + 1)).from,
        );
      }
    };

    typeText(editor, "十月渡轮运行简报");
    pressKey("Enter");
    typeText(editor, "The north quay holds 42 boats and the south quay holds 19 boats.");
    pressKey("Enter");
    const slashStart = editor.state.selection.from;
    typeText(editor, "/table");
    const slashEnd = editor.state.selection.to;
    insertTable({ from: slashStart, to: slashEnd });

    typeText(editor, "Crossing");
    pressKey("Tab");
    typeText(editor, "Riders");

    expect(editor.getText()).toContain("十月渡轮运行简报");
    expect(editor.getText()).toContain("The north quay holds 42 boats");
    expect(editor.getText()).toContain("Crossing");
    expect(editor.getText()).toContain("Riders");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain("Riders");
    expect(editor.getText()).toContain("Crossing");
    expect(editor.getText()).toContain("The north quay holds 42 boats");
    expect(editor.getText()).toContain("十月渡轮运行简报");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toContain("Riders");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain("Riders");
    expect(editor.getText()).toContain("Crossing");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain("Crossing");
    let tables = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === "table") tables++;
      return true;
    });
    expect(tables).toBe(1);
    expect(editor.getText()).toContain("The north quay holds 42 boats");
    expect(editor.getText()).toContain("十月渡轮运行简报");

    expect(editor.commands.undo()).toBe(true);
    tables = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === "table") tables++;
      return true;
    });
    expect(tables).toBe(0);
    expect(editor.getText()).toContain("The north quay holds 42 boats");
    expect(editor.getText()).toContain("十月渡轮运行简报");
  });

  test("pressing Tab in the last cell of a table separates adding a row from cell typing", () => {
    const { editor } = createNoteEditor([{ type: "paragraph" }]);
    editor.commands.setTextSelection(1);
    const pos = insertBlock(editor, { from: 1, to: 1 }, emptyTable());
    if (pos === null) throw new Error("Failed to insert table.");
    editor.commands.setTextSelection(TextSelection.near(editor.state.doc.resolve(pos + 1)).from);

    const pressTab = () => {
      const event = {
        type: "keydown",
        key: "Tab",
        keyCode: 9,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        preventDefault() {},
        getModifierState: () => false,
      };
      editor.state.plugins.some((plugin) =>
        plugin.props.handleKeyDown?.call(plugin, editor.view, event as never),
      );
    };

    for (let i = 0; i < 8; i++) pressTab();
    typeText(editor, "Last");
    pressTab();
    typeText(editor, "New");

    const rowCount = () => {
      let rows = 0;
      editor.state.doc.descendants((node) => {
        if (node.type.name === "tableRow") rows++;
        return true;
      });
      return rows;
    };
    expect(rowCount()).toBe(4);
    expect(editor.getText()).toContain("Last");
    expect(editor.getText()).toContain("New");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain("New");
    expect(rowCount()).toBe(4);
    expect(editor.getText()).toContain("Last");

    expect(editor.commands.undo()).toBe(true);
    expect(rowCount()).toBe(3);
    expect(editor.getText()).toContain("Last");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain("Last");
  });

  test("moving the cursor to another paragraph or pressing a formatting shortcut starts a new Undo step", () => {
    const { editor } = createNoteEditor([
      { type: "paragraph", content: [{ type: "text", text: "First" }] },
      { type: "paragraph", content: [{ type: "text", text: "Second" }] },
    ]);
    editor.commands.setTextSelection(6);
    typeText(editor, " edit");

    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    typeText(editor, " edit");
    expect(editor.getText()).toContain("First edit");
    expect(editor.getText()).toContain("Second edit");

    const mac = typeof navigator !== "undefined" && /Mac|iP(hone|[oa]d)/.test(navigator.platform);
    const headingEvent = {
      type: "keydown",
      key: "2",
      keyCode: 50,
      ctrlKey: !mac,
      metaKey: mac,
      shiftKey: false,
      altKey: true,
      isComposing: false,
      preventDefault() {},
      getModifierState: () => false,
    };
    editor.state.plugins.some((plugin) =>
      plugin.props.handleKeyDown?.call(plugin, editor.view, headingEvent as never),
    );
    expect(editor.isActive("heading", { level: 2 })).toBe(true);
    typeText(editor, " more");
    expect(editor.getText()).toContain("Second edit more");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain(" more");
    expect(editor.isActive("heading", { level: 2 })).toBe(true);

    expect(editor.commands.undo()).toBe(true);
    expect(editor.isActive("heading")).toBe(false);
    expect(editor.getText()).toContain("Second edit");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain("Second edit");
    expect(editor.getText()).toContain("First edit");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).not.toContain("First edit");
    expect(editor.getText()).toContain("First");
  });

  test("a pinyin composition paused past 500 ms stays one Undo step from compositionstart to compositionend", async () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    editor.view.dom.dispatchEvent(new window.Event("compositionstart", { bubbles: true }));
    editor.view.dispatch(editor.state.tr.insertText("chao", 1, 1).setMeta("composition", 1));
    expect(editor.getText()).toBe("chao");

    await new Promise((resolve) => setTimeout(resolve, 650));

    editor.view.dispatch(editor.state.tr.insertText("chaoxi", 1, 5).setMeta("composition", 1));
    editor.view.dispatch(editor.state.tr.insertText("潮汐", 1, 7).setMeta("composition", 1));
    editor.view.dom.dispatchEvent(new window.Event("compositionend", { bubbles: true }));
    expect(editor.getText()).toBe("潮汐");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("潮汐");
  });

  test("a fast keyboard cut arriving as native deleteByCut without uiEvent undoes only the cut", () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Draft");
    expect(editor.getText()).toBe("Draft");

    const beforeInput = new window.Event("beforeinput", { bubbles: true, cancelable: true });
    Object.defineProperty(beforeInput, "inputType", { value: "deleteByCut" });
    editor.view.dom.dispatchEvent(beforeInput);
    // Chromium's native deleteByCut reaches ProseMirror via DOMObserver with no uiEvent.
    editor.view.dispatch(editor.state.tr.delete(5, 6));
    expect(editor.getText()).toBe("Draf");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Draft");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Draf");
  });

  test("toggling bold at a collapsed caret separates the newly styled typing into its own Undo step", () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Plain ");
    const mac = typeof navigator !== "undefined" && /Mac|iP(hone|[oa]d)/.test(navigator.platform);
    const boldEvent = {
      type: "keydown",
      key: "b",
      keyCode: 66,
      ctrlKey: !mac,
      metaKey: mac,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      preventDefault() {},
      getModifierState: () => false,
    };
    editor.state.plugins.some((plugin) =>
      plugin.props.handleKeyDown?.call(plugin, editor.view, boldEvent as never),
    );
    typeText(editor, "bold");
    expect(editor.getText()).toBe("Plain bold");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Plain ");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Plain bold");
  });

  test("moving the cursor inside a Footnote editor separates typing into distinct Note Undo steps", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { FootnoteText } = await import("../../src/renderer/src/editor/FootnoteText");
    const { editor } = createNoteEditor(
      [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Tides" },
            {
              type: FOOTNOTE_NODE,
              attrs: { [BLOCK_ID_ATTRIBUTE]: "fn-1" },
              content: [{ type: "text", text: "Moon tide" }],
            },
          ],
        },
      ],
      [CitationNumbers],
    );
    const readFootnote = () => {
      const found = findFootnote(editor.state.doc, "fn-1");
      if (!found) throw new Error("Footnote fn-1 missing.");
      return footnoteText(found.node);
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    onTestFinished(async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    });

    await act(async () => {
      root.render(
        reactElement(FootnoteText, {
          mind: editor,
          id: "fn-1",
          label: "Footnote 1",
          placeholder: "Write footnote",
          variant: "popover",
          citationView: null,
          onLeave: () => undefined,
        }),
      );
    });

    const box = host.querySelector('[data-testid="footnote-text"]') as
      | (HTMLElement & { editor?: Editor })
      | null;
    const fnEditor = box?.editor;
    if (!fnEditor) throw new Error("FootnoteText editor did not mount.");

    await act(async () => {
      fnEditor.commands.setTextSelection(fnEditor.state.doc.content.size);
      typeText(fnEditor, "s");
    });
    expect(readFootnote()).toBe("Moon tides");

    await act(async () => {
      fnEditor.commands.setTextSelection(fnEditor.state.doc.content.size - 1);
      typeText(fnEditor, "!");
    });
    expect(readFootnote()).toBe("Moon tide!s");

    await act(async () => {
      expect(editor.commands.undo()).toBe(true);
    });
    expect(readFootnote()).toBe("Moon tides");

    await act(async () => {
      expect(editor.commands.undo()).toBe(true);
    });
    expect(readFootnote()).toBe("Moon tide");

    await act(async () => {
      fnEditor.commands.setTextSelection(fnEditor.state.doc.content.size);
      typeText(fnEditor, "s");
      const leftEvent = {
        type: "keydown",
        key: "ArrowLeft",
        keyCode: 37,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        preventDefault() {},
        getModifierState: () => false,
      };
      fnEditor.state.plugins.some((plugin) =>
        plugin.props.handleKeyDown?.call(plugin, fnEditor.view, leftEvent as never),
      );
      const pos = fnEditor.state.doc.content.size - 1;
      fnEditor.view.dispatch(fnEditor.state.tr.insertText("!", pos, pos));
    });
    expect(readFootnote()).toBe("Moon tide!s");

    await act(async () => {
      expect(editor.commands.undo()).toBe(true);
    });
    expect(readFootnote()).toBe("Moon tides");
  });

  test("/footnote deletes its query and inserts the footnote marker in one Undo step", () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Body ");
    const slashStart = editor.state.selection.from;
    typeText(editor, "/footnote");
    const slashEnd = editor.state.selection.to;

    const footnoteItem = noteSlashItems.find((item) => item.id === "footnote");
    if (!footnoteItem) throw new Error("Missing /footnote slash item.");
    footnoteItem.run(editor, { from: slashStart, to: slashEnd });

    const countFootnotes = () => {
      let count = 0;
      editor.state.doc.descendants((node) => {
        if (node.type.name === FOOTNOTE_NODE) count++;
        return true;
      });
      return count;
    };
    expect(countFootnotes()).toBe(1);
    expect(editor.getText()).not.toContain("/footnote");

    expect(editor.commands.undo()).toBe(true);
    expect(countFootnotes()).toBe(0);
    expect(editor.getText()).toBe("Body /footnote");
  });

  test("a cancelled pinyin composition leaves the Undo and Redo stacks unchanged", async () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Draft");
    expect(editor.getText()).toBe("Draft");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("");

    editor.view.dom.dispatchEvent(new window.Event("compositionstart", { bubbles: true }));
    editor.view.dispatch(editor.state.tr.insertText("chao", 1, 1).setMeta("composition", 1));
    await new Promise((resolve) => setTimeout(resolve, 650));
    editor.view.dispatch(editor.state.tr.insertText("chaoxi", 1, 5).setMeta("composition", 1));
    editor.view.dispatch(editor.state.tr.delete(1, 7).setMeta("composition", 1));
    editor.view.dom.dispatchEvent(new window.Event("compositionend", { bubbles: true }));
    expect(editor.getText()).toBe("");

    expect(editor.commands.undo()).toBe(false);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Draft");
  });

  test("a pinyin composition immediately after typing stands as its own Undo step", async () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Harbour ");
    const start = editor.state.selection.from;
    editor.view.dom.dispatchEvent(new window.Event("compositionstart", { bubbles: true }));
    editor.view.dispatch(
      editor.state.tr.insertText("chao", start, start).setMeta("composition", 1),
    );
    await new Promise((resolve) => setTimeout(resolve, 650));
    editor.view.dispatch(
      editor.state.tr.insertText("chaoxi", start, start + 4).setMeta("composition", 1),
    );
    editor.view.dispatch(
      editor.state.tr.insertText("潮汐", start, start + 6).setMeta("composition", 1),
    );
    editor.view.dom.dispatchEvent(new window.Event("compositionend", { bubbles: true }));
    expect(editor.getText()).toBe("Harbour 潮汐");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Harbour ");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Harbour ");

    expect(editor.commands.redo()).toBe(true);
    expect(editor.getText()).toBe("Harbour 潮汐");
  });

  test("/picture removes its query and inserts the picked picture in one Undo and Redo step", async () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Tide ");
    const slashStart = editor.state.selection.from;
    typeText(editor, "/picture");
    const slashEnd = editor.state.selection.to;

    const pictureItem = noteSlashItems.find((item) => item.id === "picture");
    if (!pictureItem) throw new Error("Missing /picture slash item.");
    pictureItem.run(editor, { from: slashStart, to: slashEnd });

    const input = document.body.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (!input) throw new Error("File picker input was not opened.");
    const png = new File([new Uint8Array([137, 80, 78, 71])], "tide.png", { type: "image/png" });
    Object.defineProperty(input, "files", { configurable: true, value: [png] });
    input.dispatchEvent(new window.Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(pictureCount(editor)).toBe(1));
    expect(editor.getText().trim()).toBe("Tide");

    expect(editor.commands.undo()).toBe(true);
    expect(pictureCount(editor)).toBe(0);
    expect(editor.getText()).toBe("Tide /picture");

    expect(editor.commands.redo()).toBe(true);
    expect(pictureCount(editor)).toBe(1);
    expect(editor.getText().trim()).toBe("Tide");
  });

  test("an arrow key that does not move the caret does not split typing", () => {
    const { editor } = createNoteEditor([
      { type: "paragraph", content: [{ type: "text", text: "Tail" }] },
    ]);
    vi.spyOn(editor.view, "endOfTextblock").mockReturnValue(true);

    const pressNav = (key: string, keyCode: number) => {
      const event = {
        type: "keydown",
        key,
        keyCode,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        preventDefault() {},
        getModifierState: () => false,
      };
      editor.state.plugins.some((plugin) =>
        plugin.props.handleKeyDown?.call(plugin, editor.view, event as never),
      );
    };

    editor.commands.setTextSelection(1);
    editor.view.dispatch(editor.state.tr.delete(1, 2));
    pressNav("ArrowLeft", 37);
    pressNav("ArrowUp", 38);
    typeText(editor, "S");
    expect(editor.getText()).toBe("Sail");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Tail");

    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    typeText(editor, "Draft");
    pressNav("ArrowRight", 39);
    typeText(editor, "!");
    expect(editor.getText()).toBe("TailDraft!");

    expect(editor.commands.undo()).toBe(true);
    expect(editor.getText()).toBe("Tail");
  });

  test("/picture places the caret in the paragraph below the picture at the end of the Note", async () => {
    const { editor } = createNoteEditor();
    editor.commands.setTextSelection(1);

    typeText(editor, "Tide ");
    const slashStart = editor.state.selection.from;
    typeText(editor, "/picture");
    const slashEnd = editor.state.selection.to;

    const pictureItem = noteSlashItems.find((item) => item.id === "picture");
    if (!pictureItem) throw new Error("Missing /picture slash item.");
    pictureItem.run(editor, { from: slashStart, to: slashEnd });

    const input = document.body.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (!input) throw new Error("File picker input was not opened.");
    const png = new File([new Uint8Array([137, 80, 78, 71])], "tide.png", { type: "image/png" });
    Object.defineProperty(input, "files", { configurable: true, value: [png] });
    input.dispatchEvent(new window.Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(pictureCount(editor)).toBe(1));

    typeText(editor, "Caption");
    expect(editor.state.doc.child(0).textContent).toBe("Tide ");
    expect(editor.state.doc.child(1).type.name).toBe(PICTURE_NODE);
    expect(editor.state.doc.child(2).textContent).toBe("Caption");
  });
});

/**
 * Full-pipeline headless Note editor harness for the copy, paste, cut and drag walk.
 * Uses synthetic ClipboardEvent / DataTransfer only — never touches the system clipboard.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD, PICTURE_NODE, type RetainedFigureAnalysis } from "../../src/core/api";
import { BlockCommands, stopUndoCapturing } from "../../src/renderer/src/editor/blockCommands";
import { CopyCitations } from "../../src/renderer/src/editor/copyCitations";
import { FigureEvidence } from "../../src/renderer/src/editor/figureEvidence";
import { MarkdownPaste } from "../../src/renderer/src/editor/markdownPaste";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { PagePaste } from "../../src/renderer/src/editor/pagePaste";
import { Pictures } from "../../src/renderer/src/editor/pictures";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { TableKeys } from "../../src/renderer/src/editor/tableCommands";
import { TitleLine } from "../../src/renderer/src/editor/titleLine";
import { SmartTypography } from "../../src/renderer/src/editor/typography";
import { WordPaste } from "../../src/renderer/src/editor/wordPaste";
import { figureRunsFor, installFigureRuns } from "../../src/shared/figureRuns";
import { withProposalUndo } from "../../src/shared/proposalUndo";

function makeDomDocument(): Document {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "implementation", {
    value: { createHTMLDocument: makeDomDocument },
  });
  return page as unknown as Document;
}

class BrowserDOMParser {
  parseFromString(html: string, type: DOMParserSupportedType) {
    return new DOMParser().parseFromString(
      /<body\b/i.test(html) ? html : `<!doctype html><html><body>${html}</body></html>`,
      type as "text/html",
    );
  }
}

export function installWalkDom(): void {
  const dom = makeDomDocument();
  Object.assign(globalThis, {
    window: dom.defaultView,
    document: dom,
    DOMParser: BrowserDOMParser,
    MutationObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    getComputedStyle: () => ({
      fontStyle: "",
      fontWeight: "",
      fontSize: "",
      fontFamily: "",
      letterSpacing: "",
      textTransform: "",
      getPropertyValue: () => "",
    }),
  });
}

export interface SyntheticClipboard {
  getData(type: string): string;
  setData(type: string, value: string): void;
  clearData(): void;
  setDragImage(): void;
  readonly files: File[];
  readonly items: { kind: string; type: string; getAsFile(): File | null }[];
  readonly types: string[];
  snapshot(): Record<string, string>;
}

export function syntheticClipboard(
  initial: Record<string, string> = {},
  files: File[] = [],
): SyntheticClipboard {
  const parts = new Map(Object.entries(initial));
  return {
    getData: (type: string) => parts.get(type) ?? "",
    setData: (type: string, value: string) => {
      parts.set(type, value);
    },
    clearData: () => parts.clear(),
    setDragImage: () => {},
    files,
    items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
    get types() {
      return [...parts.keys()];
    },
    snapshot: () => Object.fromEntries(parts),
  };
}

export interface WalkNote {
  doc: Y.Doc;
  editor: Editor;
  history: Y.UndoManager;
  mindId: string;
  folderId: string | null;
  destroy(): void;
}

export function openWalkNote({
  content,
  ydoc,
  mindId = crypto.randomUUID(),
  folderId = null,
  runs = [],
  underWall = () => false,
}: {
  content?: JSONContent;
  ydoc?: Y.Doc;
  mindId?: string;
  folderId?: string | null;
  runs?: RetainedFigureAnalysis[];
  underWall?: () => boolean;
} = {}): WalkNote {
  const doc = ydoc ?? new Y.Doc();
  if (runs.length > 0) {
    installFigureRuns(doc, runs);
  }
  const element = document.createElement("div");
  const editor = new Editor({
    element,
    enableCoreExtensions: { clipboardTextSerializer: false },
    editorProps: { handleScrollToSelection: () => true },
    extensions: [
      ...noteExtensions({ underWall }),
      Pictures,
      CopyCitations.configure({
        figureRuns: (selected) => figureRunsFor(doc, selected),
        folderId: () => folderId,
        mindId: () => mindId,
      }),
      Collaboration.configure({
        document: doc,
        field: MIND_CONTENT_FIELD,
      }),
      FigureEvidence.configure({ doc }),
      TitleLine,
      WordPaste,
      PagePaste,
      MarkdownPaste,
      SmartTypography,
      BlockCommands,
      TableKeys,
      ProposalReview.configure({
        translate: (key) => key,
        asked: () => false,
      }),
    ],
  });
  if (content) {
    editor.commands.setContent(content);
  }
  const boundHistory = yUndoPluginKey.getState(editor.state)?.undoManager;
  if (!boundHistory) throw new Error("Collaboration UndoManager missing");
  withProposalUndo(boundHistory);
  boundHistory.clear();
  stopUndoCapturing(editor.state);
  return {
    doc,
    editor,
    history: boundHistory,
    mindId,
    folderId,
    destroy: () => {
      editor.destroy();
      doc.destroy();
    },
  };
}

/** Simulates closing and reopening the app: encodes Yjs state, loads into a fresh Y.Doc + Editor. */
export function reloadWalkNote(note: WalkNote, runs: RetainedFigureAnalysis[] = []): WalkNote {
  const bytes = Y.encodeStateAsUpdate(note.doc);
  const freshDoc = new Y.Doc();
  Y.applyUpdate(freshDoc, bytes);
  return openWalkNote({
    ydoc: freshDoc,
    mindId: note.mindId,
    folderId: note.folderId,
    runs,
  });
}

export function dispatchClipboard(
  editor: Editor,
  type: "copy" | "cut" | "paste" | "dragstart" | "drop",
  data: SyntheticClipboard,
  coords: { x: number; y: number } = { x: 1, y: 1 },
): void {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  const prop = type === "dragstart" || type === "drop" ? "dataTransfer" : "clipboardData";
  Object.defineProperties(event, {
    [prop]: { value: data },
    clientX: { value: coords.x },
    clientY: { value: coords.y },
  });
  editor.view.dom.dispatchEvent(event);
}

/** Canonical doc JSON with random per-paste UUIDs stripped so persistence and round-trips compare cleanly. */
export function stripIds(json: unknown): unknown {
  if (Array.isArray(json)) return json.map(stripIds);
  if (json && typeof json === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(json as Record<string, unknown>)) {
      if (key === "id" || key === "citationId") continue;
      out[key] = stripIds(value);
    }
    return out;
  }
  return json;
}

/** All text in a ProseMirror doc in document order, separating blocks with spaces. */
export function docVisibleText(doc: ProseMirrorNode): string {
  const parts: string[] = [];
  doc.descendants((node) => {
    if (node.isText && node.text) parts.push(node.text);
    else if (node.type.name === "hardBreak") parts.push("\n");
    else if (node.isTextblock && parts.length > 0) parts.push(" ");
    return true;
  });
  return parts.join("").replace(/\s+/g, " ").trim();
}

export function countNodes(doc: ProseMirrorNode, typeName: string): number {
  let count = 0;
  doc.descendants((node) => {
    if (node.type.name === typeName) count += 1;
    return true;
  });
  return count;
}

export function tableDimensions(
  doc: ProseMirrorNode,
): { rows: number; cols: number; hasMerged: boolean }[] {
  const out: { rows: number; cols: number; hasMerged: boolean }[] = [];
  doc.descendants((node) => {
    if (node.type.name === "table") {
      const map = TableMap.get(node);
      let hasMerged = false;
      node.descendants((cell) => {
        if (cell.type.name === "tableCell" || cell.type.name === "tableHeader") {
          if ((Number(cell.attrs.colspan) || 1) > 1 || (Number(cell.attrs.rowspan) || 1) > 1) {
            hasMerged = true;
          }
          return false;
        }
        return true;
      });
      out.push({ rows: map.height, cols: map.width, hasMerged });
      return false;
    }
    return true;
  });
  return out;
}

export function hasNestedList(doc: ProseMirrorNode): boolean {
  let found = false;
  const walk = (node: ProseMirrorNode, depth: number) => {
    const isList =
      node.type.name === "bulletList" ||
      node.type.name === "orderedList" ||
      node.type.name === "taskList";
    const nextDepth = isList ? depth + 1 : depth;
    if (nextDepth >= 2) found = true;
    node.forEach((child) => {
      walk(child, nextDepth);
    });
  };
  walk(doc, 0);
  return found;
}

export function setCellRangeSelection(
  editor: Editor,
  fromCellIndex: number,
  toCellIndex: number,
): boolean {
  const cells: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
      cells.push(pos);
      return false;
    }
    return true;
  });
  const a = cells[fromCellIndex];
  const b = cells[toCellIndex];
  if (a === undefined || b === undefined) return false;
  const sel = CellSelection.create(editor.state.doc, a, b);
  editor.view.dispatch(editor.state.tr.setSelection(sel));
  return true;
}

export function findTextPos(
  doc: ProseMirrorNode,
  needle: string,
): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.isText && node.text) {
      const idx = node.text.indexOf(needle);
      if (idx >= 0) {
        found = { from: pos + idx, to: pos + idx + needle.length };
        return false;
      }
    }
    return true;
  });
  return found;
}

export function placeCaretAt(editor: Editor, pos: number): void {
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
}

export function hasPictures(doc: ProseMirrorNode): number {
  return countNodes(doc, PICTURE_NODE);
}

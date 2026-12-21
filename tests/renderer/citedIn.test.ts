/**
 * Focusing a cited Block in a Note (#345): inline Citations across tabs, leaf atom chart Blocks
 * in single-tab and multi-tab Notes, and disambiguating duplicated Notes that share a blockId.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { CHART_NODE, CITATION_NODE, NOTE_TAB_NODE } from "../../src/core/api";
import type { MindEditorHost } from "../../src/renderer/src/editor/mindEditorHost";
import { NoteKeymap, noteHolding } from "../../src/renderer/src/editor/noteKeymap";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { NoteTabs, noteTabsOf, openNoteTab } from "../../src/renderer/src/editor/noteTabs";
import {
  acquireTabEditor,
  holdMountedTabEditor,
  resetTabEditors,
} from "../../src/renderer/src/tabEditors";
import { stubEditorDom } from "../helpers/editorDom";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, listCitedIn: async () => [] },
  files: {},
}));

const { focusCitationInBlock } = await import("../../src/renderer/src/citedIn");

const mounted: { editor: Editor; pane: HTMLElement }[] = [];

beforeEach(() => {
  stubEditorDom();
});
afterEach(() => {
  while (mounted.length > 0) {
    const next = mounted.pop();
    next?.editor.destroy();
    next?.pane.remove();
  }
  vi.unstubAllGlobals();
});

function chartBlock(id: string, documentId: string): JSONContent {
  return {
    type: CHART_NODE,
    attrs: {
      id,
      kind: "bar",
      title: "Rent",
      drawn: null,
      source: { kind: "figures" },
      data: {
        labelHeading: "Year",
        series: ["Monthly"],
        rows: [
          {
            label: "2026",
            values: [
              {
                shown: "1,200",
                value: 1200,
                unit: { kind: "plain" },
                scale: 1,
                citation: {
                  documentId,
                  documentName: "Rates.pdf",
                  passageId: "p-1",
                  contentHash: "h",
                  pageFrom: 1,
                  pageTo: 1,
                  location: null,
                  quote: "1,200",
                  check: "found",
                  checkReason: null,
                },
                from: { kind: "text", line: 0 },
              },
            ],
          },
        ],
        cutFrom: null,
        cutRows: [],
      },
    },
  };
}

function mountEditor(content: JSONContent[], mindId = "mind-1"): Editor {
  const pane = document.createElement("div");
  pane.setAttribute("data-mind-id", mindId);
  const host = document.createElement("div");
  pane.appendChild(host);
  document.body.appendChild(pane);
  const editor = new Editor({
    element: host,
    extensions: [...noteExtensions(), NoteTabs, NoteKeymap],
    content: { type: "doc", content },
  });
  mounted.push({ editor, pane });
  return editor;
}

describe("focusCitationInBlock and noteHolding", () => {
  test("selects a leaf chart block in a single-tab Note instead of landing in the next paragraph", () => {
    const editor = mountEditor([
      chartBlock("chart-1", "rates"),
      { type: "paragraph", attrs: { id: "p-after" }, content: [{ type: "text", text: "After" }] },
    ]);

    expect(focusCitationInBlock(editor, "chart-1", "rates")).toBe(true);
    const { selection } = editor.state;
    expect(selection).toBeInstanceOf(NodeSelection);
    expect((selection as NodeSelection).node.type.name).toBe(CHART_NODE);
    expect((selection as NodeSelection).node.attrs.id).toBe("chart-1");
  });

  test("keeps Tab 1 open and selects its chart block instead of crossing into Tab 2", () => {
    const editor = mountEditor([
      { type: NOTE_TAB_NODE, attrs: { id: "tab-1", title: "Tab 1" } },
      chartBlock("chart-1", "rates"),
      { type: NOTE_TAB_NODE, attrs: { id: "tab-2", title: "Tab 2" } },
      { type: "paragraph", attrs: { id: "p-tab2" }, content: [{ type: "text", text: "Tab 2" }] },
    ]);
    openNoteTab(editor, 1);
    expect(noteTabsOf(editor.state).open).toBe(1);

    expect(focusCitationInBlock(editor, "chart-1", "rates")).toBe(true);
    expect(noteTabsOf(editor.state).open).toBe(0);
    const { selection } = editor.state;
    expect(selection).toBeInstanceOf(NodeSelection);
    expect((selection as NodeSelection).node.type.name).toBe(CHART_NODE);
    expect((selection as NodeSelection).node.attrs.id).toBe("chart-1");
  });

  test("opens Tab 2 and selects an inline Citation there", () => {
    const editor = mountEditor([
      { type: NOTE_TAB_NODE, attrs: { id: "tab-1", title: "Tab 1" } },
      { type: "paragraph", attrs: { id: "p-tab1" }, content: [{ type: "text", text: "Tab 1" }] },
      { type: NOTE_TAB_NODE, attrs: { id: "tab-2", title: "Tab 2" } },
      {
        type: "paragraph",
        attrs: { id: "p-tab2" },
        content: [
          { type: "text", text: "Rent " },
          {
            type: CITATION_NODE,
            attrs: {
              documentId: "lease",
              documentName: "Lease.pdf",
              passageId: "p-1",
              contentHash: "h",
              pageFrom: 1,
              pageTo: 1,
              location: null,
              quote: "1,200",
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    expect(noteTabsOf(editor.state).open).toBe(0);

    expect(focusCitationInBlock(editor, "p-tab2", "lease")).toBe(true);
    expect(noteTabsOf(editor.state).open).toBe(1);
    const { selection } = editor.state;
    expect(selection).toBeInstanceOf(NodeSelection);
    expect((selection as NodeSelection).node.type.name).toBe(CITATION_NODE);
    expect((selection as NodeSelection).node.attrs.documentId).toBe("lease");
  });

  test("noteHolding picks the matching mindId when duplicated Notes share a blockId", async () => {
    const shared: JSONContent[] = [
      { type: "paragraph", attrs: { id: "shared-block" }, content: [{ type: "text", text: "Hi" }] },
    ];
    const original = mountEditor(shared, "mind-original");
    const copy = mountEditor(shared, "mind-copy");

    await vi.waitFor(() => {
      expect(noteHolding("shared-block", "mind-original")).toBe(original);
      expect(noteHolding("shared-block", "mind-copy")).toBe(copy);
    });
  });

  test("noteHolding ignores a hidden kept tab editor until it mounts again", async () => {
    const editor = mountEditor(
      [{ type: "paragraph", attrs: { id: "kept-block" }, content: [{ type: "text", text: "Hi" }] }],
      "mind-kept",
    );
    await vi.waitFor(() => {
      expect(noteHolding("kept-block", "mind-kept")).toBe(editor);
    });
    const doc = new Y.Doc();
    try {
      acquireTabEditor("tab-kept", "mind-kept", { doc, readOnly: false, history: null }, () => ({
        editor,
        host: {} as MindEditorHost,
      }));
      expect(noteHolding("kept-block", "mind-kept")).toBeNull();
      const releasePassive = holdMountedTabEditor("tab-kept", "mind-kept", editor, false);
      expect(noteHolding("kept-block", "mind-kept")).toBeNull();
      const releaseLayout = holdMountedTabEditor("tab-kept", "mind-kept", editor, true);
      expect(noteHolding("kept-block", "mind-kept")).toBe(editor);
      releaseLayout();
      expect(noteHolding("kept-block", "mind-kept")).toBeNull();
      releasePassive();
    } finally {
      resetTabEditors();
      doc.destroy();
    }
  });
});

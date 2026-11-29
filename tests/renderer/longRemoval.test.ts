import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { type NamedChange, namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { AppliedEditLine, appliedLineIn } from "../../src/renderer/src/editor/appliedEditLine";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { optionsWith, REQUEST } from "../helpers/agentChanges";

const MIND = "long-note";

vi.mock("../../src/renderer/src/core", () => ({
  core: { recordAiUse: async () => undefined, saveCheckpoint: async () => undefined },
  files: {},
}));
vi.mock("../../src/renderer/src/editWithAi", () => ({ speak: () => undefined }));
vi.mock("../../src/renderer/src/mindCopies", () => ({
  EDIT_FROM_CORE: Symbol("edit-from-core"),
  FROM_CORE: Symbol("from-core"),
}));
vi.mock("../../src/renderer/src/store", () => {
  const state = {
    minds: [{ id: "long-note", title: "Interviews", folderId: null }],
    documents: [],
    reportError: (error: unknown) => {
      throw error;
    },
  };
  return {
    useAppStore: Object.assign((select: (value: typeof state) => unknown) => select(state), {
      getState: () => state,
    }),
    allExamples: () => [],
  };
});

let editor: Editor | null = null;
let doc: Y.Doc | null = null;

beforeEach(() => {
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.assign(document, { getSelection: () => null });
  const window = document.defaultView;
  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(callback, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
  })) {
    vi.stubGlobal(name, value);
  }
});

afterEach(() => {
  editor?.destroy();
  editor = null;
  doc?.destroy();
  doc = null;
  vi.unstubAllGlobals();
});

let blockIds = 0;
const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id: `p${++blockIds}` },
  content: [{ type: "text", text }],
});
const heading = (text: string): JSONContent => ({
  type: "heading",
  attrs: { id: `h${++blockIds}`, level: 2 },
  content: [{ type: "text", text }],
});
const list = (items: string[]): JSONContent => ({
  type: "bulletList",
  attrs: { id: `l${++blockIds}` },
  content: items.map((each) => ({ type: "listItem", content: [paragraph(each)] })),
});
const sentence = (who: string, n: number) =>
  `${who} said thing number ${n} about the ordering kiosk pilot, at some length and with detail.`;

function longNote(): Editor {
  const people = ["Mara", "Ilya", "Sofia", "Tomas"];
  const content: JSONContent[] = [heading("Kiosk pilot interviews"), paragraph("Four people.")];
  for (const who of people) {
    content.push(heading(who), list([1, 2, 3, 4].map((n) => sentence(who, n))));
  }
  content.push(heading("Disagreements"), list([sentence("All", 1), sentence("All", 2)]));
  const source = new Editor({
    element: null,
    extensions: noteExtensions(),
    content: { type: "doc", content },
  });
  doc = new Y.Doc();
  prosemirrorToYXmlFragment(source.state.doc, doc.getXmlFragment(MIND_CONTENT_FIELD));
  source.destroy();
  editor = new Editor({
    element: document.createElement("div"),
    editorProps: { handleScrollToSelection: () => true },
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview,
      AppliedEditLine.configure({ translate: (key) => key, undoKeys: () => "" }),
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  return editor;
}

// protects=a request that takes out every item of four lists, one change each, applies in the window with its line placed where each list stood and no warning (#3917); fails_when=the window warns "can't place Block" for each item and the line leaves them uncounted
test("a request that removes most of a long Note applies with no warning", async () => {
  const { applyArrived } = await import("../../src/renderer/src/appliedEdits");
  const shown = longNote();
  const ydoc = doc as Y.Doc;
  const blocks = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
  const note = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
  const lists = note.paragraphs
    .map((each, index) => ({ each, index }))
    .filter(({ each }) => each.text.includes("said thing"))
    .map(({ index }) => index);
  const changes: NamedChange[] = lists.slice(0, -2).map((at) => ({ kind: "remove", at }));
  let ids = 0;
  ydoc.transact(() =>
    proposeNamed(
      blocks,
      note,
      changes,
      optionsWith(() => `id-${++ids}`),
    ),
  );
  shown.commands.setTextSelection(shown.state.doc.content.size - 2);
  const warn = vi.spyOn(console, "warn");
  const outcome = applyArrived(
    shown,
    MIND,
    new Set([REQUEST]),
    { created: false, changed: changes.length, wrote: 0, tables: 0 },
    { holds: false },
  );
  await new Promise((done) => setTimeout(done, 20));
  expect(outcome).toBe("applied");
  expect(warn).not.toHaveBeenCalled();
  expect(appliedLineIn(shown.state)?.kind).toBe("applied");
});

/**
 * Where a change an applied edit made is found (#1411): by its own positions
 * while they hold, and, for a change at the Note's first Block, whose start
 * y-tiptap gives no position for, by its end and what it wrote — only while
 * that counted start stays in the same paragraph as its end.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Fragment } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  absolutePositionToRelativePosition,
  prosemirrorToYXmlFragment,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { afterEach, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD } from "../../src/core";
import {
  appliedChanges,
  appliedText,
  type ChangePlace,
  changedBlocksOf,
} from "../../src/renderer/src/editor/appliedEditLine";
import { asItWas } from "../../src/renderer/src/editor/arrivedChanges";
import { blockChangePlaces } from "../../src/renderer/src/editor/blockProposalParts";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { proposalsIn } from "../../src/renderer/src/editor/proposalReview";
import { translate } from "../../src/shared/i18n";

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(globalThis, {
  window: dom.defaultView,
  document: dom,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
});

const editors: Editor[] = [];
afterEach(() => {
  for (const each of editors.splice(0)) each.destroy();
});

/** Two paragraphs, "alpha beta" and "gamma delta": the second paragraph's text runs from 13 to 24. */
const TWO_PARAGRAPHS: JSONContent[] = [
  {
    type: "paragraph",
    attrs: { id: "first" },
    content: [{ type: "text", text: "alpha beta" }],
  },
  {
    type: "paragraph",
    attrs: { id: "second" },
    content: [{ type: "text", text: "gamma delta" }],
  },
];

async function mindWith(content: JSONContent[]): Promise<Editor> {
  const source = new Editor({
    element: null,
    extensions: noteExtensions(),
    content: { type: "doc", content },
  });
  const doc = new Y.Doc();
  prosemirrorToYXmlFragment(source.state.doc, doc.getXmlFragment(MIND_CONTENT_FIELD));
  source.destroy();
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
    ],
  });
  editors.push(editor);
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  return editor;
}

/** A position in a Mind that has nothing to do with this one: what a start y-tiptap cannot place comes back as. */
function placeNowhere(): unknown {
  const doc = new Y.Doc();
  const run = new Y.XmlText();
  doc.getXmlFragment("elsewhere").insert(0, [run]);
  run.insert(0, "zzzz");
  const relative = Y.createRelativePositionFromTypeIndex(run, 0, -1);
  doc.destroy();
  return relative;
}

function relativeAt(state: EditorState, pos: number): unknown {
  const binding = ySyncPluginKey.getState(state)?.binding;
  if (!binding) throw new Error("The editor is not bound to a Mind.");
  return absolutePositionToRelativePosition(pos, binding.type, binding.mapping);
}

const countStart = (state: EditorState, writtenSize: number): ChangePlace => ({
  from: placeNowhere(),
  to: relativeAt(state, 14),
  removed: Fragment.empty,
  block: null,
  writtenSize,
});

describe("A change whose start y-tiptap gives no position for", () => {
  test("is found by its end and what it wrote while that start stays in its paragraph", async () => {
    const editor = await mindWith(TWO_PARAGRAPHS);
    const [change] = appliedChanges(editor.state, [countStart(editor.state, 1)]);
    expect(change?.blockId).toBe("second");
    expect(change?.written.eq(Fragment.from(editor.schema.text("g")))).toBe(true);
  });

  test("is nowhere once that start would land in the paragraph before", async () => {
    const editor = await mindWith(TWO_PARAGRAPHS);
    const [change] = appliedChanges(editor.state, [countStart(editor.state, 3)]);
    expect(change?.blockId).toBeNull();
    expect(change?.written.size).toBe(0);
  });
});

const wholeParagraph = (state: EditorState, paragraph: string): ChangePlace => ({
  from: relativeAt(state, 14),
  to: relativeAt(state, 14),
  removed: Fragment.empty,
  block: null,
  paragraph,
});

describe("What an applied edit changed, named", () => {
  test("a change to one paragraph names it by its opening words", async () => {
    const editor = await mindWith(TWO_PARAGRAPHS);
    const changes = appliedChanges(editor.state, [wholeParagraph(editor.state, "second")]);
    expect(changedBlocksOf(editor.state, changes)).toMatchObject({
      paragraphs: 1,
      tables: 0,
      named: { start: "gamma delta", added: false },
    });
  });

  test("a change to two paragraphs names neither, and says how many", async () => {
    const editor = await mindWith(TWO_PARAGRAPHS);
    const changes = appliedChanges(editor.state, [
      wholeParagraph(editor.state, "first"),
      wholeParagraph(editor.state, "second"),
    ]);
    const blocks = changedBlocksOf(editor.state, changes);
    expect(blocks.paragraphs).toBe(2);
    expect(blocks.named).toBeUndefined();
  });

  test("a 1-to-2 whole-block replacement produces per-block ChangePlaces and says Changed 1 paragraph", async () => {
    const editor = await mindWith([
      {
        type: "paragraph",
        attrs: { id: "old", proposal: { id: "rep-1", request: "r1", kind: "delete" } },
        content: [{ type: "text", text: "Old plain line." }],
      },
      {
        type: "heading",
        attrs: {
          level: 2,
          id: "h2",
          proposal: { id: "rep-1", request: "r1", kind: "insert" },
        },
        content: [{ type: "text", text: "New heading" }],
      },
      {
        type: "paragraph",
        attrs: { id: "body", proposal: { id: "rep-1", request: "r1", kind: "insert" } },
        content: [{ type: "text", text: "New body." }],
      },
    ]);
    const [proposal] = proposalsIn(editor.state.doc);
    expect(proposal).toBeDefined();
    if (!proposal) return;
    const places = blockChangePlaces(editor.state.doc, proposal, asItWas, (pos) =>
      relativeAt(editor.state, pos),
    );
    expect(places).toHaveLength(2);
    expect(places.every((each) => each.proposalId === "rep-1" && each.replaced === true)).toBe(
      true,
    );
    const changes = appliedChanges(editor.state, places);
    expect(changes[0]?.removed.textBetween(0, changes[0].removed.size, " ", " ")).toBe(
      "Old plain line.",
    );
    expect(
      changes.map((each) => each.written.textBetween(0, each.written.size, " ", " ")).join(" "),
    ).toBe("New heading New body.");
    const blocks = changedBlocksOf(editor.state, changes);
    expect(blocks).toEqual({ paragraphs: 1, tables: 0 });
    expect(appliedText((key, params) => translate("en", key, params), blocks)).toBe(
      "Changed 1 paragraph",
    );
  });

  test("adding a column to an existing table keeps per-cell places without counting a whole table", async () => {
    const cell = (id: string, text: string, inserted = false): JSONContent => ({
      type: "tableCell",
      ...(inserted && { attrs: { proposal: { id: "col-1", request: "r1", kind: "insert" } } }),
      content: [{ type: "paragraph", attrs: { id }, content: [{ type: "text", text }] }],
    });
    const editor = await mindWith([
      {
        type: "table",
        attrs: { id: "tbl" },
        content: [
          {
            type: "tableRow",
            content: [cell("c00", "R0C1"), cell("c01", "R0C2"), cell("c02", "NewColR0", true)],
          },
          {
            type: "tableRow",
            content: [cell("c10", "R1C1"), cell("c11", "R1C2"), cell("c12", "NewColR1", true)],
          },
          {
            type: "tableRow",
            content: [cell("c20", "R2C1"), cell("c21", "R2C2"), cell("c22", "NewColR2", true)],
          },
        ],
      },
    ]);
    const [proposal] = proposalsIn(editor.state.doc);
    expect(proposal).toBeDefined();
    if (!proposal) return;
    const places = blockChangePlaces(editor.state.doc, proposal, asItWas, (pos) =>
      relativeAt(editor.state, pos),
    );
    expect(places).toHaveLength(3);
    const changes = appliedChanges(editor.state, places);
    expect(changes.map((each) => each.written.textBetween(0, each.written.size, " ", " "))).toEqual(
      ["NewColR0", "NewColR1", "NewColR2"],
    );
    const blocks = changedBlocksOf(editor.state, changes);
    expect(blocks).toEqual({ paragraphs: 3, tables: 0, added: true });
  });
});

/**
 * Waiting-change formatting leak tests (Fault 15): words the User types or composes over
 * Select All or a selection starting/ending inside a waiting Proposal never inherit the
 * underline, strikethrough, or colour used to draw the waiting change, while an underline
 * the User's own text really carries stays.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import {
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  TEXT_COLOR_MARK,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { ProposalReview } from "../../src/renderer/src/editor/proposalReview";
import { BRIDGE_KEY, FILES_BRIDGE_KEY } from "../../src/shared/bridge";

function domDocument() {
  const page = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  Object.defineProperty(page, "styleSheets", { value: [] });
  Object.defineProperty(page, "getSelection", { value: () => null });
  Object.defineProperty(page, "implementation", { value: { createHTMLDocument: domDocument } });
  return page;
}
const page = domDocument();
const bridge = new Proxy({}, { get: () => () => () => undefined });
Object.assign(page.defaultView, { [BRIDGE_KEY]: bridge, [FILES_BRIDGE_KEY]: bridge });
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const REF = { id: "p-change", request: "p-req", target: "t1" };

function mountEditor(content: JSONContent[]): Editor {
  const doc = new Y.Doc();
  const schema = new Editor({ element: null, extensions: noteExtensions() });
  onTestFinished(() => schema.destroy());
  prosemirrorToYXmlFragment(
    schema.schema.nodeFromJSON({ type: "doc", content }),
    doc.getXmlFragment(MIND_CONTENT_FIELD),
  );
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => {
    editor.destroy();
    doc.destroy();
  });
  return editor;
}

function marksOnText(editor: Editor, needle: string): string[] {
  const found: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text?.includes(needle)) {
      found.push(...node.marks.map((m) => m.type.name));
    }
  });
  return [...new Set(found)].sort();
}

/**
 * Simulates Chromium IME composition committing text that inherited computed CSS styling
 * (`underline`, `strike`, or `textColor`) from `<ins class="proposal-insert">` / `<del class="proposal-delete">`.
 */
function simulateStyledComposition(
  editor: Editor,
  from: number,
  to: number,
  committed: string,
  spuriousMarkNames: readonly string[],
): void {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
  // 1. compositionstart fires while view.composing is false
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.compositionstart?.call(
      plugin,
      editor.view,
      {} as CompositionEvent,
    );
  }
  const marks = spuriousMarkNames
    .map((name) => {
      const type = editor.schema.marks[name];
      if (!type) return null;
      return name === TEXT_COLOR_MARK ? type.create({ color: "5f6b7a" }) : type.create();
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);

  // 2. compositionupdate replaces selection with preedit text carrying Chromium's copied style
  Object.defineProperty(editor.view, "composing", { value: true, configurable: true });
  const preedit = editor.state.tr
    .replaceWith(from, to, editor.schema.text("chao", marks))
    .setMeta("composition", 1);
  editor.view.dispatch(preedit);

  // 3. compositionend sets composing=false, then DOMObserver flushes committed text
  Object.defineProperty(editor.view, "composing", { value: false, configurable: true });
  for (const plugin of editor.state.plugins) {
    plugin.props.handleDOMEvents?.compositionend?.call(plugin, editor.view, {} as CompositionEvent);
  }
  const endPos = from + "chao".length;
  const commit = editor.state.tr
    .replaceWith(from, endPos, editor.schema.text(committed, marks))
    .setMeta("composition", 1);
  editor.view.dispatch(commit);
}

test("Select all over a waiting rewrite + Chinese composition strips spurious underline and strike", () => {
  const editor = mountEditor([
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Old words.", marks: [{ type: PROPOSAL_DELETE_MARK, attrs: REF }] },
        {
          type: "text",
          text: "New words.",
          marks: [{ type: PROPOSAL_INSERT_MARK, attrs: REF }, { type: GENERATED_MARK }],
        },
      ],
    },
    { type: "paragraph", attrs: { id: "p2" }, content: [{ type: "text", text: "After." }] },
  ]);

  simulateStyledComposition(editor, 1, editor.state.doc.content.size - 1, "潮汐", [
    "underline",
    "strike",
    TEXT_COLOR_MARK,
  ]);
  expect(editor.state.doc.textContent).toBe("潮汐");
  expect(marksOnText(editor, "潮汐")).toEqual([]);
});

test("selection starting inside struck half or ending inside inserted half strips proposal looks", () => {
  const editor = mountEditor([
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Plain " },
        { type: "text", text: "Old words.", marks: [{ type: PROPOSAL_DELETE_MARK, attrs: REF }] },
        {
          type: "text",
          text: "New words.",
          marks: [{ type: PROPOSAL_INSERT_MARK, attrs: REF }, { type: GENERATED_MARK }],
        },
        { type: "text", text: " tail." },
      ],
    },
  ]);

  // Selection starts inside plain text and ends inside proposalInsert ("Plain Old words.New")
  simulateStyledComposition(editor, 1, 20, "海风", ["underline"]);
  expect(marksOnText(editor, "海风")).toEqual([]);

  // Selection starts inside proposalInsert and ends in tail
  const editor2 = mountEditor([
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Old.", marks: [{ type: PROPOSAL_DELETE_MARK, attrs: REF }] },
        {
          type: "text",
          text: "New.",
          marks: [{ type: PROPOSAL_INSERT_MARK, attrs: REF }, { type: GENERATED_MARK }],
        },
        { type: "text", text: " tail." },
      ],
    },
  ]);
  simulateStyledComposition(editor2, 2, 10, "海浪", ["strike", "underline"]);
  expect(marksOnText(editor2, "海浪")).toEqual([]);
});

test("an underline the User's own text really has stays", () => {
  const editor = mountEditor([
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        {
          type: "text",
          text: "Old words.",
          marks: [{ type: "underline" }, { type: PROPOSAL_DELETE_MARK, attrs: REF }],
        },
        {
          type: "text",
          text: "New words.",
          marks: [
            { type: "underline" },
            { type: PROPOSAL_INSERT_MARK, attrs: REF },
            { type: GENERATED_MARK },
          ],
        },
      ],
    },
  ]);

  // Spurious strike from <del> is stripped, while the User's own real underline stays.
  simulateStyledComposition(editor, 1, editor.state.doc.content.size - 1, "潮汐", [
    "underline",
    "strike",
  ]);
  expect(marksOnText(editor, "潮汐")).toEqual(["underline"]);
});

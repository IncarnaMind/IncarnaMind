import { AllSelection, NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { blockProposal } from "../../src/core/proposals/write";
import { CompositionStartSelection } from "../../src/renderer/src/editor/compositionStartSelection";
import { NoteUndoKeys } from "../../src/renderer/src/editor/noteUndoKeys";
import { recordedTarget } from "../../src/shared/proposals";
import { editorExtensions, headlessEditor } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterEach(() => vi.restoreAllMocks());
afterAll(() => vi.unstubAllGlobals());

function startComposition(editor: ReturnType<typeof headlessEditor>, view: EditorView): void {
  for (const name of [
    "compositionStartSelection$",
    "compositionHistory$",
    "compositionSelection$",
  ]) {
    const plugin = editor.state.plugins.find((each) => {
      const key = Reflect.get(each, "key");
      return typeof key === "string" && key.startsWith(name);
    });
    const start = plugin?.props.handleDOMEvents?.compositionstart;
    if (!plugin || !start) throw new Error("The composition handler is missing.");
    expect(start.call(plugin, view, { type: "compositionstart" } as CompositionEvent)).toBe(false);
  }
}

describe("the page selection at composition start", () => {
  for (const place of ["selected", "before", "after", "inside"] as const)
    test(`leaves a picture ${place} a waiting Block to the input method`, () => {
      const editor = headlessEditor(
        [...editorExtensions(), CompositionStartSelection, NoteUndoKeys],
        true,
      );
      const pending = blockProposal({ id: "change", request: "request" }, "delete", "");
      const picture = {
        type: "picture",
        attrs: { id: "target", src: "data:image/png;base64,AA==", alt: "Picture" },
      };
      const other = {
        type: "picture",
        attrs: { src: "data:image/png;base64,AA==", proposal: pending },
      };
      const selected =
        place === "selected"
          ? { ...picture, attrs: { ...picture.attrs, proposal: pending } }
          : picture;
      const content =
        place === "inside"
          ? [{ type: "blockquote", attrs: { proposal: pending }, content: [selected] }]
          : place === "before"
            ? [other, selected]
            : place === "after"
              ? [selected, other]
              : [selected];
      editor.commands.setContent({ type: "doc", content });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.attrs.id === "target") at = pos;
      });
      expect(at).toBeGreaterThanOrEqual(0);
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)),
      );
      const before = editor.getJSON();
      startComposition(editor, editor.view);
      expect(editor.getJSON()).toEqual(before);
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    });

  for (const side of ["before", "after"] as const)
    test(`leaves a picture next to a paragraph with a waiting mark ${side}`, () => {
      const editor = headlessEditor(
        [...editorExtensions(), CompositionStartSelection, NoteUndoKeys],
        true,
      );
      const mark = {
        type: "proposalDelete",
        attrs: { id: "change", request: "request", target: recordedTarget("Old words.") },
      };
      const pending = {
        type: "paragraph",
        content: [{ type: "text", text: "Old words.", marks: [mark] }],
      };
      const picture = {
        type: "picture",
        attrs: { id: "target", src: "data:image/png;base64,AA==", alt: "Picture" },
      };
      editor.commands.setContent({
        type: "doc",
        content: side === "before" ? [pending, picture] : [picture, pending],
      });
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.attrs.id === "target") at = pos;
      });
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)),
      );
      const before = editor.getJSON();
      startComposition(editor, editor.view);
      expect(editor.getJSON()).toEqual(before);
      expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    });

  test("leaves a whole checklist to the input method", () => {
    const editor = headlessEditor(
      [...editorExtensions(), CompositionStartSelection, NoteUndoKeys],
      true,
    );
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Checked." }] }],
            },
          ],
        },
      ],
    });
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));
    const before = editor.getJSON();
    startComposition(editor, editor.view);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  });

  test("leaves Select all containing a waiting change to the input method", () => {
    const editor = headlessEditor(
      [...editorExtensions(), CompositionStartSelection, NoteUndoKeys],
      true,
    );
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Before." }] },
        {
          type: "picture",
          attrs: {
            src: "data:image/png;base64,AA==",
            proposal: blockProposal({ id: "change", request: "request" }, "delete", ""),
          },
        },
        { type: "paragraph", content: [{ type: "text", text: "After." }] },
      ],
    });
    editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
    const before = editor.getJSON();
    startComposition(editor, editor.view);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.state.selection).toBeInstanceOf(AllSelection);
  });

  for (const stale of ["word", "picture"] as const)
    test(`reads the caret before acting on a stale ${stale} selection`, () => {
      const editor = headlessEditor(
        [...editorExtensions(), CompositionStartSelection, NoteUndoKeys],
        true,
      );
      editor.commands.setContent({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Before words." }] },
          { type: "picture", attrs: { src: "data:image/png;base64,AA==", alt: "Picture" } },
          { type: "paragraph", content: [{ type: "text", text: "After words." }] },
        ],
      });
      const actual = editor.view;
      const picture = actual.state.doc.child(0).nodeSize;
      actual.dispatch(
        actual.state.tr.setSelection(
          stale === "word"
            ? TextSelection.create(actual.state.doc, 1, 7)
            : NodeSelection.create(actual.state.doc, picture),
        ),
      );
      const before = editor.getJSON();
      const force = vi.fn(() => {
        actual.dispatch(actual.state.tr.setSelection(TextSelection.create(actual.state.doc, 1)));
      });
      const flush = vi.fn();
      const focus = vi.fn();
      const view = {
        get state() {
          return editor.state;
        },
        editable: true,
        composing: false,
        hasFocus: () => true,
        focus,
        dispatch: actual.dispatch.bind(actual),
        domObserver: { forceFlush: force, flush },
      } as unknown as EditorView;
      startComposition(editor, view);
      expect(force).toHaveBeenCalledOnce();
      expect(flush).toHaveBeenCalledOnce();
      expect(view.state.selection.empty).toBe(true);
      expect(editor.getJSON()).toEqual(before);
      expect(focus).not.toHaveBeenCalled();
    });

  test("leaves an ordinary text selection to the input method without refocusing", () => {
    const editor = headlessEditor(
      [...editorExtensions(), CompositionStartSelection, NoteUndoKeys],
      true,
    );
    editor.commands.setContent({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Before words." }] }],
    });
    const actual = editor.view;
    actual.dispatch(actual.state.tr.setSelection(TextSelection.create(actual.state.doc, 1, 7)));
    const before = editor.getJSON();
    const focus = vi.fn();
    const view = {
      get state() {
        return editor.state;
      },
      editable: true,
      composing: false,
      hasFocus: () => true,
      focus,
      dispatch: actual.dispatch.bind(actual),
      domObserver: { forceFlush: vi.fn(), flush: vi.fn() },
    } as unknown as EditorView;
    startComposition(editor, view);
    expect(view.state.selection.empty).toBe(false);
    expect(editor.getJSON()).toEqual(before);
    expect(focus).not.toHaveBeenCalled();
  });
});

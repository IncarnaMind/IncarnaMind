import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { NoteUndoKeys } from "../../src/renderer/src/editor/noteUndoKeys";
import { editorExtensions, headlessEditor } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

beforeAll(stubEditorDom);
afterEach(() => vi.restoreAllMocks());
afterAll(() => vi.unstubAllGlobals());

function startComposition(editor: ReturnType<typeof headlessEditor>, view: EditorView): void {
  for (const name of ["compositionHistory$", "compositionSelection$"]) {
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
  for (const stale of ["word", "picture"] as const)
    test(`reads the caret before acting on a stale ${stale} selection`, () => {
      const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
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
    const editor = headlessEditor([...editorExtensions(), NoteUndoKeys], true);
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

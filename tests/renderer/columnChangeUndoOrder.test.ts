/**
 * A Comparison's column change keeps its place among the Note's own steps (#3115): ⌘Z takes back
 * the later of either, also after an Undo whose Redo a new edit then cleared.
 */
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  offerStructureUndo,
  reserveStructureStep,
  undoNoteHistory,
} from "../../src/renderer/src/editor/comparisonStructureUndo";
import { asOneStep, undoStackOf } from "../../src/renderer/src/editor/editorUndo";
import { NoteUndoKeys, undoInNote } from "../../src/renderer/src/editor/noteUndoKeys";
import { useUndo } from "../../src/renderer/src/undo";
import { boundEditorTo } from "../helpers/editor";
import { stubEditorDom } from "../helpers/editorDom";

const asked = vi.hoisted(() => [] as string[]);

vi.mock("../../src/renderer/src/core", () => {
  const nothing = new Proxy({}, { get: () => () => () => undefined });
  const core = new Proxy(
    {},
    {
      get: (_, name) =>
        name === "undoComparisonStructure" || name === "redoComparisonStructure"
          ? async ({ step }: { step: string }) => {
              asked.push(`${String(name)}:${step}`);
              return { moved: true };
            }
          : () => () => undefined,
    },
  );
  return { core, files: nothing };
});

beforeAll(stubEditorDom);
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  asked.length = 0;
  useUndo.setState({ done: [], undone: [], aside: [], line: null, running: null });
});

const text = (editor: Editor) => editor.state.doc.textContent;

/** Types `words` at the Note's end as one step, then lets its capture window pass. */
function type(editor: Editor, words: string): void {
  asOneStep(editor, () =>
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, words),
  );
  const history = undoStackOf(editor);
  if (history && history.lastChange > 0) history.lastChange -= 650;
}

let compositions = 0;

/** Composes "chao" over the selected words, then Esc: the composition ends with nothing. */
async function composeAndCancel(editor: Editor, from: number, to: number, wait = true) {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
  );
  const fire = (type: "compositionstart" | "compositionend") => {
    for (const plugin of editor.state.plugins) {
      plugin.props.handleDOMEvents?.[type]?.call(plugin, editor.view, {
        type,
        data: "",
      } as CompositionEvent);
    }
  };
  const id = ++compositions;
  fire("compositionstart");
  editor.view.dispatch(editor.state.tr.insertText("chao", from, to).setMeta("composition", id));
  editor.view.dispatch(editor.state.tr.delete(from, from + 4).setMeta("composition", id));
  fire("compositionend");
  if (wait) await new Promise((done) => setTimeout(done, 60));
}

function changeColumn(editor: Editor): void {
  const seq = reserveStructureStep(editor);
  offerStructureUndo(
    editor,
    { mindId: "mind-1", tableId: "table", step: "column", said: (t) => t("aiText.markedAsMine") },
    seq,
  );
}

describe("a column change among the Note's steps", () => {
  it("is taken back by ⌘Z after the typing made after it, when an edit cleared Redo between", async () => {
    const editor = boundEditorTo(new Y.Doc(), [NoteUndoKeys], true);
    type(editor, "Before");
    changeColumn(editor);
    type(editor, " after");
    undoInNote(editor);
    expect(text(editor)).toBe("Before");
    type(editor, " again");

    undoInNote(editor);
    expect(text(editor)).toBe("Before");
    undoInNote(editor);
    expect(text(editor)).toBe("Before");
    await vi.waitFor(() => expect(asked).toEqual(["undoComparisonStructure:column"]));
  });

  it("is taken back by ⌘Z after a composition over selected words is cancelled", async () => {
    const editor = boundEditorTo(new Y.Doc(), [NoteUndoKeys], true);
    type(editor, "Before");
    changeColumn(editor);
    await composeAndCancel(editor, 1, 7);
    expect(text(editor)).toBe("Before");

    undoInNote(editor);
    expect(text(editor)).toBe("Before");
    await vi.waitFor(() => expect(asked).toEqual(["undoComparisonStructure:column"]));
  });

  it("is taken back by ⌘Z on the Note's history pressed at once after a cancelled composition", async () => {
    const editor = boundEditorTo(new Y.Doc(), [NoteUndoKeys], true);
    type(editor, "Before");
    changeColumn(editor);
    await composeAndCancel(editor, 7, 7, false);

    expect(undoNoteHistory(editor)).toBe(true);
    expect(text(editor)).toBe("Before");
    await vi.waitFor(() => expect(asked).toEqual(["undoComparisonStructure:column"]));
  });
});

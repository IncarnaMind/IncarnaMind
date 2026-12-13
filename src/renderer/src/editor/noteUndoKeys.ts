import { type Editor, Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { type Undoable, useUndo } from "../undo";
import { redoNoteHistory, undoNoteHistory } from "./comparisonStructureUndo";
import { undoStackOf } from "./editorUndo";
import { keptHistory } from "./keptHistories";
import { noteOwnerOf } from "./noteUndoOwners";
import { mindIdOf } from "./openEditors";

function noteAppChange(editor: Editor, step: "undo" | "redo"): Undoable | undefined {
  const stack = undoStackOf(editor);
  const mindId = mindIdOf(editor) ?? (stack ? keptHistory(stack)?.mindId : undefined);
  if (!mindId) return undefined;
  const state = useUndo.getState();
  const pending =
    step === "undo"
      ? state.running?.step === "redo"
        ? state.running.change
        : undefined
      : state.running?.step === "undo" && state.running.change.redo
        ? state.running.change
        : undefined;
  if (pending && noteOwnerOf(pending) === mindId) return pending;
  const list = step === "undo" ? state.done : state.undone;
  return list.findLast((change) => noteOwnerOf(change) === mindId && !state.aside.includes(change));
}

/**
 * Undo in a Note's text, by its keys or the Edit menu (#3115, #4166): the Note's own last step
 * (a Comparison's column change among them in the order made), or a core-applied change belonging
 * to this Note. Never falls through to Library or other-Note changes.
 */
export function undoInNote(editor: Editor): Promise<void> | undefined {
  if (undoNoteHistory(editor) || editor.commands.undo()) return undefined;
  const change = noteAppChange(editor, "undo");
  return change ? useUndo.getState().undo(change) : undefined;
}

/** Redo in a Note's text, the same way round: the Note's own first, then this Note's core changes. */
export function redoInNote(editor: Editor): Promise<void> | undefined {
  if (redoNoteHistory(editor) || editor.commands.redo()) return undefined;
  const change = noteAppChange(editor, "redo");
  return change ? useUndo.getState().redo(change) : undefined;
}

/**
 * Keeps a whole IME composition (preedit updates and final commit) as one step on the Note's
 * Yjs UndoManager even when choosing a candidate takes longer than Yjs's 500 ms capture window
 * (#4166). Without this, Undo after committing Chinese text can revert to raw preedit pinyin.
 */
function compositionHistoryPlugin(editor: Editor): Plugin {
  let activeComposition: number | null = null;
  let captured = false;
  let justEnded = false;
  let endTimer: ReturnType<typeof setTimeout> | null = null;

  const clearEndTimer = () => {
    if (endTimer !== null) {
      clearTimeout(endTimer);
      endTimer = null;
    }
  };

  return new Plugin({
    key: new PluginKey("compositionHistory"),
    state: {
      init: () => null,
      apply(tr, value) {
        if (!tr.docChanged || tr.getMeta(ySyncPluginKey)?.isChangeOrigin) return value;
        if (tr.getMeta("addToHistory") === false) {
          activeComposition = null;
          captured = false;
          justEnded = false;
          clearEndTimer();
          return value;
        }
        const comp = tr.getMeta("composition");
        const stack = undoStackOf(editor);
        if (typeof comp === "number") {
          if (comp !== activeComposition) {
            stack?.stopCapturing();
            activeComposition = comp;
            captured = false;
          } else if (captured && stack && stack.undoStack.length > 0) {
            stack.lastChange = Date.now();
          }
          captured = true;
          justEnded = false;
          clearEndTimer();
        } else if (justEnded) {
          if (captured && stack && stack.undoStack.length > 0) {
            stack.lastChange = Date.now();
          }
          activeComposition = null;
          captured = false;
          justEnded = false;
          clearEndTimer();
        } else {
          activeComposition = null;
          captured = false;
        }
        return value;
      },
    },
    props: {
      handleDOMEvents: {
        compositionstart() {
          clearEndTimer();
          activeComposition = null;
          captured = false;
          justEnded = false;
          undoStackOf(editor)?.stopCapturing();
          return false;
        },
        compositionend() {
          justEnded = true;
          clearEndTimer();
          endTimer = setTimeout(() => {
            endTimer = null;
            justEnded = false;
            activeComposition = null;
            captured = false;
          }, 50);
          return false;
        },
      },
    },
    view() {
      return {
        destroy() {
          clearEndTimer();
        },
      };
    },
  });
}

/**
 * ⌘Z and ⇧⌘Z in a Note, and Ctrl+Y off the Mac, before Collaboration's own keys. A key with
 * nothing to take back in the Note does nothing: where Shift+Z reads as "z", as on Linux,
 * ⇧Ctrl+Z must never fall through to Undo (#2691), and Undo in a Note must never fall through
 * to a Library change (#4166). A field drawn in the Note keeps its keys and its own Undo.
 */
export const NoteUndoKeys = Extension.create({
  name: "noteUndoKeys",
  priority: 1001,

  addProseMirrorPlugins() {
    return [compositionHistoryPlugin(this.editor)];
  },

  addKeyboardShortcuts() {
    const run = (step: (editor: Editor) => Promise<void> | undefined) => () => {
      // The app's Undo says its own failure where the change's line is.
      void step(this.editor);
      return true;
    };
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    return {
      "Mod-z": run(undoInNote),
      "Shift-Mod-z": run(redoInNote),
      "Shift-Mod-Z": run(redoInNote),
      ...(!mac && { "Mod-y": run(redoInNote) }),
    };
  },
});

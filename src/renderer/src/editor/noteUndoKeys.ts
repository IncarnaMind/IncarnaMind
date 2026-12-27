import { type Editor, Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import {
  getRelativeSelection,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { type Undoable, undoSettled, useUndo } from "../undo";
import { compositionEnded, compositionEnds, compositionStarted } from "./compositionSteps";
import { type UndoStack, undoStackOf } from "./editorUndo";
import { keptHistory } from "./keptHistories";
import { noteOwnerOf } from "./noteUndoOwners";
import { mindIdOf } from "./openEditors";

function noteMindId(editor: Editor): string | undefined {
  const stack = undoStackOf(editor);
  return mindIdOf(editor) ?? (stack ? keptHistory(stack)?.mindId : undefined);
}

function noteAppChange(editor: Editor, step: "undo" | "redo"): Undoable | undefined {
  const mindId = noteMindId(editor);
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

function noteAppRunning(editor: Editor, step: "undo" | "redo"): boolean {
  const mindId = noteMindId(editor);
  const { running } = useUndo.getState();
  return mindId !== undefined && running?.step === step && noteOwnerOf(running.change) === mindId;
}

const undoEpochs = new WeakMap<Editor, number>();

/**
 * Undo in a Note's text, by its keys or the Edit menu (#3115, #4166): the Note's own last step,
 * or a core-applied change belonging to this Note. Never falls through to Library or other-Note
 * changes.
 */
export function undoInNote(editor: Editor): Promise<void> | undefined {
  undoEpochs.set(editor, (undoEpochs.get(editor) ?? 0) + 1);
  compositionEnds.get(editor)?.();
  if (editor.commands.undo()) return undefined;
  const change = noteAppChange(editor, "undo");
  return change ? useUndo.getState().undo(change) : undefined;
}

/**
 * Redo in a Note's text, in reverse order of Undo (LIFO): a core change undone after the Note's
 * own history emptied runs first, then the Note's own Redo steps. A rapid Redo while that core
 * Redo is still in flight waits for it to settle so edits inside a restored Block aren't lost.
 */
export function redoInNote(editor: Editor): Promise<void> | undefined {
  compositionEnds.get(editor)?.();
  const change = noteAppChange(editor, "redo");
  if (change) return useUndo.getState().redo(change);
  if (noteAppRunning(editor, "redo")) {
    const epoch = undoEpochs.get(editor) ?? 0;
    return undoSettled().then(() => {
      if (!editor.isDestroyed && (undoEpochs.get(editor) ?? 0) === epoch) editor.commands.redo();
    });
  }
  editor.commands.redo();
  return undefined;
}

type Selected = ReturnType<typeof getRelativeSelection>;

/** The words selected as a composition began, held where they are in the Note's Yjs text. */
function selectedIn(editor: Editor): Selected | null {
  const binding = ySyncPluginKey.getState(editor.state)?.binding;
  return binding && !editor.state.selection.empty
    ? getRelativeSelection(binding, editor.state)
    : null;
}

/** Takes back a cancelled composition's step, and selects again the words it was typed over. */
function undoTypedOver(editor: Editor, selected: Selected | null): void {
  editor.commands.undo();
  const binding = ySyncPluginKey.getState(editor.state)?.binding;
  if (!binding || !selected) return;
  const at = (pos: Selected["anchor"]) =>
    relativePositionToAbsolutePosition(binding.doc, binding.type, pos, binding.mapping);
  const anchor = at(selected.anchor);
  const head = at(selected.head);
  if (anchor === null || head === null) return;
  const { doc, tr } = editor.state;
  editor.view.dispatch(tr.setSelection(TextSelection.create(doc, anchor, head)));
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
  /** The history a composition began on, until its end is read once ProseMirror's last write lands. */
  let composedOn: UndoStack | null = null;
  let typedOver: Selected | null = null;
  let committed: string | null = null;
  /** Until ProseMirror's own start is done: it deletes a selection across blocks itself. */
  let starting = false;
  let ending: ReturnType<typeof setTimeout> | null = null;
  const endComposed = (closing = false) => {
    if (ending !== null) clearTimeout(ending);
    ending = null;
    compositionEnds.delete(editor);
    const stack = composedOn;
    composedOn = null;
    if (!stack) return;
    const shown = !closing && undoStackOf(editor) === stack;
    const selected = typedOver;
    typedOver = null;
    compositionEnded(stack, committed, shown ? () => undoTypedOver(editor, selected) : null);
  };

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
        if (starting && typeof comp !== "number") {
          captured = true;
        } else if (typeof comp === "number") {
          starting = false;
          const joinsStart = captured && activeComposition === null;
          if (comp !== activeComposition && !joinsStart) {
            stack?.stopCapturing();
            captured = false;
          }
          activeComposition = comp;
          if (captured && stack && stack.undoStack.length > 0) stack.lastChange = Date.now();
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
          if (composedOn && ending === null) ending = setTimeout(endComposed, 0);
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
          endComposed();
          const stack = undoStackOf(editor);
          stack?.stopCapturing();
          const doc = ySyncPluginKey.getState(editor.state)?.binding?.doc;
          if (stack && doc) compositionStarted(stack, doc);
          composedOn = stack && doc ? stack : null;
          typedOver = selectedIn(editor);
          committed = null;
          starting = true;
          queueMicrotask(() => {
            starting = false;
          });
          return false;
        },
        compositionend(_, event) {
          if (ending !== null) clearTimeout(ending);
          ending = setTimeout(endComposed, 50);
          compositionEnds.set(editor, () => endComposed());
          committed = event.data;
          // A cancelled composition has no last write for an edit made at once to join.
          justEnded = committed !== "";
          clearEndTimer();
          endTimer = setTimeout(() => {
            endTimer = null;
            justEnded = false;
            activeComposition = null;
            captured = false;
          }, 50);
          return false;
        },
        keydown() {
          compositionEnds.get(editor)?.();
          return false;
        },
      },
    },
    view() {
      return {
        destroy() {
          clearEndTimer();
          endComposed(true);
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

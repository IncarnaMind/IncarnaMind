import { type Editor, Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import {
  getRelativeSelection,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { type Undoable, undoSettled, useUndo } from "../undo";
import { compositionSelectionPlugin, takeCompositionPlaceholders } from "./compositionSelection";
import { compositionEnded, compositionEnds, compositionStarted } from "./compositionSteps";
import { type UndoStack, undoStackOf } from "./editorUndo";
import { keptHistory } from "./keptHistories";
import { noteOwnerOf } from "./noteUndoOwners";
import { mindIdOf } from "./openEditors";

function noteMindId(editor: Editor): string | undefined {
  const stack = undoStackOf(editor);
  return mindIdOf(editor) ?? (stack ? keptHistory(stack)?.mindId : undefined);
}

const queuedUndos = new WeakSet<Undoable>();
const queuedRedos = new WeakSet<Undoable>();
const pendingRedos = new Map<string, number>();

function noteAppChange(editor: Editor, step: "undo" | "redo"): Undoable | undefined {
  const mindId = noteMindId(editor);
  if (!mindId) return undefined;
  const queued = step === "undo" ? queuedUndos : queuedRedos;
  const state = useUndo.getState();
  const pending =
    step === "undo"
      ? state.running?.step === "redo"
        ? state.running.change
        : undefined
      : state.running?.step === "undo" && state.running.change.redo
        ? state.running.change
        : undefined;
  if (pending && noteOwnerOf(pending) === mindId && !queued.has(pending)) return pending;
  const list = step === "undo" ? state.done : state.undone;
  return list.findLast(
    (change) =>
      noteOwnerOf(change) === mindId && !state.aside.includes(change) && !queued.has(change),
  );
}

function hasPendingNoteRedo(editor: Editor): boolean {
  const mindId = noteMindId(editor);
  if (!mindId) return false;
  if ((pendingRedos.get(mindId) ?? 0) > 0) return true;
  const { running } = useUndo.getState();
  return running?.step === "redo" && noteOwnerOf(running.change) === mindId;
}

const undoEpochs = new WeakMap<Editor, number>();

export function undoInNote(editor: Editor): Promise<void> | undefined {
  undoEpochs.set(editor, (undoEpochs.get(editor) ?? 0) + 1);
  compositionEnds.get(editor)?.();
  if (editor.commands.undo()) return undefined;
  const change = noteAppChange(editor, "undo");
  if (!change) return undefined;
  queuedUndos.add(change);
  return useUndo
    .getState()
    .undo(change)
    .finally(() => queuedUndos.delete(change));
}

export function redoInNote(editor: Editor): Promise<void> | undefined {
  compositionEnds.get(editor)?.();
  const change = noteAppChange(editor, "redo");
  if (change) {
    const mindId = noteMindId(editor);
    queuedRedos.add(change);
    if (mindId) pendingRedos.set(mindId, (pendingRedos.get(mindId) ?? 0) + 1);
    return useUndo
      .getState()
      .redo(change)
      .finally(() => {
        queuedRedos.delete(change);
        if (!mindId) return;
        const left = (pendingRedos.get(mindId) ?? 1) - 1;
        if (left > 0) pendingRedos.set(mindId, left);
        else pendingRedos.delete(mindId);
      });
  }
  if (hasPendingNoteRedo(editor)) {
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
  const node = doc.nodeAt(anchor);
  const selection =
    selected.type === "node"
      ? node && NodeSelection.isSelectable(node)
        ? NodeSelection.create(doc, anchor)
        : Selection.near(doc.resolve(anchor))
      : TextSelection.create(doc, anchor, head);
  editor.view.dispatch(tr.setSelection(selection));
}

/**
 * Keeps a whole IME composition (preedit updates and final commit) as one step on the Note's
 * Yjs UndoManager even when choosing a candidate takes longer than Yjs's 500 ms capture window
 * (#4166). Without this, Undo after committing Chinese text can revert to raw preedit pinyin.
 */
function compositionHistoryPlugins(editor: Editor): Plugin[] {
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
  let prepared = false;
  let preparedKey: string | null = null;
  const endComposed = (closing = false) => {
    if (ending !== null) clearTimeout(ending);
    ending = null;
    compositionEnds.delete(editor);
    const stack = composedOn;
    composedOn = null;
    const placeholders = takeCompositionPlaceholders(editor);
    if (!stack) return;
    const shown = !closing && undoStackOf(editor) === stack;
    const selected = typedOver;
    typedOver = null;
    compositionEnded(
      stack,
      committed,
      shown ? () => undoTypedOver(editor, selected) : null,
      placeholders,
    );
  };

  const clearEndTimer = () => {
    if (endTimer !== null) {
      clearTimeout(endTimer);
      endTimer = null;
    }
  };

  const begin = () => {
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
  };

  const selection = compositionSelectionPlugin(editor, () => {
    begin();
    prepared = true;
  });
  const finishPrepared = () => {
    if (!prepared) return;
    prepared = false;
    preparedKey = null;
    endComposed();
    undoStackOf(editor)?.stopCapturing();
  };
  const history = new Plugin({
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
          if (prepared) {
            prepared = false;
            preparedKey = null;
            starting = true;
            queueMicrotask(() => {
              starting = false;
            });
          } else begin();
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
        keydown(_, event) {
          compositionEnds.get(editor)?.();
          if (prepared && event.keyCode === 229) preparedKey = event.code;
          else if (prepared) finishPrepared();
          return false;
        },
        keyup(view, event) {
          if (prepared && !view.composing && event.code === preparedKey) finishPrepared();
          return false;
        },
        pointerdown() {
          finishPrepared();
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
  return [selection, history];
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
    return compositionHistoryPlugins(this.editor);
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

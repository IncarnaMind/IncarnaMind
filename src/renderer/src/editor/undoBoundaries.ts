import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";

const UNDO_BOUNDARY_META = "undoBoundary";
const UI_BOUNDARIES = new Set(["paste", "drop", "cut"]);

/** Marks a transaction to stand as its own Undo step, apart from typing before and after it. */
export function markUndoBoundary(transaction: Transaction): Transaction {
  return transaction.setMeta(UNDO_BOUNDARY_META, true);
}

/** Whether a transaction is a paste, drop, cut or marked single action that stands as its own Undo step. */
export function isUndoBoundaryTransaction(transaction: Transaction): boolean {
  if (!transaction.docChanged) return false;
  if (transaction.getMeta(UNDO_BOUNDARY_META) === true) return true;
  const uiEvent: unknown = transaction.getMeta("uiEvent");
  return (
    (typeof uiEvent === "string" && UI_BOUNDARIES.has(uiEvent)) ||
    transaction.getMeta("paste") === true
  );
}

/** Ends the Undo step being gathered on Yjs, so the next change starts one of its own. */
export function stopYUndoCapturing(state: EditorState): void {
  yUndoPluginKey.getState(state)?.undoManager.stopCapturing();
}

interface UndoBoundariesStorage {
  inUiBoundary: boolean;
}

/**
 * Keeps each paste, drop, cut and marked single action its own Undo step in both Yjs
 * (`Collaboration`) and ProseMirror (`history`) editors, without shortening the capture
 * window for ordinary typing.
 */
export const UndoBoundaries = Extension.create<unknown, UndoBoundariesStorage>({
  name: "undoBoundaries",
  // Before every paste and drop handler (FigureEvidence is 200; Link, OrderedList, CodeBlock,
  // Pictures and TitleLine are 100), so handlers that dispatch without uiEvent/paste metadata
  // still stand as their own Undo step.
  priority: 1000,

  addStorage() {
    return { inUiBoundary: false };
  },

  addProseMirrorPlugins() {
    const { storage } = this;
    const armBoundary = () => {
      storage.inUiBoundary = true;
      queueMicrotask(() => {
        storage.inUiBoundary = false;
      });
    };
    return [
      new Plugin({
        key: new PluginKey("undoBoundaries"),
        props: {
          handlePaste() {
            armBoundary();
            return false;
          },
          handleDrop() {
            armBoundary();
            return false;
          },
          handleTextInput() {
            storage.inUiBoundary = false;
            return false;
          },
          handleKeyDown() {
            storage.inUiBoundary = false;
            return false;
          },
        },
        filterTransaction: (transaction, state) => {
          if (!transaction.docChanged || transaction.getMeta(ySyncPluginKey)) return true;
          if (!isUndoBoundaryTransaction(transaction) && !storage.inUiBoundary) return true;
          storage.inUiBoundary = false;
          markUndoBoundary(transaction);
          stopYUndoCapturing(state);
          closeHistory(transaction);
          return true;
        },
        appendTransaction: (transactions, _oldState, newState) => {
          if (yUndoPluginKey.getState(newState)) return null;
          if (!transactions.some((tr) => tr.getMeta(UNDO_BOUNDARY_META) === true)) return null;
          return closeHistory(newState.tr);
        },
      }),
    ];
  },

  onTransaction({ transaction }) {
    if (transaction.getMeta(UNDO_BOUNDARY_META) === true) {
      stopYUndoCapturing(this.editor.state);
    }
  },
});

import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { isInTable } from "@tiptap/pm/tables";
import { AttrStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";

const UNDO_BOUNDARY_META = "undoBoundary";
const UI_BOUNDARIES = new Set(["paste", "drop", "cut"]);
const PASS_THROUGH_MOD_KEYS = new Set([
  "z",
  "y",
  "a",
  "c",
  "v",
  "x",
  "backspace",
  "delete",
  "arrowleft",
  "arrowright",
  "arrowup",
  "arrowdown",
  "home",
  "end",
  "meta",
  "control",
  "shift",
  "alt",
]);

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

const isCheckboxToggle = (transaction: Transaction): boolean =>
  transaction.steps.length > 0 &&
  transaction.steps.every((step) => step instanceof AttrStep && step.attr === "checked");

interface UndoBoundariesStorage {
  /** True during a synchronous paste, drop, table-Tab, or shortcut command dispatch. */
  inUiBoundary: boolean;
  /** True before an Enter split so a new line starts its own step while keeping its typing. */
  sealBefore: boolean;
}

/**
 * Keeps each paste, drop, cut, cell move, table row insertion, and one-step command its own
 * Undo step in both Yjs (`Collaboration`) and ProseMirror (`history`) editors, without
 * shortening the capture window for ordinary typing.
 */
export const UndoBoundaries = Extension.create<unknown, UndoBoundariesStorage>({
  name: "undoBoundaries",
  // Before every paste, drop, table and formatting handler (SlashMenu is 1100; FigureEvidence is
  // 200; Link, OrderedList, CodeBlock, Table, Pictures and TitleLine are 100), so handlers that
  // dispatch without uiEvent/paste metadata still stand as their own Undo step.
  priority: 1000,

  addStorage() {
    return { inUiBoundary: false, sealBefore: false };
  },

  addProseMirrorPlugins() {
    const { storage } = this;
    let viewRef: EditorView | null = null;
    const armBoundary = () => {
      storage.inUiBoundary = true;
      storage.sealBefore = false;
      queueMicrotask(() => {
        storage.inUiBoundary = false;
      });
    };
    const armSealBefore = () => {
      storage.sealBefore = true;
      storage.inUiBoundary = false;
      queueMicrotask(() => {
        storage.sealBefore = false;
      });
    };
    return [
      new Plugin({
        key: new PluginKey("undoBoundaries"),
        view(editorView) {
          viewRef = editorView;
          return {
            destroy() {
              viewRef = null;
            },
          };
        },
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
            storage.sealBefore = false;
            return false;
          },
          handleKeyDown(view, event) {
            storage.inUiBoundary = false;
            storage.sealBefore = false;
            if (view.composing || event.isComposing || event.keyCode === 229) return false;
            const mod = event.metaKey || event.ctrlKey;
            const key = event.key.toLowerCase();
            if (event.key === "Tab" && !mod && !event.altKey && isInTable(view.state)) {
              armBoundary();
            } else if (event.key === "Enter" && !mod && !event.altKey && !event.shiftKey) {
              armSealBefore();
            } else if (mod && !PASS_THROUGH_MOD_KEYS.has(key)) {
              armBoundary();
            }
            return false;
          },
        },
        filterTransaction: (transaction, state) => {
          if (transaction.getMeta(ySyncPluginKey)) return true;
          if (!transaction.docChanged) {
            if (
              transaction.selectionSet &&
              !viewRef?.composing &&
              !transaction.selection.eq(state.selection)
            ) {
              storage.inUiBoundary = false;
              storage.sealBefore = false;
              stopYUndoCapturing(state);
              closeHistory(transaction);
            }
            return true;
          }
          if (
            isUndoBoundaryTransaction(transaction) ||
            storage.inUiBoundary ||
            isCheckboxToggle(transaction)
          ) {
            storage.inUiBoundary = false;
            storage.sealBefore = false;
            markUndoBoundary(transaction);
            stopYUndoCapturing(state);
            closeHistory(transaction);
            return true;
          }
          if (storage.sealBefore) {
            storage.sealBefore = false;
            stopYUndoCapturing(state);
            closeHistory(transaction);
          }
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

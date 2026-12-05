import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  type Selection,
  type Transaction,
} from "@tiptap/pm/state";
import { isInTable } from "@tiptap/pm/tables";
import { AttrStep, ReplaceStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";

const UNDO_BOUNDARY_META = "undoBoundary";
const UI_BOUNDARIES = new Set(["paste", "drop", "cut"]);
const NATIVE_BOUNDARY_INPUTS = new Set(["deleteByCut", "insertFromPaste", "insertFromDrop"]);
const NAVIGATION_KEYS = new Set([
  "arrowleft",
  "arrowright",
  "arrowup",
  "arrowdown",
  "home",
  "end",
  "pageup",
  "pagedown",
]);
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

export function stopYUndoCapturing(state: EditorState): void {
  yUndoPluginKey.getState(state)?.undoManager.stopCapturing();
}

function keepYUndoCapturing(state: EditorState): void {
  const manager = yUndoPluginKey.getState(state)?.undoManager;
  if (manager && manager.lastChange > 0) manager.lastChange = Date.now();
}

const isCheckboxToggle = (transaction: Transaction): boolean =>
  transaction.steps.length > 0 &&
  transaction.steps.every((step) => step instanceof AttrStep && step.attr === "checked");

interface SelectionPositions {
  anchor: number;
  head: number;
}

function readDomPositions(view: EditorView): SelectionPositions | null {
  const selection = view.dom.ownerDocument.getSelection?.();
  if (!selection?.anchorNode || !selection.focusNode) return null;
  if (!view.dom.contains(selection.anchorNode) || !view.dom.contains(selection.focusNode)) {
    return null;
  }
  try {
    return {
      anchor: view.posAtDOM(selection.anchorNode, selection.anchorOffset),
      head: view.posAtDOM(selection.focusNode, selection.focusOffset),
    };
  } catch {
    return null;
  }
}

function positionsMoved(before: SelectionPositions, after: SelectionPositions | null): boolean {
  return after !== null && (before.anchor !== after.anchor || before.head !== after.head);
}

function stepOutsideSelection(transaction: Transaction, selection: Selection): boolean {
  if (!selection.empty) return false;
  const pos = selection.from;
  return transaction.steps.some(
    (step) => step instanceof ReplaceStep && (pos < step.from || step.to < pos),
  );
}

type YUndoRedoStack = NonNullable<
  ReturnType<typeof yUndoPluginKey.getState>
>["undoManager"]["redoStack"];

interface CompositionSnapshot {
  doc: ProseMirrorNode;
  undoLength: number;
  redoStack: YUndoRedoStack;
}

interface PendingNav {
  selection: Selection;
  positions: SelectionPositions;
}

export interface UndoBoundariesOptions {
  /** State whose Yjs UndoManager owns this editor's history, when edited in a secondary editor. */
  target?: () => EditorState | null;
}

interface UndoBoundariesStorage {
  inUiBoundary: boolean;
  sealBefore: boolean;
  onPostTransaction: ((state: EditorState) => void) | null;
}

/**
 * Keeps each paste, drop, cut, cell move, table row insertion, stored-mark toggle and one-step
 * command its own Undo step in both Yjs (`Collaboration`) and ProseMirror (`history`) editors,
 * while holding an IME composition together across pauses longer than Yjs's capture timeout.
 */
export const UndoBoundaries = Extension.create<UndoBoundariesOptions, UndoBoundariesStorage>({
  name: "undoBoundaries",
  // Before every paste, drop, table and formatting handler (SlashMenu is 1100; FigureEvidence is
  // 200; Link, OrderedList, CodeBlock, Table, Pictures and TitleLine are 100), so handlers that
  // dispatch without uiEvent/paste metadata still stand as their own Undo step.
  priority: 1000,

  addOptions() {
    return { target: undefined };
  },

  addStorage() {
    return { inUiBoundary: false, sealBefore: false, onPostTransaction: null };
  },

  addProseMirrorPlugins() {
    const { storage, options } = this;
    const historyState = (state: EditorState): EditorState => options.target?.() ?? state;
    let viewRef: EditorView | null = null;
    let composing = false;
    let compositionCaptured = false;
    let compositionId: unknown = null;
    let compositionSnapshot: CompositionSnapshot | null = null;
    let compositionEndTimer: ReturnType<typeof setTimeout> | null = null;
    let boundaryTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingNav: PendingNav | null = null;
    let sealNextEdit = false;

    const clearBoundaryTimer = () => {
      if (boundaryTimer !== null) {
        clearTimeout(boundaryTimer);
        boundaryTimer = null;
      }
    };
    const clearPending = () => {
      clearBoundaryTimer();
      storage.inUiBoundary = false;
      storage.sealBefore = false;
    };
    const snapshotComposition = (state: EditorState) => {
      const manager = yUndoPluginKey.getState(historyState(state))?.undoManager;
      compositionSnapshot = {
        doc: state.doc,
        undoLength: manager?.undoStack.length ?? 0,
        redoStack: manager ? [...manager.redoStack] : [],
      };
    };
    const rollbackIfCancelled = (state: EditorState): boolean => {
      if (!compositionSnapshot || !state.doc.eq(compositionSnapshot.doc)) return false;
      const manager = yUndoPluginKey.getState(historyState(state))?.undoManager;
      if (manager) {
        if (manager.undoStack.length > compositionSnapshot.undoLength) {
          manager.undoStack.length = compositionSnapshot.undoLength;
        }
        manager.redoStack.splice(0, manager.redoStack.length, ...compositionSnapshot.redoStack);
        if (compositionCaptured) manager.stopCapturing();
      }
      compositionSnapshot = null;
      return true;
    };
    const finishComposition = () => {
      if (compositionEndTimer !== null) {
        clearTimeout(compositionEndTimer);
        compositionEndTimer = null;
      }
      if (viewRef && compositionSnapshot) {
        if (!rollbackIfCancelled(viewRef.state) && compositionCaptured) {
          stopYUndoCapturing(historyState(viewRef.state));
        }
      }
      composing = false;
      compositionCaptured = false;
      compositionId = null;
      compositionSnapshot = null;
    };
    const snapshotNav = (view: EditorView): PendingNav => ({
      selection: view.state.selection,
      positions: readDomPositions(view) ?? {
        anchor: view.state.selection.anchor,
        head: view.state.selection.head,
      },
    });
    const checkPendingNav = (view: EditorView, finish = false) => {
      if (!pendingNav) return;
      if (
        !view.state.selection.eq(pendingNav.selection) ||
        positionsMoved(pendingNav.positions, readDomPositions(view))
      ) {
        pendingNav = null;
        stopYUndoCapturing(historyState(view.state));
        sealNextEdit = true;
      } else if (finish) {
        pendingNav = null;
      }
    };
    const armBoundary = (waitForDomObserver = false) => {
      if (compositionEndTimer !== null) finishComposition();
      clearBoundaryTimer();
      pendingNav = null;
      storage.inUiBoundary = true;
      storage.sealBefore = false;
      if (waitForDomObserver) {
        // Native beforeinput mutations (e.g. Chromium deleteByCut) reach ProseMirror via
        // MutationObserver microtasks, so a microtask clear would expire too early.
        boundaryTimer = setTimeout(() => {
          boundaryTimer = null;
          storage.inUiBoundary = false;
        }, 0);
      } else {
        queueMicrotask(() => {
          if (boundaryTimer === null) storage.inUiBoundary = false;
        });
      }
    };
    const armSealBefore = () => {
      clearBoundaryTimer();
      storage.sealBefore = true;
      storage.inUiBoundary = false;
      queueMicrotask(() => {
        storage.sealBefore = false;
      });
    };

    storage.onPostTransaction = (state) => {
      if (compositionEndTimer !== null && compositionSnapshot) {
        rollbackIfCancelled(state);
      }
    };

    return [
      new Plugin({
        key: new PluginKey("undoBoundaries"),
        view(editorView) {
          viewRef = editorView;
          return {
            destroy() {
              viewRef = null;
              pendingNav = null;
              sealNextEdit = false;
              storage.onPostTransaction = null;
              clearPending();
              finishComposition();
            },
          };
        },
        props: {
          handleDOMEvents: {
            compositionstart(view) {
              if (compositionEndTimer !== null) finishComposition();
              pendingNav = null;
              sealNextEdit = false;
              composing = true;
              compositionCaptured = false;
              compositionId = null;
              snapshotComposition(view.state);
              return false;
            },
            compositionend(view) {
              rollbackIfCancelled(view.state);
              // Keep composing open past ProseMirror's 20 ms post-compositionend flush.
              if (compositionEndTimer !== null) clearTimeout(compositionEndTimer);
              compositionEndTimer = setTimeout(finishComposition, 30);
              return false;
            },
            mousedown(view) {
              if (!composing && !view.composing) {
                checkPendingNav(view);
                if (!pendingNav) pendingNav = snapshotNav(view);
              }
              return false;
            },
            mouseup(view) {
              if (!composing && !view.composing) checkPendingNav(view, true);
              return false;
            },
            keyup(view) {
              if (!composing && !view.composing) checkPendingNav(view, true);
              return false;
            },
            cut(view) {
              stopYUndoCapturing(historyState(view.state));
              armBoundary(true);
              return false;
            },
            beforeinput(view, event) {
              if (!composing && !view.composing) checkPendingNav(view, true);
              if (NATIVE_BOUNDARY_INPUTS.has(event.inputType)) {
                stopYUndoCapturing(historyState(view.state));
                armBoundary(true);
              }
              return false;
            },
          },
          handlePaste() {
            armBoundary();
            return false;
          },
          handleDrop() {
            armBoundary();
            return false;
          },
          handleTextInput(view) {
            if (!composing && !view.composing) checkPendingNav(view, true);
            clearPending();
            return false;
          },
          handleKeyDown(view, event) {
            if (
              !view.composing &&
              !event.isComposing &&
              event.keyCode !== 229 &&
              compositionEndTimer !== null
            ) {
              finishComposition();
            }
            clearPending();
            if (composing || view.composing || event.isComposing || event.keyCode === 229) {
              return false;
            }
            const mod = event.metaKey || event.ctrlKey;
            const key = event.key.toLowerCase();
            checkPendingNav(view, !NAVIGATION_KEYS.has(key));
            if (NAVIGATION_KEYS.has(key)) {
              pendingNav = snapshotNav(view);
            } else if (event.key === "Tab" && !mod && !event.altKey && isInTable(view.state)) {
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
          if (transaction.getMeta(ySyncPluginKey) || transaction.getMeta("fromMind")) return true;
          const trComp: unknown = transaction.getMeta("composition");
          if (compositionEndTimer !== null && trComp == null && transaction.getMeta("pointer")) {
            finishComposition();
          }
          const inComposition = composing || viewRef?.composing === true || trComp != null;
          if (!transaction.docChanged) {
            if (
              !inComposition &&
              ((transaction.selectionSet && !transaction.selection.eq(state.selection)) ||
                transaction.storedMarksSet)
            ) {
              clearPending();
              pendingNav = null;
              sealNextEdit = false;
              stopYUndoCapturing(historyState(state));
              closeHistory(transaction);
            }
            return true;
          }
          if (inComposition) {
            clearPending();
            pendingNav = null;
            sealNextEdit = false;
            if (
              compositionCaptured &&
              (composing || (trComp != null && trComp === compositionId))
            ) {
              keepYUndoCapturing(historyState(state));
            } else {
              if (!compositionSnapshot) snapshotComposition(state);
              stopYUndoCapturing(historyState(state));
              closeHistory(transaction);
              compositionCaptured = true;
              if (trComp != null) compositionId = trComp;
            }
            return true;
          }
          if (
            isUndoBoundaryTransaction(transaction) ||
            storage.inUiBoundary ||
            isCheckboxToggle(transaction)
          ) {
            clearPending();
            pendingNav = null;
            sealNextEdit = false;
            markUndoBoundary(transaction);
            stopYUndoCapturing(historyState(state));
            closeHistory(transaction);
            return true;
          }
          if (pendingNav && stepOutsideSelection(transaction, pendingNav.selection)) {
            sealNextEdit = true;
          }
          pendingNav = null;
          if (storage.sealBefore || sealNextEdit) {
            storage.sealBefore = false;
            sealNextEdit = false;
            stopYUndoCapturing(historyState(state));
            closeHistory(transaction);
          }
          return true;
        },
        appendTransaction: (transactions, _oldState, newState) => {
          if (yUndoPluginKey.getState(historyState(newState))) return null;
          if (!transactions.some((tr) => tr.getMeta(UNDO_BOUNDARY_META) === true)) return null;
          return closeHistory(newState.tr);
        },
      }),
    ];
  },

  onTransaction({ transaction }) {
    this.storage.onPostTransaction?.(this.editor.state);
    if (transaction.getMeta(UNDO_BOUNDARY_META) === true) {
      stopYUndoCapturing(this.options.target?.() ?? this.editor.state);
    }
  },
});

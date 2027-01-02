import { Extension, isMacOS } from "@tiptap/core";
import {
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
} from "@tiptap/pm/state";
import { CellSelection, deleteTable, selectedRect } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { pendingAtSelection } from "./proposalReview";

export const selectContentBlockKey = new PluginKey("selectContentBlock");

export function isProposalRejectShortcut(
  state: EditorState,
  event: KeyboardEvent,
  mac: boolean,
): boolean {
  return (
    event.key === "Backspace" &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    pendingAtSelection(state).length > 0
  );
}

export function deletingSide(event: KeyboardEvent, mac: boolean): "before" | "after" | null {
  const primary = mac ? event.metaKey : event.ctrlKey;
  const secondary = mac ? event.ctrlKey : event.metaKey;
  if (event.key === "Backspace" && event.shiftKey && primary && !secondary && !event.altKey)
    return null;
  if (event.key === "Backspace") return "before";
  if (event.key === "Delete") return "after";
  if (
    mac &&
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "h"
  )
    return "before";
  return null;
}

export function isHiddenBlock(view: EditorView, at: number): boolean {
  const node = view.nodeDOM(at);
  let element = node instanceof HTMLElement ? node : node?.parentElement;
  while (element && element !== view.dom) {
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    if (element.hidden || style?.display === "none" || style?.visibility === "hidden") return true;
    element = element.parentElement;
  }
  return false;
}

export function selectBeside(
  view: EditorView,
  side: "before" | "after",
  rendered: boolean,
  atVisibleEdge = false,
): boolean {
  const { state } = view;
  const { selection } = state;
  if (selection instanceof NodeSelection) {
    const block = selection.node;
    if (!block.isBlock || !block.isAtom) return false;
    if (rendered && isHiddenBlock(view, selection.from)) return true;
    const undo = yUndoPluginKey.getState(state)?.undoManager;
    undo?.stopCapturing();
    view.dispatch(state.tr.deleteSelection().scrollIntoView());
    undo?.stopCapturing();
    return true;
  }
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  const { $cursor } = selection;
  if (!$cursor?.parent.isTextblock || $cursor.depth === 0) return false;
  if (
    !atVisibleEdge &&
    (side === "before"
      ? $cursor.parentOffset !== 0
      : $cursor.parentOffset !== $cursor.parent.content.size)
  )
    return false;
  const cut = state.doc.resolve(side === "before" ? $cursor.before() : $cursor.after());
  const block = side === "before" ? cut.nodeBefore : cut.nodeAfter;
  if (!block?.isBlock || !block.isAtom) return false;
  const at = side === "before" ? cut.pos - block.nodeSize : cut.pos;
  if (rendered && isHiddenBlock(view, at)) return true;
  const undo = yUndoPluginKey.getState(state)?.undoManager;
  if (block.type.spec.emptyBlock) {
    undo?.stopCapturing();
    view.dispatch(state.tr.delete(at, at + block.nodeSize).scrollIntoView());
    undo?.stopCapturing();
    return true;
  }
  if (!NodeSelection.isSelectable(block)) return true;
  undo?.stopCapturing();
  view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, at)).scrollIntoView());
  return true;
}

export const SelectContentBlock = Extension.create({
  name: "selectContentBlock",
  priority: 1025,

  extendNodeSchema(extension) {
    return extension.name === "horizontalRule" ? { emptyBlock: true } : {};
  },

  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin({
        key: selectContentBlockKey,
        props: {
          handleKeyDown(view, event) {
            if (!editor.isEditable || view.composing || event.isComposing || event.keyCode === 229)
              return false;
            if (isProposalRejectShortcut(view.state, event, isMacOS())) return false;
            const side = deletingSide(event, isMacOS());
            if (side === null) return false;
            if (view.state.selection instanceof CellSelection) {
              const rect = selectedRect(view.state);
              if (
                rect.left === 0 &&
                rect.top === 0 &&
                rect.right === rect.map.width &&
                rect.bottom === rect.map.height
              ) {
                const undo = yUndoPluginKey.getState(view.state)?.undoManager;
                undo?.stopCapturing();
                const removed = deleteTable(view.state, view.dispatch);
                undo?.stopCapturing();
                return removed;
              }
            }
            return selectBeside(view, side, editor.isInitialized);
          },
        },
      }),
    ];
  },
});

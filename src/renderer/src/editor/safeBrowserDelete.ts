import { Extension } from "@tiptap/core";
import {
  deleteSelection,
  joinBackward,
  joinForward,
  selectNodeBackward,
  selectNodeForward,
} from "@tiptap/pm/commands";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { CellSelection, deleteCellSelection, deleteTable, selectedRect } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { applyTargetRangeDelete, readTargetRange } from "./hiddenProposalBeforeInput";
import {
  type DeleteUnit,
  inlineIn,
  textblockAt,
  visibleDeleteRange,
  visibleMap,
} from "./hiddenProposalRanges";
import { losslessDeleteCollapsed, losslessDeleteSelected } from "./losslessJoin";
import { hiddenProposalRanges } from "./proposalRewrites";
import { selectBeside } from "./selectContentBlock";

function deleteSpec(inputType: string): readonly [-1 | 1, DeleteUnit] | null {
  if (!inputType.startsWith("delete")) return null;
  return [
    inputType.includes("Forward") ? 1 : -1,
    inputType.includes("Word") ? "word" : inputType.includes("Line") ? "line" : "char",
  ];
}

function fallbackIntraRange(
  state: EditorView["state"],
  hidden: ReturnType<typeof hiddenProposalRanges>,
  dir: -1 | 1,
  unit: DeleteUnit,
): { from: number; to: number } | null {
  const { $from } = state.selection;
  const adjacent = dir === -1 ? $from.nodeBefore : $from.nodeAfter;
  const touchesAdjacent = Boolean(adjacent?.isInline && !adjacent.isText);
  const cur = textblockAt(state.doc, state.selection.from);
  if (!cur || (!touchesAdjacent && hidden.length === 0)) return null;
  const { text, starts, ends, indexAt } = visibleMap(cur, inlineIn(hidden, cur.start, cur.end));
  const [delStart, delEnd] = visibleDeleteRange(text, indexAt(state.selection.from), dir, unit);
  const from = starts[delStart];
  const to = ends[delEnd - 1];
  return delEnd > delStart && from !== undefined && to !== undefined ? { from, to } : null;
}

interface Span {
  from: number;
  to: number;
}

function atomScan(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): { hasAtom: boolean; firstAtom: Span | null; lastAtom: Span | null } {
  let hasAtom = false;
  let firstAtom: Span | null = null;
  let lastAtom: Span | null = null;
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isInline && !node.isText) {
      hasAtom = true;
      const span = { from: pos, to: pos + node.nodeSize };
      if (!firstAtom) firstAtom = span;
      lastAtom = span;
      return false;
    }
    return true;
  });
  return { hasAtom, firstAtom, lastAtom };
}

function runBoundaryDelete(view: EditorView, dir: -1 | 1, rendered: boolean): void {
  const { state } = view;
  const { selection } = state;
  const side = dir === -1 ? "before" : "after";
  const dispatch = view.dispatch.bind(view);
  if (selection instanceof CellSelection) {
    const { left, top, right, bottom, map } = selectedRect(state);
    if (left === 0 && top === 0 && right === map.width && bottom === map.height) {
      const undo = yUndoPluginKey.getState(state)?.undoManager;
      undo?.stopCapturing();
      deleteTable(state, dispatch);
      undo?.stopCapturing();
      return;
    }
    deleteCellSelection(state, dispatch);
    return;
  }
  if (selection instanceof NodeSelection) {
    if (selection.node.isBlock && selection.node.isAtom && selectBeside(view, side, rendered))
      return;
    deleteSelection(state, dispatch);
    return;
  }
  if (!selection.empty) {
    if (!losslessDeleteSelected(view)) deleteSelection(state, dispatch);
    return;
  }
  if (selectBeside(view, side, rendered) || losslessDeleteCollapsed(view, side)) return;
  if (dir === -1 ? joinBackward(state, dispatch, view) : joinForward(state, dispatch, view)) return;
  (dir === -1 ? selectNodeBackward : selectNodeForward)(state, dispatch, view);
}

function trimWordAtAtom(
  doc: ProseMirrorNode,
  from: number,
  to: number,
  dir: -1 | 1,
): { from: number; to: number } {
  const { firstAtom, lastAtom } = atomScan(doc, from, to);
  if (dir === 1 && firstAtom) {
    return firstAtom.from > from
      ? { from, to: firstAtom.from }
      : { from, to: Math.min(to, firstAtom.to) };
  }
  if (dir === -1 && lastAtom) {
    return lastAtom.to < to
      ? { from: lastAtom.to, to }
      : { from: Math.max(from, lastAtom.from), to };
  }
  return { from, to };
}

function handleSafeDeleteBeforeInput(
  view: EditorView,
  event: InputEvent,
  rendered: boolean,
): boolean {
  if (!view.editable || view.composing) return false;
  const spec = deleteSpec(event.inputType);
  if (!spec) return false;
  const [dir, unit] = spec;
  const { state } = view;
  const { doc, selection } = state;
  const target = readTargetRange(view, event);
  const hidden = hiddenProposalRanges(state);

  if (!(selection instanceof TextSelection)) {
    event.preventDefault();
    runBoundaryDelete(view, dir, rendered);
    return true;
  }

  if (!selection.empty) {
    const crossesBlocks = !selection.$from.sameParent(selection.$to);
    const touchesHidden = hidden.some((h) => h.from < selection.to && h.to > selection.from);
    const { hasAtom } = atomScan(doc, selection.from, selection.to);
    if (!crossesBlocks && !touchesHidden && !hasAtom) return false;
    event.preventDefault();
    if (touchesHidden && applyTargetRangeDelete(view, hidden, target, dir, unit, rendered)) {
      return true;
    }
    runBoundaryDelete(view, dir, rendered);
    return true;
  }

  const { $from } = selection;
  const atEdge =
    $from.parent.isTextblock &&
    (dir === -1 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size);
  const targetCrossesBlocks =
    target !== null && !doc.resolve(target.from).sameParent(doc.resolve(target.to));

  if (atEdge) {
    event.preventDefault();
    if (hidden.length > 0 && applyTargetRangeDelete(view, hidden, target, dir, unit, rendered)) {
      return true;
    }
    runBoundaryDelete(view, dir, rendered);
    return true;
  }

  let from: number;
  let to: number;
  if (targetCrossesBlocks && target && $from.parent.isTextblock) {
    from = dir === 1 ? Math.max(target.from, $from.start()) : $from.start();
    to = dir === 1 ? $from.end() : Math.min(target.to, $from.end());
    if (to <= from) {
      event.preventDefault();
      runBoundaryDelete(view, dir, rendered);
      return true;
    }
  } else if (target && target.to > target.from) {
    ({ from, to } = target);
  } else {
    const range = fallbackIntraRange(state, hidden, dir, unit);
    if (!range) return false;
    ({ from, to } = range);
  }

  const touchesHidden = hidden.some((h) => h.from < to && h.to > from);
  const { hasAtom } = atomScan(doc, from, to);
  if (!targetCrossesBlocks && !touchesHidden && !hasAtom) return false;

  event.preventDefault();
  if (unit === "word" && hasAtom) ({ from, to } = trimWordAtAtom(doc, from, to, dir));
  if (touchesHidden && applyTargetRangeDelete(view, hidden, { from, to }, dir, unit, rendered))
    return true;
  if (to > from) {
    const tr = state.tr.delete(from, to);
    const marks = doc.resolve(from).marksAcross(doc.resolve(to));
    if (marks) tr.ensureMarks(marks);
    view.dispatch(tr.scrollIntoView());
  }
  return true;
}

/**
 * Guards every browser `beforeinput` deletion so Chromium never merges Blocks or rewrites inline
 * atoms or hidden words directly in the DOM. Deletions inside a single textblock without inline
 * atoms or hidden words stay the browser's, and composing stays untouched.
 */
export const SafeBrowserDelete = Extension.create({
  name: "safeBrowserDelete",
  priority: 85,
  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin({
        key: new PluginKey("safeBrowserDelete"),
        props: {
          handleDOMEvents: {
            beforeinput(view, event) {
              return handleSafeDeleteBeforeInput(view, event, editor.isInitialized);
            },
          },
        },
      }),
    ];
  },
});

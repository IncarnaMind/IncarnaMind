import { type EditorState, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { applyVisibleDelete, HIDDEN_EDIT_META } from "./hiddenProposalActions";
import {
  type DeleteUnit,
  deleteVisibleBetween,
  type HiddenProposalRange,
  inlineIn,
  textblockAt,
  visibleMap,
  visibleMarksAcross,
} from "./hiddenProposalRanges";

export function readTargetRange(
  view: EditorView,
  event: InputEvent,
): { from: number; to: number } | null {
  const range = event.getTargetRanges?.()[0];
  if (!range) return null;
  try {
    const a = view.posAtDOM(range.startContainer, range.startOffset);
    const b = view.posAtDOM(range.endContainer, range.endOffset);
    return { from: Math.min(a, b), to: Math.max(a, b) };
  } catch {
    return null;
  }
}

export function atVisibleEdge(
  state: EditorState,
  hidden: readonly HiddenProposalRange[],
  dir: -1 | 1,
): boolean {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  const cur = textblockAt(doc, selection.from);
  if (!cur) return false;
  const { text, indexAt } = visibleMap(cur, inlineIn(hidden, cur.start, cur.end));
  const index = indexAt(selection.from);
  return dir === -1 ? index === 0 : index === text.length;
}

export function visibleDeleteKeyDir(
  state: EditorState,
  hidden: readonly HiddenProposalRange[],
  event: KeyboardEvent,
  mac: boolean,
): -1 | 1 | null {
  const key = event.key.toLowerCase();
  if (mac && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    if (key === "h") return -1;
    if (key === "d") return 1;
  }
  if (event.key === "Backspace" || event.key === "Delete") {
    const modified = event.altKey || event.ctrlKey || event.metaKey;
    if (!modified || !state.selection.empty) return event.key === "Backspace" ? -1 : 1;
    if (event.shiftKey) return null;
    if (mac) {
      if (event.altKey && !event.metaKey && !event.ctrlKey) {
        const dir: -1 | 1 = event.key === "Backspace" ? -1 : 1;
        return atVisibleEdge(state, hidden, dir) ? dir : null;
      }
      if (
        ((event.metaKey && !event.ctrlKey && !event.altKey && event.key === "Delete") ||
          (event.ctrlKey && event.altKey && !event.metaKey && event.key === "Backspace")) &&
        atVisibleEdge(state, hidden, 1)
      )
        return 1;
      return null;
    }
    if (
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      event.key === "Delete" &&
      atVisibleEdge(state, hidden, 1)
    )
      return 1;
    return null;
  }
  if (
    mac &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.code === "KeyD" || key === "d") &&
    atVisibleEdge(state, hidden, 1)
  )
    return 1;
  return null;
}

/** Handles a `beforeinput` deletion using the browser's exact `getTargetRanges()` range when available. */
export function applyTargetRangeDelete(
  view: EditorView,
  hidden: readonly HiddenProposalRange[],
  target: { from: number; to: number } | null,
  dir: -1 | 1,
  unit: DeleteUnit,
  rendered = false,
): boolean {
  const { state } = view;
  const { doc, selection } = state;
  // Chromium can report a range ending before an invisible original, then remove it with the Block.
  if (
    atVisibleEdge(state, hidden, dir) &&
    applyVisibleDelete(view, hidden, dir, unit === "line" ? "line" : "char", undefined, rendered)
  )
    return true;
  if (!target || target.from === target.to)
    return applyVisibleDelete(view, hidden, dir, unit, undefined, rendered);
  const $from = doc.resolve(target.from);
  const $to = doc.resolve(target.to);
  if ($from.sameParent($to)) {
    const cur = textblockAt(doc, target.from);
    if (!cur) return false;
    const inline = inlineIn(hidden, cur.start, cur.end);
    if (!inline.some((h) => h.from <= target.to && h.to >= target.from)) return false;
    const tr = state.tr;
    if (!deleteVisibleBetween(tr, target.from, target.to, inline))
      return applyVisibleDelete(view, hidden, dir, unit, undefined, rendered);
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(target.from))).setMeta(
      HIDDEN_EDIT_META,
      true,
    );
    const marks = visibleMarksAcross(doc, target.from, target.to, inline);
    if (marks) tr.ensureMarks(marks);
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  if (!hidden.some((h) => h.from < target.to && h.to > target.from)) return false;
  return selection.empty ? applyVisibleDelete(view, hidden, dir, unit, undefined, rendered) : false;
}

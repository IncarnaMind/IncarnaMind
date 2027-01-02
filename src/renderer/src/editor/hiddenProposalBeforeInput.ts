import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { applyVisibleDelete, HIDDEN_EDIT_META } from "./hiddenProposalActions";
import {
  type DeleteUnit,
  deleteVisibleBetween,
  type HiddenProposalRange,
  inlineIn,
  textblockAt,
  visibleMap,
} from "./hiddenProposalRanges";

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
  if (selection.empty) {
    const cur = textblockAt(doc, selection.from);
    if (cur) {
      const { text, indexAt } = visibleMap(cur, inlineIn(hidden, cur.start, cur.end));
      const index = indexAt(selection.from);
      if (
        (dir === -1 ? index === 0 : index === text.length) &&
        applyVisibleDelete(
          view,
          hidden,
          dir,
          unit === "line" ? "line" : "char",
          undefined,
          rendered,
        )
      )
        return true;
    }
  }
  if (!target || target.from === target.to)
    return applyVisibleDelete(view, hidden, dir, unit, undefined, rendered);
  const $from = doc.resolve(target.from);
  const $to = doc.resolve(target.to);
  if ($from.sameParent($to)) {
    const cur = textblockAt(doc, target.from);
    if (!cur) return false;
    const inline = inlineIn(hidden, cur.start, cur.end);
    if (!inline.some((h) => h.from < target.to && h.to > target.from)) return false;
    const tr = state.tr;
    if (!deleteVisibleBetween(tr, target.from, target.to, inline))
      return applyVisibleDelete(view, hidden, dir, unit, undefined, rendered);
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(target.from))).setMeta(
      HIDDEN_EDIT_META,
      true,
    );
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  if (!hidden.some((h) => h.from < target.to && h.to > target.from)) return false;
  return selection.empty ? applyVisibleDelete(view, hidden, dir, unit, undefined, rendered) : false;
}

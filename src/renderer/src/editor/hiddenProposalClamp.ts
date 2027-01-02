import { type EditorState, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { type HiddenProposalRange, textblockAt } from "./hiddenProposalRanges";

export function clampHiddenSelection(
  before: EditorState,
  state: EditorState,
  hidden: readonly HiddenProposalRange[],
  isUndoRedo = false,
): Transaction | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection)) {
    if (!isUndoRedo) return null;
    const whole = hidden.find(
      (h) => h.kind === "block" && selection.from >= h.from && selection.to <= h.to,
    );
    if (!whole) return null;
  } else if (!selection.empty && !isUndoRedo) {
    return null;
  }
  const movingLeft =
    !isUndoRedo && before.selection.empty && before.selection.from > selection.from;
  const scan = (start: number, dir: -1 | 1): Selection | null => {
    let at = start;
    while (at >= 0 && at <= doc.content.size) {
      const found = Selection.findFrom(doc.resolve(at), dir, true);
      if (!found) return null;
      const hit = hidden.find(
        (h) => h.kind === "block" && found.from >= h.from && found.from <= h.to,
      );
      if (!hit) return found;
      const nextAt = dir === -1 ? hit.from : hit.to;
      if (nextAt === at) return null;
      at = nextAt;
    }
    return null;
  };
  const inlineHitAt = (at: number) =>
    hidden.find((h) => {
      if (h.kind !== "inline") return false;
      if (at > h.from && at < h.to) return true;
      if (at !== h.from) return false;
      const cur = textblockAt(doc, h.from);
      return cur !== null && h.from === cur.start;
    });
  const blockHitAt = (at: number) =>
    hidden.find((h) => h.kind === "block" && at >= h.from && at <= h.to);
  const nearestBlockExit = (at: number, hit: HiddenProposalRange, left: boolean) => {
    const prev = scan(hit.from, -1);
    const next = scan(hit.to, 1);
    if (isUndoRedo) {
      return prev && next
        ? Math.abs(next.from - at) <= Math.abs(at - prev.from)
          ? next
          : prev
        : (next ?? prev);
    }
    return left ? (prev ?? next) : (next ?? prev);
  };
  const clampPoint = (at: number, left: boolean): Selection | null => {
    const inlineHit = inlineHitAt(at);
    if (inlineHit) {
      if (left) {
        const cur = textblockAt(doc, inlineHit.from);
        if (cur && inlineHit.from === cur.start) {
          const prev = Selection.findFrom(doc.resolve(cur.pos), -1, true);
          if (prev) return prev;
        } else {
          return TextSelection.create(doc, inlineHit.from);
        }
      }
      return TextSelection.create(doc, inlineHit.to);
    }
    const blockHit = blockHitAt(at);
    return blockHit ? nearestBlockExit(at, blockHit, left) : null;
  };
  if (selection.empty || !(selection instanceof TextSelection)) {
    const next = clampPoint(selection.from, movingLeft);
    return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
  }
  const anchorMoved = clampPoint(selection.anchor, false);
  const headMoved = clampPoint(selection.head, false);
  if (!anchorMoved && !headMoved) return null;
  const sameBlock =
    blockHitAt(selection.anchor) !== undefined &&
    blockHitAt(selection.anchor) === blockHitAt(selection.head);
  if (sameBlock) {
    const next = headMoved ?? anchorMoved;
    return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
  }
  const nextAnchor = anchorMoved ? anchorMoved.from : selection.anchor;
  const nextHead = headMoved ? headMoved.from : selection.head;
  return state.tr
    .setSelection(TextSelection.between(doc.resolve(nextAnchor), doc.resolve(nextHead)))
    .setMeta("addToHistory", false);
}

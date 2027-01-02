import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { type HiddenProposalRange, textblockAt } from "./hiddenProposalRanges";

export interface FoldedRange {
  pos: number;
  end: number;
}

const hiddenInlineAt = (
  doc: ProseMirrorNode,
  at: number,
  hidden: readonly HiddenProposalRange[],
): HiddenProposalRange | undefined =>
  hidden.find((h) => {
    if (h.kind !== "inline") return false;
    if (at > h.from && at < h.to) return true;
    if (at !== h.from) return false;
    const cur = textblockAt(doc, h.from);
    return cur !== null && h.from === cur.start;
  });

const hiddenContainerAt = (
  at: number,
  hidden: readonly HiddenProposalRange[],
  folded: readonly FoldedRange[],
): { from: number; to: number } | null => {
  const f = folded.find((r) => at > r.pos && at < r.end);
  if (f) return { from: f.pos, to: f.end };
  const b = hidden.find((h) => h.kind === "block" && at >= h.from && at <= h.to);
  return b ? { from: b.from, to: b.to } : null;
};

/** Whether `at` is shown by both folded-Answer and hidden-Proposal visibility rules. */
export function isPositionShown(
  doc: ProseMirrorNode,
  at: number,
  hidden: readonly HiddenProposalRange[],
  folded: readonly FoldedRange[],
): boolean {
  return (
    hiddenContainerAt(at, hidden, folded) === null && hiddenInlineAt(doc, at, hidden) === undefined
  );
}

const nearestOf = (
  at: number,
  left: Selection | null,
  right: Selection | null,
): Selection | null => {
  if (!left) return right;
  if (!right) return left;
  return Math.abs(at - left.from) <= Math.abs(right.from - at) ? left : right;
};

const scanShown = (
  doc: ProseMirrorNode,
  start: number,
  dir: -1 | 1,
  hidden: readonly HiddenProposalRange[],
  folded: readonly FoldedRange[],
): Selection | null => {
  let at = start;
  while (at >= 0 && at <= doc.content.size) {
    const found = Selection.findFrom(doc.resolve(at), dir, true);
    if (!found) return null;
    const container = hiddenContainerAt(found.from, hidden, folded);
    if (container) {
      const nextAt = dir === -1 ? container.from : container.to;
      if (nextAt === at) return null;
      at = nextAt;
      continue;
    }
    const inline = hiddenInlineAt(doc, found.from, hidden);
    if (inline) {
      const cur = textblockAt(doc, inline.from);
      if (dir === 1) {
        let pos = inline.to;
        while (hiddenInlineAt(doc, pos, hidden)) {
          const hit = hiddenInlineAt(doc, pos, hidden);
          if (!hit || hit.to <= pos) break;
          pos = hit.to;
        }
        if (isPositionShown(doc, pos, hidden, folded)) return TextSelection.create(doc, pos);
        const nextAt = cur ? cur.pos + cur.node.nodeSize : pos + 1;
        if (nextAt === at) return null;
        at = nextAt;
        continue;
      }
      if (cur && inline.from > cur.start) {
        let pos = inline.from;
        while (hiddenInlineAt(doc, pos, hidden)) {
          const hit = hiddenInlineAt(doc, pos, hidden);
          if (!hit || hit.from >= pos) break;
          pos = hit.from;
        }
        if (isPositionShown(doc, pos, hidden, folded)) return TextSelection.create(doc, pos);
      }
      const nextAt = cur ? cur.pos : inline.from - 1;
      if (nextAt === at) return null;
      at = nextAt;
      continue;
    }
    return found;
  }
  return null;
};

/** Moves a single hidden position to a shown text place, returning null when already shown. */
export function clampPointToShown(
  doc: ProseMirrorNode,
  at: number,
  movingLeft: boolean,
  hidden: readonly HiddenProposalRange[],
  folded: readonly FoldedRange[],
  isUndoRedo: boolean,
): Selection | null {
  const inline = hiddenInlineAt(doc, at, hidden);
  if (inline) {
    const cur = textblockAt(doc, inline.from);
    let spanFrom = inline.from;
    let spanTo = inline.to;
    for (const h of hidden) {
      if (h.kind !== "inline") continue;
      if (cur && (h.from < cur.start || h.to > cur.end)) continue;
      if (h.to === spanFrom) spanFrom = h.from;
      if (h.from === spanTo) spanTo = h.to;
    }
    const leftExit =
      cur && spanFrom > cur.start && isPositionShown(doc, spanFrom, hidden, folded)
        ? TextSelection.create(doc, spanFrom)
        : cur
          ? scanShown(doc, cur.pos, -1, hidden, folded)
          : null;
    const rightExit = isPositionShown(doc, spanTo, hidden, folded)
      ? TextSelection.create(doc, spanTo)
      : cur
        ? scanShown(doc, cur.pos + cur.node.nodeSize, 1, hidden, folded)
        : null;
    if (isUndoRedo) return nearestOf(at, leftExit, rightExit);
    return movingLeft ? (leftExit ?? rightExit) : (rightExit ?? leftExit);
  }
  const container = hiddenContainerAt(at, hidden, folded);
  if (!container) return null;
  const leftExit = scanShown(doc, container.from, -1, hidden, folded);
  const rightExit = scanShown(doc, container.to, 1, hidden, folded);
  if (isUndoRedo) return nearestOf(at, leftExit, rightExit);
  return movingLeft ? (leftExit ?? rightExit) : (rightExit ?? leftExit);
}

/** Clamps an Undo/Redo selection so no endpoint rests inside folded or hidden Proposal text. */
export function clampUndoRedoSelection(
  state: EditorState,
  hidden: readonly HiddenProposalRange[],
  folded: readonly FoldedRange[],
): Transaction | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection)) {
    const whole =
      folded.find((r) => selection.from >= r.pos && selection.to <= r.end) ??
      hidden.find((h) => h.kind === "block" && selection.from >= h.from && selection.to <= h.to);
    if (!whole) return null;
    const from = "pos" in whole ? whole.pos : whole.from;
    const to = "end" in whole ? whole.end : whole.to;
    const next = nearestOf(
      selection.from,
      scanShown(doc, from, -1, hidden, folded),
      scanShown(doc, to, 1, hidden, folded),
    );
    return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
  }
  if (selection.empty) {
    const next = clampPointToShown(doc, selection.from, false, hidden, folded, true);
    return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
  }
  const anchorMoved = clampPointToShown(doc, selection.anchor, false, hidden, folded, true);
  const headMoved = clampPointToShown(doc, selection.head, false, hidden, folded, true);
  if (!anchorMoved && !headMoved) return null;
  const anchorBox = hiddenContainerAt(selection.anchor, hidden, folded);
  const headBox = hiddenContainerAt(selection.head, hidden, folded);
  if (anchorBox && headBox && anchorBox.from === headBox.from && anchorBox.to === headBox.to) {
    const next = headMoved ?? anchorMoved;
    return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
  }
  const nextAnchor = anchorMoved ? anchorMoved.from : selection.anchor;
  const nextHead = headMoved ? headMoved.from : selection.head;
  return state.tr
    .setSelection(TextSelection.between(doc.resolve(nextAnchor), doc.resolve(nextHead)))
    .setMeta("addToHistory", false);
}

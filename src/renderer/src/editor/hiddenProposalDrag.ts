import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import { dropPoint } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { PROPOSAL_ATTRIBUTE, PROPOSAL_DELETE_MARK } from "../../../core/api";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { HIDDEN_EDIT_META } from "./hiddenProposalActions";
import {
  deleteVisibleBetween,
  type HiddenProposalRange,
  inlineIn,
  textblockAt,
} from "./hiddenProposalRanges";
import { hiddenRemovedIds } from "./proposalReview";

function maxDepth(fragment: Fragment, side: "start" | "end"): number {
  let depth = 0;
  let current = fragment;
  while (current.childCount > 0) {
    const edge = side === "start" ? current.firstChild : current.lastChild;
    if (!edge || edge.isLeaf) break;
    depth += 1;
    current = edge.content;
  }
  return depth;
}

function dropHiddenNodes(fragment: Fragment, hiddenIds: ReadonlySet<string>): Fragment {
  const kept: ProseMirrorNode[] = [];
  fragment.forEach((node) => {
    const prop = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
    if (prop?.kind === "delete" && hiddenIds.has(prop.id)) return;
    if (node.isText) {
      const hidden = node.marks.some((mark) => {
        if (mark.type.name !== PROPOSAL_DELETE_MARK) return false;
        const ref = readProposalRef(mark.attrs);
        return !!ref && hiddenIds.has(ref.id);
      });
      if (!hidden) kept.push(node);
      return;
    }
    if (node.isLeaf) {
      kept.push(node);
      return;
    }
    const children = dropHiddenNodes(node.content, hiddenIds);
    if (node.content.size > 0 && children.size === 0) return;
    kept.push(node.copy(children));
  });
  return Fragment.fromArray(kept);
}

function stripHiddenForMove(slice: Slice, hiddenIds: ReadonlySet<string>): Slice {
  if (hiddenIds.size === 0) return slice;
  const content = dropHiddenNodes(slice.content, hiddenIds);
  if (content.childCount === 0) return Slice.empty;
  return new Slice(
    content,
    Math.min(slice.openStart, maxDepth(content, "start")),
    Math.min(slice.openEnd, maxDepth(content, "end")),
  );
}

function jumpOutOfHidden(
  doc: ProseMirrorNode,
  pos: number,
  hidden: readonly HiddenProposalRange[],
): number {
  const cur = textblockAt(doc, pos);
  if (!cur) return pos;
  for (const h of inlineIn(hidden, cur.start, cur.end)) {
    if ((pos > h.from && pos < h.to) || (pos === h.from && h.from === cur.start)) return h.to;
  }
  return pos;
}

/**
 * Moves only the visible words when a dragged inline TextSelection spans hidden Proposal text,
 * keeping the hidden original and its pending/applying change intact in place. Returns false for
 * copying drags, whole-Block moves, or selections that do not overlap hidden text.
 */
export function moveVisibleSelection(
  view: EditorView,
  event: DragEvent,
  slice: Slice,
  hidden: readonly HiddenProposalRange[],
): boolean {
  const { state } = view;
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || selection.empty) return false;
  if (!selection.$from.sameParent(selection.$to)) return false;
  const cur = textblockAt(doc, selection.from);
  if (!cur) return false;
  const inline = inlineIn(hidden, cur.start, cur.end);
  if (!inline.some((h) => h.from < selection.to && h.to > selection.from)) return false;

  const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (!coords) return true;
  if (coords.pos >= selection.from && coords.pos <= selection.to) return true;

  const cleaned = stripHiddenForMove(slice, hiddenRemovedIds(state));
  if (cleaned.size === 0) return true;

  const safeTarget = jumpOutOfHidden(doc, coords.pos, hidden);
  const rawDropAt = dropPoint(doc, safeTarget, cleaned) ?? safeTarget;

  const tr = state.tr;
  if (!deleteVisibleBetween(tr, selection.from, selection.to, inline)) return true;

  const insertPos = tr.mapping.map(rawDropAt);
  const isNode =
    cleaned.openStart === 0 && cleaned.openEnd === 0 && cleaned.content.childCount === 1;
  const beforeInsert = tr.doc;
  if (isNode && cleaned.content.firstChild) {
    tr.replaceRangeWith(insertPos, insertPos, cleaned.content.firstChild);
  } else {
    tr.replaceRange(insertPos, insertPos, cleaned);
  }
  if (tr.doc.eq(beforeInsert)) return true;

  const insertedEnd = Math.min(tr.mapping.map(rawDropAt), tr.doc.content.size);
  const $pos = tr.doc.resolve(Math.min(insertPos, tr.doc.content.size));
  const single = isNode ? cleaned.content.firstChild : null;
  if (single && NodeSelection.isSelectable(single) && $pos.nodeAfter?.sameMarkup(single)) {
    tr.setSelection(new NodeSelection($pos));
  } else {
    const end = Math.max(insertPos, insertedEnd);
    tr.setSelection(
      end > insertPos
        ? TextSelection.between(tr.doc.resolve(insertPos), tr.doc.resolve(end))
        : Selection.near(tr.doc.resolve(end), -1),
    );
  }
  view.focus();
  view.dispatch(tr.setMeta(HIDDEN_EDIT_META, true).setMeta("uiEvent", "drop").scrollIntoView());
  return true;
}

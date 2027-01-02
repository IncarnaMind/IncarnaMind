/**
 * Editing commands that treat hidden Proposal stretches as zero-width: block joins, visible-only
 * deletions, Enter at a hidden boundary, and visible text insertion/replacement.
 */
import { Fragment, type Node as ProseMirrorNode, type Slice } from "@tiptap/pm/model";
import { type EditorState, TextSelection } from "@tiptap/pm/state";
import { canJoin, liftTarget } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { PROPOSAL_DELETE_MARK, PROPOSAL_INSERT_MARK } from "../../../core/api";
import {
  adjacentVisible,
  blockProposalAt,
  type DeleteUnit,
  deleteVisibleBetween,
  type HiddenProposalRange,
  inlineIn,
  type TextblockRef,
  textblockAt,
  visibleDeleteRange,
  visibleMap,
  visibleMarksAcross,
} from "./hiddenProposalRanges";
import { PROPOSAL_CARRIED_META } from "./proposalTyping";
import { selectBeside } from "./selectContentBlock";

export const HIDDEN_EDIT_META = "hiddenProposalEdit";

const cleanMarks = (state: EditorState, pos: number) =>
  (state.storedMarks ?? state.doc.resolve(pos).marks()).filter(
    (m) => m.type.name !== PROPOSAL_DELETE_MARK && m.type.name !== PROPOSAL_INSERT_MARK,
  );

function hiddenStartJump(
  state: EditorState,
  pos: number,
  hidden: readonly HiddenProposalRange[],
): number | null {
  const cur = textblockAt(state.doc, pos);
  if (!cur) return null;
  for (const h of inlineIn(hidden, cur.start, cur.end)) {
    if ((pos > h.from && pos < h.to) || (pos === h.from && h.from === cur.start)) return h.to;
  }
  return null;
}

function targetCanHold(target: ProseMirrorNode, source: ProseMirrorNode): boolean {
  const stripped: ProseMirrorNode[] = [];
  for (let i = 0; i < source.childCount; i++) {
    const child = source.child(i);
    if (
      child.marks.some(
        (m) =>
          (m.type.name === PROPOSAL_DELETE_MARK || m.type.name === PROPOSAL_INSERT_MARK) &&
          !target.type.allowsMarkType(m.type),
      )
    ) {
      return false;
    }
    stripped.push(child.mark(target.type.allowedMarks(child.marks)));
  }
  return target.type.validContent(target.content.append(Fragment.from(stripped)));
}

function joinVisibleBlocks(
  view: EditorView,
  cur: TextblockRef,
  hidden: readonly HiddenProposalRange[],
  dir: -1 | 1,
): boolean {
  const { state } = view;
  const { sibling, crossedHiddenBlock } = adjacentVisible(state.doc, cur, hidden, dir);
  if (!sibling) {
    if (dir === -1 && cur.listItemPos !== null && !blockProposalAt(state.doc, cur.start)) {
      const range = state.doc.resolve(cur.start).blockRange(state.doc.resolve(cur.end));
      const depth = range ? liftTarget(range) : null;
      if (range && depth !== null) {
        view.dispatch(state.tr.lift(range, depth).setMeta(HIDDEN_EDIT_META, true).scrollIntoView());
      }
    }
    return true;
  }
  const target = dir === -1 ? sibling : cur;
  const source = dir === -1 ? cur : sibling;
  const tProp = blockProposalAt(state.doc, target.start);
  const sProp = blockProposalAt(state.doc, source.start);
  if (sProp?.kind === "delete") return true;
  if (
    (tProp || sProp) &&
    (!tProp || !sProp || tProp.id !== sProp.id || tProp.kind !== sProp.kind)
  ) {
    return true;
  }
  if (!targetCanHold(target.node, source.node)) return true;
  const leading = inlineIn(hidden, source.start, source.end).find((h) => h.from === source.start);
  const tr = state.tr;
  let at = target.end;
  if (!crossedHiddenBlock) {
    const joinPos = source.listItemPos ?? source.pos;
    if (!canJoin(state.doc, joinPos)) return true;
    tr.join(joinPos, source.listItemPos !== null ? 2 : 1);
  } else {
    const removeFrom = source.listItemPos ?? source.pos;
    const removeNode = state.doc.nodeAt(removeFrom);
    if (!removeNode) return true;
    tr.delete(removeFrom, removeFrom + removeNode.nodeSize);
    at = tr.mapping.map(target.end);
    tr.insert(at, source.node.content).setMeta(PROPOSAL_CARRIED_META, true);
  }
  const caret = target.node.content.size === 0 && leading ? at + (leading.to - leading.from) : at;
  view.dispatch(
    tr
      .setSelection(TextSelection.create(tr.doc, caret))
      .setMeta(HIDDEN_EDIT_META, true)
      .scrollIntoView(),
  );
  return true;
}

export function applyVisibleDelete(
  view: EditorView,
  hidden: readonly HiddenProposalRange[],
  dir: -1 | 1,
  unit: DeleteUnit,
  uiEvent?: string,
  rendered = false,
): boolean {
  const { state } = view;
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection)) return false;
  if (!selection.empty) {
    if (!selection.$from.sameParent(selection.$to)) return false;
    const cur = textblockAt(doc, selection.from);
    if (!cur) return false;
    const inline = inlineIn(hidden, cur.start, cur.end);
    if (!inline.some((h) => h.from < selection.to && h.to > selection.from)) return false;
    const tr = state.tr;
    if (!deleteVisibleBetween(tr, selection.from, selection.to, inline)) return true;
    const marks = visibleMarksAcross(doc, selection.from, selection.to, inline);
    if (marks) tr.ensureMarks(marks);
    tr.setMeta(HIDDEN_EDIT_META, true);
    if (uiEvent) tr.setMeta("uiEvent", uiEvent);
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  const cur = textblockAt(doc, selection.from);
  if (!cur) return false;
  const inline = inlineIn(hidden, cur.start, cur.end);
  const { text, starts, ends, indexAt } = visibleMap(cur, inline);
  const visIdx = indexAt(selection.from);
  const atEdge = (dir === -1 && visIdx === 0) || (dir === 1 && visIdx === text.length);
  const adj = atEdge ? adjacentVisible(doc, cur, hidden, dir) : null;
  const touches =
    (inline.length > 0 && (unit !== "char" || atEdge)) ||
    inline.some((h) =>
      dir === -1
        ? h.to === selection.from || (selection.from > h.from && selection.from < h.to)
        : h.from === selection.from || (selection.from > h.from && selection.from < h.to),
    ) ||
    (adj !== null &&
      (adj.crossedHiddenBlock ||
        (adj.sibling !== null && inlineIn(hidden, adj.sibling.start, adj.sibling.end).length > 0)));
  if (!touches) return false;
  if (
    atEdge &&
    unit !== "line" &&
    inline.length > 0 &&
    !adj?.crossedHiddenBlock &&
    selectBeside(view, dir === -1 ? "before" : "after", rendered, true)
  )
    return true;
  if (atEdge) return unit === "line" ? true : joinVisibleBlocks(view, cur, hidden, dir);

  const [delStart, delEnd] = visibleDeleteRange(text, visIdx, dir, unit);
  const docFrom = starts[delStart];
  const docTo = ends[delEnd - 1];
  if (delEnd <= delStart || docFrom === undefined || docTo === undefined) return true;
  const tr = state.tr;
  if (!deleteVisibleBetween(tr, docFrom, docTo, inline)) return true;
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(docFrom))).setMeta(
    HIDDEN_EDIT_META,
    true,
  );
  const marks = visibleMarksAcross(doc, docFrom, docTo, inline);
  if (marks) tr.ensureMarks(marks);
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function pasteIntoVisibleSelection(
  view: EditorView,
  hidden: readonly HiddenProposalRange[],
  slice: Slice,
): boolean {
  const { state } = view;
  const { selection, doc } = state;
  if (
    !(selection instanceof TextSelection) ||
    selection.empty ||
    !selection.$from.sameParent(selection.$to)
  ) {
    return false;
  }
  const cur = textblockAt(doc, selection.from);
  if (!cur) return false;
  const inline = inlineIn(hidden, cur.start, cur.end);
  if (!inline.some((h) => h.from < selection.to && h.to > selection.from)) return false;
  const tr = state.tr;
  deleteVisibleBetween(tr, selection.from, selection.to, inline);
  const insertPos =
    inline.find((h) => h.from <= selection.from && h.to > selection.from)?.to ?? selection.from;
  const at = tr.mapping.map(insertPos);
  tr.setSelection(TextSelection.create(tr.doc, at));
  tr.replaceSelection(slice)
    .setMeta(HIDDEN_EDIT_META, true)
    .setMeta("paste", true)
    .setMeta("uiEvent", "paste");
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function enterAtHidden(view: EditorView, hidden: readonly HiddenProposalRange[]): boolean {
  const { state } = view;
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || !selection.$from.sameParent(selection.$to)) {
    return false;
  }
  const cur = textblockAt(doc, selection.from);
  if (!cur) return false;
  const inline = inlineIn(hidden, cur.start, cur.end);
  if (inline.length === 0) return false;
  const overlaps =
    !selection.empty && inline.some((h) => h.from < selection.to && h.to > selection.from);
  const atVisualStart = selection.empty && visibleMap(cur, inline).indexAt(selection.from) === 0;
  if (!atVisualStart && !overlaps) return false;
  const paragraph = state.schema.nodes.paragraph;
  if (!paragraph) return false;
  if (atVisualStart) {
    const insertPos = cur.listItemPos ?? cur.pos;
    const blank =
      cur.listItemPos !== null
        ? doc.nodeAt(cur.listItemPos)?.type.createAndFill(null, paragraph.create())
        : paragraph.create();
    if (!blank) return false;
    const caret = hiddenStartJump(state, selection.from, hidden) ?? selection.from;
    const tr = state.tr.insert(insertPos, blank);
    view.dispatch(
      tr
        .setSelection(TextSelection.create(tr.doc, caret + blank.nodeSize))
        .setMeta(HIDDEN_EDIT_META, true)
        .scrollIntoView(),
    );
    return true;
  }
  const tr = state.tr;
  deleteVisibleBetween(tr, selection.from, selection.to, inline);
  const splitAt = tr.mapping.map(
    inline.find((h) => h.from <= selection.from && h.to > selection.from)?.to ?? selection.from,
  );
  tr.split(splitAt);
  tr.setSelection(TextSelection.near(tr.doc.resolve(splitAt + 2))).setMeta(HIDDEN_EDIT_META, true);
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function insertVisibleText(
  view: EditorView,
  hidden: readonly HiddenProposalRange[],
  text: string,
  from = view.state.selection.from,
  to = view.state.selection.to,
): boolean {
  const { state } = view;
  const { doc } = state;
  if (from === to) {
    const jump =
      hiddenStartJump(state, from, hidden) ??
      (!view.composing &&
      text.length > 0 &&
      hidden.some((h) => h.kind === "inline" && h.to === from)
        ? from
        : null);
    if (jump === null) return false;
    const tr = state.tr;
    if (text.length > 0) {
      tr.insert(jump, state.schema.text(text, cleanMarks(state, jump))).setSelection(
        TextSelection.create(tr.doc, jump + text.length),
      );
    } else {
      tr.setSelection(TextSelection.create(doc, jump)).setStoredMarks(cleanMarks(state, jump));
    }
    view.dispatch(tr.setMeta(HIDDEN_EDIT_META, true).scrollIntoView());
    return true;
  }
  if (!doc.resolve(from).sameParent(doc.resolve(to))) return false;
  const cur = textblockAt(doc, from);
  if (!cur) return false;
  const inline = inlineIn(hidden, cur.start, cur.end);
  if (!inline.some((h) => h.from < to && h.to > from)) return false;
  const tr = state.tr;
  deleteVisibleBetween(tr, from, to, inline);
  const insertPos = inline.find((h) => h.from <= from && h.to > from)?.to ?? from;
  const at = tr.mapping.map(insertPos);
  if (text.length > 0) {
    tr.insert(at, state.schema.text(text, cleanMarks(state, insertPos))).setSelection(
      TextSelection.create(tr.doc, at + text.length),
    );
  } else {
    tr.setSelection(TextSelection.create(tr.doc, at)).setStoredMarks(cleanMarks(state, insertPos));
  }
  view.dispatch(tr.setMeta(HIDDEN_EDIT_META, true).scrollIntoView());
  return true;
}

import type { Editor } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  BLOCK_ID_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../../core/api";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { flushDomObserver } from "./domObserver";
import { isHiddenBlock } from "./selectContentBlock";

const placeholders = new WeakMap<Editor, ReadonlySet<string>>();

export function takeCompositionPlaceholders(editor: Editor): ReadonlySet<string> {
  const ids = placeholders.get(editor) ?? new Set<string>();
  placeholders.delete(editor);
  return ids;
}

function isWaiting(node: ProseMirrorNode): boolean {
  return (
    !!readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]) ||
    node.marks.some(
      (mark) =>
        (mark.type.name === PROPOSAL_INSERT_MARK || mark.type.name === PROPOSAL_DELETE_MARK) &&
        !!readProposalRef(mark.attrs),
    )
  );
}

function hasWaiting(node: ProseMirrorNode): boolean {
  let found = false;
  const check = (each: ProseMirrorNode) => {
    if (isWaiting(each)) found = true;
    return !found;
  };
  if (check(node)) node.descendants(check);
  return found;
}

type PieceSelection = NodeSelection | TextSelection;

function selectedPieces(state: EditorState): PieceSelection | null {
  const { selection, doc } = state;
  if (selection instanceof NodeSelection) return selection;
  if (
    !(selection instanceof TextSelection) ||
    selection.empty ||
    !selection.$from.sameParent(selection.$to)
  )
    return null;
  let found = false;
  let other = false;
  doc.nodesBetween(selection.from, selection.to, (node, pos) => {
    if (node.isText) other = true;
    else if (node.isInline) {
      if (node.type.spec.atom && pos >= selection.from && pos + node.nodeSize <= selection.to)
        found = true;
      else other = true;
      return false;
    }
    return !other;
  });
  return found && !other ? selection : null;
}

function nearWaiting(state: EditorState, selection: PieceSelection): boolean {
  const { doc } = state;
  const inline = !(selection instanceof NodeSelection && selection.node.isBlock);
  let waiting = false;
  for (let depth = selection.$from.depth; depth > 0; depth--) {
    if (readProposalAttribute(selection.$from.node(depth).attrs[PROPOSAL_ATTRIBUTE])) return true;
  }
  doc.nodesBetween(
    Math.max(0, selection.from - 1),
    Math.min(doc.content.size, selection.to + 1),
    (node) => {
      if (inline && node.isBlock) {
        if (isWaiting(node)) waiting = true;
      } else if (hasWaiting(node)) waiting = true;
      return !waiting;
    },
  );
  return waiting;
}

const WRITING_CODE =
  /^(?:Key[A-Z]|Digit[0-9]|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Comma|Equal|ParenLeft|ParenRight|Hash|Star)|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|IntlBackslash|IntlRo|IntlYen|Semicolon|Quote|Comma|Period|Slash)$/;

function writingKey(event: KeyboardEvent): boolean {
  return (
    event.keyCode === 229 &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    WRITING_CODE.test(event.code)
  );
}

function onlyParagraph(state: EditorState, selection: PieceSelection): boolean {
  if (selection.$from.parent.type.name !== "paragraph") return false;
  let count = 0;
  state.doc.descendants((node) => {
    if (node.isTextblock) count++;
    return count < 2;
  });
  return count === 1;
}

function textBeside(view: EditorView, at: number, direction: -1 | 1): number | null {
  const { doc } = view.state;
  const from = direction === 1 ? at : 0;
  const to = direction === 1 ? doc.content.size : at;
  let found: number | null = null;
  if (from >= to) return null;
  doc.nodesBetween(from, to, (node, pos) => {
    if (direction === 1 && found !== null) return false;
    if (isWaiting(node)) return false;
    if (!node.isTextblock) return true;
    if (
      pos >= from &&
      pos + node.nodeSize <= to &&
      !node.type.spec.code &&
      !hasWaiting(node) &&
      !isHiddenBlock(view, pos)
    )
      found = direction === 1 ? pos + 1 : pos + node.nodeSize - 1;
    return false;
  });
  return found;
}

function beside(view: EditorView, selection: PieceSelection, id: string, direct: boolean) {
  const { state } = view;
  const paragraph = state.schema.nodes.paragraph;
  if (!paragraph) return null;
  const $from = selection.$from;
  const block = selection instanceof NodeSelection && selection.node.isBlock;
  let insideWaiting = false;
  for (let depth = $from.depth; depth > 0; depth--) {
    if (readProposalAttribute($from.node(depth).attrs[PROPOSAL_ATTRIBUTE])) insideWaiting = true;
  }
  if (!direct && !block && !insideWaiting) {
    const after = selection.$to.nodeAfter;
    const before = $from.nodeBefore;
    const at =
      !after || !isWaiting(after)
        ? selection.to
        : !before || !isWaiting(before)
          ? selection.from
          : null;
    if (at !== null) {
      const marks = state.doc
        .resolve(at)
        .marks()
        .filter(
          (mark) =>
            mark.type.name !== PROPOSAL_INSERT_MARK && mark.type.name !== PROPOSAL_DELETE_MARK,
        );
      return state.tr.setSelection(TextSelection.create(state.doc, at)).setStoredMarks(marks);
    }
  }
  let before = block ? selection.from : $from.before($from.depth);
  let after = block ? selection.to : $from.after($from.depth);
  for (let depth = $from.depth; depth > 0; depth--) {
    if (readProposalAttribute($from.node(depth).attrs[PROPOSAL_ATTRIBUTE])) {
      before = $from.before(depth);
      after = $from.after(depth);
    }
  }
  const nearby = textBeside(view, after, 1) ?? textBeside(view, before, -1);
  if (nearby !== null) return state.tr.setSelection(TextSelection.create(state.doc, nearby));
  let position = after;
  for (;;) {
    const $at = state.doc.resolve(position);
    const index = $at.index();
    if ($at.parent.canReplaceWith(index, index, paragraph)) {
      const tr = state.tr.insert(position, paragraph.create({ [BLOCK_ID_ATTRIBUTE]: id }));
      return tr.setSelection(TextSelection.create(tr.doc, position + 1));
    }
    if ($at.depth === 0) return null;
    position = $at.after($at.depth);
  }
}

function prepareGapCursor(editor: Editor, view: EditorView, beforePrepare: () => void): boolean {
  if (!view.editable || view.composing || !(view.state.selection instanceof GapCursor)) {
    return false;
  }
  flushDomObserver(view);
  const { state } = view;
  if (!(state.selection instanceof GapCursor)) return false;
  const { $from } = state.selection;
  const textNode = state.schema.nodes.text;
  if (!textNode) return false;
  const wrapping = $from.parent.contentMatchAt($from.index()).findWrapping(textNode);
  if (!wrapping?.length) return false;
  const id = crypto.randomUUID();
  let frag = Fragment.empty;
  for (let i = wrapping.length - 1; i >= 0; i--) {
    const type = wrapping[i];
    if (!type) return false;
    const attrs =
      i === wrapping.length - 1 && type.name === "paragraph" ? { [BLOCK_ID_ATTRIBUTE]: id } : null;
    const created = type.createAndFill(attrs, frag);
    if (!created) return false;
    frag = Fragment.from(created);
  }
  beforePrepare();
  const tr = state.tr.replace($from.pos, $from.pos, new Slice(frag, 0, 0));
  tr.setSelection(TextSelection.near(tr.doc.resolve($from.pos + 1)));
  view.dispatch(tr.scrollIntoView());
  if (wrapping.at(-1)?.name === "paragraph") placeholders.set(editor, new Set([id]));
  if (view.hasFocus()) view.focus();
  return false;
}

export function compositionSelectionPlugin(editor: Editor, beforePrepare: () => void): Plugin {
  const prepare = (view: EditorView, direct: boolean) => {
    if (!view.editable || view.composing) return false;
    if (view.state.selection instanceof GapCursor) {
      return prepareGapCursor(editor, view, beforePrepare);
    }
    const selected = selectedPieces(view.state);
    if (!selected) return false;
    if (
      direct &&
      selected instanceof NodeSelection &&
      selected.node.type.name === "picture" &&
      view.state.doc.childCount === 1 &&
      !nearWaiting(view.state, selected)
    )
      return false;
    if (
      direct &&
      !(selected instanceof NodeSelection && selected.node.isBlock) &&
      nearWaiting(view.state, selected) &&
      onlyParagraph(view.state, selected)
    )
      return false;
    flushDomObserver(view);
    const { state } = view;
    const selection = selectedPieces(state);
    if (!selection?.eq(selected)) return false;
    if (
      selection instanceof NodeSelection &&
      selected instanceof NodeSelection &&
      !selection.node.eq(selected.node)
    )
      return false;
    const existing = new Set<string>();
    state.doc.descendants((node) => {
      const id = node.attrs[BLOCK_ID_ATTRIBUTE];
      if (typeof id === "string") existing.add(id);
    });
    const paragraph = state.schema.nodes.paragraph;
    const id = crypto.randomUUID();
    const $from = selection.$from;
    const block = selection instanceof NodeSelection && selection.node.isBlock;
    const replaceable = block
      ? !!paragraph && $from.parent.canReplaceWith($from.index(), selection.$to.index(), paragraph)
      : $from.parent.canReplace($from.index(), selection.$to.index());
    const keep = nearWaiting(state, selection) || !replaceable || (direct && block);
    let tr = keep ? beside(view, selection, id, direct) : state.tr;
    if (!tr) return false;
    beforePrepare();
    if (!keep) {
      if (block && paragraph) {
        tr = tr.replaceSelectionWith(paragraph.create({ [BLOCK_ID_ATTRIBUTE]: id }));
        tr.setSelection(TextSelection.create(tr.doc, selection.from + 1));
      } else {
        tr = tr.deleteSelection();
      }
    }
    view.dispatch(tr.scrollIntoView());
    const created = new Set<string>();
    view.state.doc.descendants((node) => {
      const each = node.attrs[BLOCK_ID_ATTRIBUTE];
      if (
        node.type.name === "paragraph" &&
        !node.content.size &&
        typeof each === "string" &&
        !existing.has(each)
      )
        created.add(each);
    });
    placeholders.set(editor, created);
    if (view.hasFocus()) view.focus();
    return false;
  };
  return new Plugin({
    key: new PluginKey("compositionSelection"),
    props: {
      handleDOMEvents: {
        keydown(view, event) {
          if (writingKey(event)) prepare(view, false);
          return false;
        },
        compositionstart(view) {
          return prepare(view, true);
        },
      },
    },
  });
}

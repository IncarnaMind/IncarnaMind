import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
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

const placeholders = new WeakMap<Editor, ReadonlySet<string>>();

export function takeCompositionPlaceholders(editor: Editor): ReadonlySet<string> {
  const ids = placeholders.get(editor) ?? new Set<string>();
  placeholders.delete(editor);
  return ids;
}

function hasWaiting(node: ProseMirrorNode): boolean {
  let found = false;
  const check = (each: ProseMirrorNode) => {
    if (
      readProposalAttribute(each.attrs[PROPOSAL_ATTRIBUTE]) ||
      each.marks.some(
        (mark) =>
          (mark.type.name === PROPOSAL_INSERT_MARK || mark.type.name === PROPOSAL_DELETE_MARK) &&
          readProposalRef(mark.attrs),
      )
    )
      found = true;
    return !found;
  };
  if (check(node)) node.descendants(check);
  return found;
}

function nearWaiting(state: EditorState, selection: NodeSelection): boolean {
  const { doc } = state;
  let waiting = false;
  for (let depth = selection.$from.depth; depth > 0; depth--) {
    if (readProposalAttribute(selection.$from.node(depth).attrs[PROPOSAL_ATTRIBUTE])) return true;
  }
  doc.nodesBetween(
    Math.max(0, selection.from - 1),
    Math.min(doc.content.size, selection.to + 1),
    (node) => {
      if (hasWaiting(node)) waiting = true;
      return !waiting;
    },
  );
  return waiting;
}

const WRITING_CODE =
  /^(?:Key[A-Z]|Digit[0-9]|Numpad[0-9]|NumpadAdd|NumpadSubtract|NumpadMultiply|NumpadDivide|NumpadDecimal|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|IntlBackslash|IntlRo|IntlYen|Semicolon|Quote|Comma|Period|Slash)$/;

function writingKey(event: KeyboardEvent): boolean {
  return (
    event.keyCode === 229 &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    WRITING_CODE.test(event.code)
  );
}

function beside(state: EditorState, selection: NodeSelection, id: string) {
  const paragraph = state.schema.nodes.paragraph;
  if (!paragraph) return null;
  const $from = selection.$from;
  let before = selection.node.isBlock ? selection.from : $from.before($from.depth);
  let after = selection.node.isBlock ? selection.to : $from.after($from.depth);
  for (let depth = $from.depth; depth > 0; depth--) {
    if (readProposalAttribute($from.node(depth).attrs[PROPOSAL_ATTRIBUTE])) {
      before = $from.before(depth);
      after = $from.after(depth);
    }
  }
  const next = state.doc.resolve(after).nodeAfter;
  if (next?.isTextblock && !hasWaiting(next))
    return state.tr.setSelection(TextSelection.create(state.doc, after + 1));
  const previous = state.doc.resolve(before).nodeBefore;
  if (previous?.isTextblock && !hasWaiting(previous))
    return state.tr.setSelection(TextSelection.create(state.doc, before - 1));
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

export function compositionSelectionPlugin(editor: Editor, beforePrepare: () => void): Plugin {
  const prepare = (view: EditorView) => {
    if (!view.editable || view.composing || !(view.state.selection instanceof NodeSelection))
      return false;
    const selected = view.state.selection;
    flushDomObserver(view);
    const { state } = view;
    const selection = state.selection;
    if (
      !(selection instanceof NodeSelection) ||
      !selection.eq(selected) ||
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
    const replaceable = selection.node.isBlock
      ? !!paragraph && $from.parent.canReplaceWith($from.index(), selection.$to.index(), paragraph)
      : $from.parent.canReplace($from.index(), selection.$to.index());
    const keep = nearWaiting(state, selection) || !replaceable;
    let tr = keep ? beside(state, selection, id) : state.tr;
    if (!tr) return false;
    beforePrepare();
    if (!keep) {
      if (selection.node.isBlock && paragraph) {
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
          if (writingKey(event)) prepare(view);
          return false;
        },
        compositionstart: prepare,
      },
    },
  });
}

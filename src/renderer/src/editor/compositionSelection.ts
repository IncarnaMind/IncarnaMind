import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { AllSelection, NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import {
  BLOCK_ID_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../../core/api";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";

const placeholders = new WeakMap<Editor, ReadonlySet<string>>();
const PREPARED_KINDS = new Set([
  "documentChip",
  "picture",
  "chart",
  "tableOfContents",
  "wordBlock",
  "bulletList",
]);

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

function needsPreparation(state: EditorState): boolean {
  const { selection, doc } = state;
  if (selection.empty) return false;
  const { $from, $to } = selection;
  if (
    ($from.parent.isTextblock && hasWaiting($from.parent)) ||
    ($from.nodeBefore?.isBlock && hasWaiting($from.nodeBefore)) ||
    ($to.nodeAfter?.isBlock && hasWaiting($to.nodeAfter))
  )
    return false;
  let waiting = false;
  doc.nodesBetween(
    Math.max(0, selection.from - 1),
    Math.min(doc.content.size, selection.to + 1),
    (node) => {
      if (hasWaiting(node)) waiting = true;
      return !waiting;
    },
  );
  if (waiting) return false;
  if (selection instanceof NodeSelection) return PREPARED_KINDS.has(selection.node.type.name);
  if (!(selection instanceof TextSelection) && !(selection instanceof AllSelection)) return false;
  let atom = false;
  let unsupported = false;
  doc.nodesBetween(selection.from, selection.to, (node) => {
    if (node.isAtom && !node.isText) {
      if (PREPARED_KINDS.has(node.type.name)) atom = true;
      else unsupported = true;
    } else if (
      node.isBlock &&
      !node.isTextblock &&
      node.type.name !== "listItem" &&
      !PREPARED_KINDS.has(node.type.name)
    ) {
      unsupported = true;
    }
    return !unsupported;
  });
  return (
    !unsupported &&
    (selection instanceof AllSelection || atom || !selection.$from.sameParent(selection.$to))
  );
}

export function compositionSelectionPlugin(editor: Editor): Plugin {
  const prepare = (view: EditorView) => {
  if (!view.editable || view.composing) return false;
  const { state } = view;
  if (!needsPreparation(state)) return false;
  const { selection } = state;
  const existing = new Set<string>();
  state.doc.descendants((node) => {
    const id = node.attrs[BLOCK_ID_ATTRIBUTE];
    if (typeof id === "string") existing.add(id);
  });
  const paragraph = state.schema.nodes.paragraph;
  let tr = state.tr;
  if (selection instanceof NodeSelection && selection.node.isBlock && paragraph) {
    const id = crypto.randomUUID();
    tr = tr.replaceSelectionWith(paragraph.create({ [BLOCK_ID_ATTRIBUTE]: id }));
    tr.setSelection(TextSelection.create(tr.doc, selection.from + 1));
  } else {
    tr = tr.deleteSelection();
  }
  view.dispatch(tr.scrollIntoView());
  const created = new Set<string>();
  view.state.doc.descendants((node) => {
    const id = node.attrs[BLOCK_ID_ATTRIBUTE];
    if (
      node.type.name === "paragraph" &&
      !node.content.size &&
      typeof id === "string" &&
      !existing.has(id)
    ) {
      created.add(id);
    }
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
          if (event.keyCode === 229 && event.code === "KeyC" && !event.ctrlKey && !event.altKey && !event.metaKey && view.state.selection instanceof NodeSelection) prepare(view);
          return false;
        },
        compositionstart: prepare,
      },
    },
  });
}

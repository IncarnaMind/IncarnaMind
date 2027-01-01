import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { BLOCK_ID_ATTRIBUTE } from "../../../core/api";

const placeholders = new WeakMap<Editor, ReadonlySet<string>>();

export function takeCompositionPlaceholders(editor: Editor): ReadonlySet<string> {
  const ids = placeholders.get(editor) ?? new Set<string>();
  placeholders.delete(editor);
  return ids;
}

function needsPreparation(state: EditorState): boolean {
  const { selection, doc } = state;
  if (selection.empty) return false;
  if (!(selection instanceof TextSelection) || !selection.$from.sameParent(selection.$to))
    return true;
  let atom = false;
  doc.nodesBetween(selection.from, selection.to, (node) => {
    if (node.isAtom && !node.isText) atom = true;
    return !atom;
  });
  return atom;
}

export function compositionSelectionPlugin(editor: Editor): Plugin {
  return new Plugin({
    key: new PluginKey("compositionSelection"),
    props: {
      handleDOMEvents: {
        compositionstart(view) {
          if (!view.editable || view.composing) return false;
          const selected = view.state.selection;
          // These selections keep their existing handling until their native redraw is stable.
          if (
            selected instanceof CellSelection ||
            (selected instanceof NodeSelection && selected.node.type.name === "blockMath")
          )
            return false;
          if (view.hasFocus()) view.focus();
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
        },
      },
    },
  });
}

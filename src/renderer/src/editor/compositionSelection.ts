import type { Editor } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import { BLOCK_ID_ATTRIBUTE } from "../../../core/api";

const placeholders = new WeakMap<Editor, string>();

export function takeCompositionPlaceholder(editor: Editor): string | null {
  const id = placeholders.get(editor) ?? null;
  placeholders.delete(editor);
  return id;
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
          if (view.hasFocus()) view.focus();
          const { state } = view;
          if (!needsPreparation(state)) return false;
          const { selection } = state;
          const paragraph = state.schema.nodes.paragraph;
          let tr = state.tr;
          if (selection instanceof NodeSelection && selection.node.isBlock && paragraph) {
            const id = crypto.randomUUID();
            placeholders.set(editor, id);
            tr = tr.replaceSelectionWith(paragraph.create({ [BLOCK_ID_ATTRIBUTE]: id }));
            tr.setSelection(TextSelection.create(tr.doc, selection.from + 1));
          } else {
            tr = tr.deleteSelection();
          }
          view.dispatch(tr.scrollIntoView());
          if (view.hasFocus()) view.focus();
          return false;
        },
      },
    },
  });
}

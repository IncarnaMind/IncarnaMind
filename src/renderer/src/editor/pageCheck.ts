import type { Editor } from "@tiptap/core";
import { asOneStep, offerEditorUndo } from "./editorUndo";

/** Writes the User's word that a scanned quote matches its page (#535), as one step they can undo. */
export function confirmPage(editor: Editor, write: () => void): void {
  asOneStep(editor, write);
  offerEditorUndo(editor, (t) => t("citation.pageChecked.undo"));
}

/**
 * AI › Explain on a selection (#2348): asks the User's own AI to explain what is selected in a
 * Note, leaving the Note as it is (#3612).
 */
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { needsAnAi } from "../editWithAi";
import { languageNow, translateNow } from "../i18n";
import { refuseLongSelection } from "../noteAskSelection";
import { askFromSelection, noteAskShownNow } from "../ownAiInNote";
import { useAppStore } from "../store";
import { selectionForEdit } from "./editSelection";
import { closeSelectionMenu } from "./selectionDismissal";
import { handSelectionToOwnAi } from "./selectionToOwnAi";

/**
 * Asks the User's own AI to explain what is selected in a Note. False when nothing is selected.
 */
export async function explainSelection(editor: Editor, mindId: string): Promise<boolean> {
  if (editor.isDestroyed) return false;
  const selection = selectionForEdit(editor.state);
  if (!selection) return false;
  // An agent that runs in the background answers under the Note's input (#3627).
  if (noteAskShownNow(mindId)) {
    const went = await askFromSelection(
      editor.state,
      mindId,
      translateNow("noteAsk.action.explain"),
      { kind: "selection", action: "explain", interfaceLanguage: languageNow() },
    );
    if (went === "started" || went === "problem" || went === "busy") {
      closeSelectionMenu(editor);
      return true;
    }
  }
  if (refuseLongSelection(selection.text, useAppStore.getState().reportError, true)) {
    closeSelectionMenu(editor);
    return true;
  }
  // With only their own AI, it explains in its reply there (#3612). As a change handed over
  // does, the selection closes at its end: nothing here answers over the words.
  closeSelectionMenu(editor);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, selection.range.to)),
  );
  if ((await handSelectionToOwnAi(selection, mindId, "explain")) === "none") {
    needsAnAi(mindId, selection, "menu");
  }
  return true;
}

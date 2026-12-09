import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { useEffect, useState } from "react";
import { holdSelection } from "../../editor/heldSelection";
import { selectedForRequest } from "../../ownAiInNote";

/**
 * Tracks the Note's selected quote for the own-AI input and keeps the selection visibly held
 * while focus leaves the editor to type a request about those words (#565, #4256).
 */
export function useNoteSelectionQuote(editor: Editor, going: boolean) {
  const [quote, setQuote] = useState(() => selectedForRequest(editor.state)?.quote ?? "");
  const [whole, setWhole] = useState(false);

  useEffect(() => {
    const follow = ({ transaction }: { transaction: Transaction }) => {
      setQuote(selectedForRequest(editor.state)?.quote ?? "");
      // Only the User's own selecting brings a quote back: the selection a change to the text moves
      // is still the one sent or put away.
      if (!transaction.docChanged) setWhole(false);
    };
    editor.on("selectionUpdate", follow);
    return () => {
      editor.off("selectionUpdate", follow);
    };
  }, [editor]);

  const activeQuote = whole || going ? "" : quote;
  useEffect(() => {
    if (activeQuote === "") return;
    holdSelection(editor, true, "note-ask");
    return () => holdSelection(editor, false, "note-ask");
  }, [editor, activeQuote]);

  return { activeQuote, whole, setWhole };
}

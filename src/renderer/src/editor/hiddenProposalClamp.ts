import { type EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { HiddenProposalRange } from "./hiddenProposalRanges";
import { foldedAnswerRanges } from "./questionFold";
import { clampPointToShown, clampUndoRedoSelection } from "./shownCaretClamp";

export function clampHiddenSelection(
  before: EditorState,
  state: EditorState,
  hidden: readonly HiddenProposalRange[],
  isUndoRedo = false,
): Transaction | null {
  const folded = foldedAnswerRanges(state);
  if (isUndoRedo) return clampUndoRedoSelection(state, hidden, folded);
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const movingLeft = before.selection.empty && before.selection.from > selection.from;
  const next = clampPointToShown(doc, selection.from, movingLeft, hidden, folded, false);
  return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
}

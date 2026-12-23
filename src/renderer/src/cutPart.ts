import type { Editor } from "@tiptap/core";
import { cutRange } from "./cutRange";
import type { ShownClaim } from "./editor/claimChecks";
import { holdsWordValue } from "./editor/wordValues";
import { notFoundAt, offersFixes, offersNotFound, uncoveredOf } from "./unsupportedFixes";

/**
 * Whether the card offers Cut the unsupported part: never in a sentence with a Word file's value,
 * or in a footnote's, which Edit with AI doesn't change (#4978).
 */
export const offersCut = (editor: Editor, claim: ShownClaim): boolean =>
  offersFixes(editor, claim) &&
  uncoveredOf(claim) !== null &&
  !claim.footnote &&
  !holdsWordValue(editor.state.doc, claim.sentence);

/** Whether a sentence nothing backs can be removed whole, never with a Word file's value in what goes (#4978). */
export const offersCutSentence = (editor: Editor, claim: ShownClaim): boolean =>
  offersNotFound(editor, claim) &&
  !holdsWordValue(editor.state.doc, cutRange(editor.state.doc, claim.sentence));

/** The sentence the selection is in that can be removed whole, for ⌘K; null for none. */
export const cuttableSentenceAt = (editor: Editor): ShownClaim | null => {
  const claim = notFoundAt(editor);
  return claim && offersCutSentence(editor, claim) ? claim : null;
};

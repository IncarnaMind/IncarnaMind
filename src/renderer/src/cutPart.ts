import type { Editor } from "@tiptap/core";
import type { ShownClaim } from "./editor/claimChecks";
import { holdsWordValue } from "./editor/wordValues";
import { offersFixes, uncoveredOf } from "./unsupportedFixes";

/** Whether the card offers Cut the unsupported part, never in a sentence with a Word file's value (#4978). */
export const offersCut = (editor: Editor, claim: ShownClaim): boolean =>
  offersFixes(editor, claim) &&
  uncoveredOf(claim) !== null &&
  !holdsWordValue(editor.state.doc, claim.sentence);

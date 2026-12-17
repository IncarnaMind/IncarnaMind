/**
 * Whose words are in a Block a Proposal adds whole (#4392). When its Reject keeps the words the
 * User typed in it, only those marked as AI text (`GENERATED_MARK`) are the change's: what Reject
 * takes out, what its card quotes and counts, and what the Note underlines. Otherwise every word
 * in it is.
 */
import * as Y from "yjs";
import { type ProposalRef, WORD_CHANGE_ID } from "../core/api";
import { collectStagedOrAiSpans, type StagedClockRanges } from "./proposalRollbackText";

const NONE: StagedClockRanges = new Map();

/** Whether a Yjs Block holds words marked as AI text, at any depth. */
export const holdsAiWords = (node: Y.XmlElement | Y.XmlText): boolean =>
  node instanceof Y.XmlText
    ? collectStagedOrAiSpans(node, NONE).length > 0
    : node.toArray().some((child) => !(child instanceof Y.XmlHook) && holdsAiWords(child));

/**
 * Whether a Reject of what `ref` adds can keep the words the User typed in it, as one of words
 * keeps them (`resolveProposalText`): not when its target says it takes something out (`addOnly`
 * holds those that don't, `addOnlyTargets`), since what it writes over the User's text may copy
 * their words, nor from a Word file, which marks none of its words as the AI's. One made before
 * targets were recorded keeps them when what it adds still holds words marked as the AI's
 * (`holdsAi`), as main kept a list's items.
 */
export function keepsTypedWords(
  ref: ProposalRef,
  addOnly: ReadonlySet<string>,
  holdsAi: () => boolean,
): boolean {
  if (ref.id.startsWith(WORD_CHANGE_ID)) return false;
  return ref.target === undefined ? holdsAi() : addOnly.has(ref.target);
}

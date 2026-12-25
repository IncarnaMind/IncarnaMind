import { keepRecordCites } from "../../../shared/claimChecks";
import { judgedWhole, keepCheckAsView } from "../../../shared/claimParts";
import { sameWords } from "../../../shared/raisedWords";
import type { ClaimCheckAttributes } from "../../api";
import { askedOf } from "./checkingMark";
import {
  type MarkedSentence,
  markSentence,
  marksOfElement,
  type SelectedSentence,
} from "./sentences";

type Place = Pick<SelectedSentence, "element" | "from" | "to">;

const marksAt = ({ element, from, to }: Place): MarkedSentence[] =>
  marksOfElement(element).filter((mark) => mark.from < to && mark.to > from);

/**
 * A result as it lands on `earlier`, the sentence's mark until now, with what the User keeps as
 * their own view still kept (#5185): only their own Check again takes that away, by starting a
 * mark that holds none. A result on the whole sentence is kept for its figures only when they all
 * were, as it says something of the other words too.
 */
export function withViewsKept(
  earlier: ClaimCheckAttributes,
  landed: ClaimCheckAttributes,
): ClaimCheckAttributes {
  if (earlier.kept) return keepRecordCites(keepCheckAsView(landed), landed.recordCites);
  const figures = earlier.figures ?? [];
  const kept = new Set(figures.filter((figure) => figure.kept).map((figure) => figure.id));
  if (kept.size === 0 || (judgedWhole(landed) && kept.size < figures.length)) return landed;
  return keepRecordCites(keepCheckAsView(landed, kept), landed.recordCites);
}

/** `markSentence` with a result, which leaves what the User keeps of the same words kept. */
export function landResult({ element, from, to }: Place, result: ClaimCheckAttributes): void {
  const earlier = marksAt({ element, from, to }).filter(({ check }) => sameWords(check, result));
  markSentence(
    element,
    from,
    to,
    earlier.reduce((landed, { check }) => withViewsKept(check, landed), result),
  );
}

/** Whether the User keeps the sentence as it reads now, or a figure of it, as their own view. */
export const viewKept = (sentence: SelectedSentence): boolean =>
  marksAt(sentence).some(
    ({ check }) =>
      askedOf(check, sentence) &&
      (check.kept === true || check.figures?.some((figure) => figure.kept) === true),
  );

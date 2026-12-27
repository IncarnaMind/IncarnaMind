import type * as Y from "yjs";
import { keepRecordCites } from "../../../shared/claimChecks";
import { checkWithParts, judgedWhole, keepCheckAsView } from "../../../shared/claimParts";
import { sameWords } from "../../../shared/raisedWords";
import type { ClaimCheckAttributes, TextStretch } from "../../api";
import { askedOf } from "./checkingMark";
import {
  everySentence,
  type MarkedSentence,
  markedSentences,
  markSentence,
  marksOfElement,
  type SelectedSentence,
  selectedSentences,
  updateChecks,
} from "./sentences";

type Place = Pick<SelectedSentence, "element" | "from" | "to">;

const marksAt = ({ element, from, to }: Place): MarkedSentence[] =>
  marksOfElement(element).filter((mark) => mark.from < to && mark.to > from);

/**
 * A result as it lands on `earlier`, the sentence's mark until now, with what the User keeps as
 * their own view still kept (#5185): only their own Check again takes that away, by starting a
 * mark that holds none or by `takeViewsBack`. A result on the whole sentence is kept for its figures only when they all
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

const holdsView = (check: ClaimCheckAttributes): boolean =>
  check.kept === true || check.figures?.some((figure) => figure.kept) === true;

/** Whether the User keeps the sentence as it reads now, or a figure of it, as their own view. */
export const viewKept = (sentence: SelectedSentence): boolean =>
  marksAt(sentence).some(({ check }) => askedOf(check, sentence) && holdsView(check));

function unkept<T extends { kept?: true }>(judged: T): T {
  const rest = { ...judged };
  delete rest.kept;
  return rest;
}

function withoutViews(check: ClaimCheckAttributes): ClaimCheckAttributes {
  const { parts } = check;
  if (parts)
    return keepRecordCites(
      checkWithParts(
        unkept(check),
        parts.map((part) => ({
          ...unkept(part),
          ...(part.figures && {
            figures: part.figures.map((figure) => ({ ...figure, result: unkept(figure.result) })),
          }),
          ...(part.remainder && { remainder: unkept(part.remainder) }),
        })),
      ),
      check.recordCites,
    );
  return {
    ...unkept(check),
    ...(check.figures && { figures: check.figures.map(unkept) }),
    ...(check.remainder && { remainder: unkept(check.remainder) }),
  };
}

const dropViews = (blocks: Y.XmlFragment, marks: readonly MarkedSentence[]) =>
  updateChecks(blocks, new Set(marks.map(({ check }) => check.id)), withoutViews);

/**
 * Check again on chosen figures where the User's own AI checks the whole Note, which starts no
 * mark of theirs first: their sentences are kept no more (#5185).
 */
export function takeViewsBack(blocks: Y.XmlFragment, figureIds: readonly string[]): void {
  const chosen = everySentence(blocks, { noteHeadings: true }).filter((sentence) =>
    sentence.figures?.some((figure) => figureIds.includes(figure.id)),
  );
  const kept = markedSentences(blocks).filter(
    ({ check, element, from, to }) =>
      holdsView(check) &&
      (check.figures?.some((figure) => figureIds.includes(figure.id)) ||
        chosen.some((each) => each.element === element && each.from < to && each.to > from)),
  );
  dropViews(blocks, kept);
}

/** Check again on contradictions the watch found, which starts no mark first either (#5185). */
export function takeWatchedViewsBack(blocks: Y.XmlFragment, at: readonly TextStretch[]): void {
  const found = selectedSentences(blocks, at);
  if (!found.ok) return;
  const kept = found.sentences
    .flatMap(marksAt)
    .filter(({ check }) => check.action === "contradiction-watch" && holdsView(check));
  dropViews(blocks, kept);
}

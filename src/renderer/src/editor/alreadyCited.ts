import type { EditorState } from "@tiptap/pm/state";
import type { CitationAttributes, ClaimCheckPart, QuotedWords } from "../../../core/api";
import { continuesCitation, overlapsCitation, sameContent } from "../../../shared/citationOverlap";
import { parseQuotedWords, type QuotedWordsOnPage, quotedWordsAt } from "../../../shared/citations";
import { DOESNT_HOLD } from "../../../shared/citedNow";
import { restsOnPassage } from "../../../shared/claimParts";
import { citationLocation } from "../../../shared/locations";
import { type NumberedCitation, numberedCitations } from "./citationNumbers";
import type { ShownClaim } from "./claimChecks";

/**
 * The Citations a check's sentence holds, with their numbers in the Mind. They are numbered in
 * the document's order, so the sentence's are found by halving: each mark asks, and reading every
 * Citation of the Note for each would grow with the square of its length (#3943).
 */
export function citationsOf(state: EditorState, claim: ShownClaim): NumberedCitation[] {
  const all = numberedCitations(state);
  let low = 0;
  let high = all.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((all[middle]?.pos ?? 0) < claim.sentence.from) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (end < all.length && (all[end]?.pos ?? 0) < claim.sentence.to) end++;
  return all.slice(low, end);
}

/**
 * The places a sentence's card may cite its quoted words at (#2712): each Passage its check
 * found, for each Citation of that Document in the sentence whose quoted words weren't found,
 * for the core to look for them there (`useQuotedWordsOnPage`).
 */
export function quotedWordsAsks(
  state: EditorState,
  claim: ShownClaim,
): { words: QuotedWords; cited: CitationAttributes }[] {
  const found = [
    claim.check.evidence,
    ...(claim.check.parts ?? []).flatMap((part) => part.evidence),
  ].filter((evidence): evidence is CitationAttributes => evidence?.check === "found");
  return citationsOf(state, claim).flatMap(({ attributes }) => {
    const words = parseQuotedWords(attributes.quotedWords);
    if (!words || attributes.documentId === null) return [];
    return found
      .filter((evidence) => evidence.documentId === attributes.documentId)
      .map((cited) => ({ words, cited }));
  });
}

/**
 * What a supported sentence's card offers for the Passage its check found
 * (#1620): the Citation that doesn't hold, which the Passage should replace;
 * the Citation that already covers it, as it is or widened to the whole clause;
 * Add as Citation when the sentence cites nothing on those words; or none, for
 * a figure worked out or nothing found.
 */
export type CitationDecision =
  | { kind: "already"; citation: NumberedCitation }
  | { kind: "widen"; citation: NumberedCitation; evidence: CitationAttributes }
  | { kind: "replace"; citation: NumberedCitation; evidence: CitationAttributes }
  | { kind: "add" }
  | { kind: "none" };

export function citationDecision(
  state: EditorState,
  claim: ShownClaim,
  onPage?: QuotedWordsOnPage,
): CitationDecision {
  const { evidence, calculation } = claim.check;
  if (!evidence || calculation || ofProperties(evidence)) return { kind: "none" };
  const decision = decisionFor(state, claim, evidence, onPage);
  return restsOnPassage(claim.check) ? withoutItsLine(decision) : decision;
}

/**
 * A Mark that rests on its Passage (#3118) has a line that is no quote a Citation could hold:
 * nothing that would write it is offered, and a Citation the sentence has on that place is
 * still named.
 */
const withoutItsLine = (decision: CitationDecision): CitationDecision =>
  decision.kind === "already" || decision.kind === "widen"
    ? { kind: "already", citation: decision.citation }
    : { kind: "none" };

/**
 * A file's properties (#2458) and the Library's facts (#2525) are no Passage a Note's Citation
 * could quote: a check names them in its row, and the Note's Citations stay quotes of the
 * Documents' text, which every check reads.
 */
const ofProperties = (evidence: CitationAttributes) => {
  const kind = citationLocation(evidence)?.kind;
  return kind === "properties" || kind === "library";
};

/**
 * What a supported part's row offers for each Passage its check found, by the
 * sentence's rules (#2002): a part worked out by a calculation offers none. A part
 * backed by a Passage its Citations don't quote offers it the same way: adding it
 * is how that part gets its ✓ (#3019).
 */
export function partDecisions(
  state: EditorState,
  claim: ShownClaim,
  part: ClaimCheckPart,
  onPage?: QuotedWordsOnPage,
): { evidence: CitationAttributes; decision: CitationDecision }[] {
  const backed =
    part.verdict === "supported" ||
    (part.verdict === "not-checked" && part.reason === "found-elsewhere");
  if (!backed || part.calculation) return [];
  return part.evidence
    .filter((evidence) => evidence.check === "found" && !ofProperties(evidence))
    .map((evidence) => {
      const decision = decisionFor(state, claim, evidence, onPage);
      return { evidence, decision: part.restsOnPassage ? withoutItsLine(decision) : decision };
    });
}

function decisionFor(
  state: EditorState,
  claim: ShownClaim,
  evidence: CitationAttributes,
  onPage?: QuotedWordsOnPage,
): CitationDecision {
  const cited = citationsOf(state, claim).filter(({ attributes }) =>
    sameContent(attributes, evidence),
  );
  // Replace may write "found" only where the words the sentence put in quotation marks are on
  // the Passage's page too, or the Citation's card would say they are found when nothing looked
  // for them (#483, #1808, #2712).
  const replaceable = ({ attributes }: NumberedCitation) =>
    quotedWordsAt(attributes.quotedWords, evidence, onPage);
  const overlapping = cited.filter(({ attributes }) => overlapsCitation(attributes, evidence));
  const valid = overlapping.filter(({ attributes }) => !DOESNT_HOLD.has(attributes.check));
  // A Citation whose own check says it doesn't hold is replaced, never widened: it is broken, not
  // partial. A valid one on the same words comes first, or replacing the broken one would put a
  // second Citation on them.
  const invalid = overlapping.find(({ attributes }) => DOESNT_HOLD.has(attributes.check));
  if (valid.length === 0 && invalid) {
    return replaceable(invalid)
      ? { kind: "replace", citation: invalid, evidence }
      : { kind: "already", citation: invalid };
  }
  let wider: NumberedCitation | null = null;
  for (const each of valid) {
    if (
      continuesCitation(each.attributes, evidence, claim.sentence.text) &&
      (wider === null ||
        (each.attributes.quote?.length ?? 0) > (wider.attributes.quote?.length ?? 0))
    ) {
      wider = each;
    }
  }
  if (wider) return { kind: "widen", citation: wider, evidence };
  const already = valid[0];
  if (already) return { kind: "already", citation: already };
  const replace = cited.find((each) => DOESNT_HOLD.has(each.attributes.check) && replaceable(each));
  if (replace) return { kind: "replace", citation: replace, evidence };
  return { kind: "add" };
}

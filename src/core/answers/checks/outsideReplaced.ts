import { changeProblem, givenChange } from "../../../shared/claimChange";
import { boundedQuote } from "../../../shared/claimParts";
import { isLibraryCitation } from "../../../shared/libraryFacts";
import type {
  Citation,
  CitationAttributes,
  ClaimChange,
  ClaimCheckAttributes,
  ClaimCheckResult,
} from "../../api";
import type { RetainVersion } from "../../documents/retention";
import type {
  ChangeNotKept,
  EvidenceUnkeptResult,
  JudgedSentence,
  JudgedVerdict,
  Worked,
} from "./judgedOutside";
import { otherwiseQuotesOf } from "./outsideResult";

export type OutsidePlannedAction<TLine> = {
  each: JudgedSentence;
  sentence: TLine;
  id: string;
} & (
  | { kind: "unmark" }
  | {
      kind: "unkept";
      mark: ClaimCheckAttributes;
      workbookItem: { sentenceIndex: number } | undefined;
      cite: EvidenceUnkeptResult["cite"];
      reason: string;
    }
  | {
      kind: "mark";
      mark: ClaimCheckAttributes;
      fullMark: ClaimCheckAttributes;
      result: ClaimCheckResult;
      replacedNotKept: boolean;
      workbookItem: { sentenceIndex: number } | undefined;
      givenChangeVal: ReturnType<typeof changeOf>;
      versions: RetainVersion[];
    }
);

/** The verdicts a change is for: words of the sentence the quotes say otherwise of. */
const CHANGED: ReadonlySet<JudgedVerdict> = new Set([
  "overstated",
  "partly-supported",
  "contradicted",
]);

/**
 * The change a mark keeps, or why the one given isn't kept: one for a verdict that takes one, on a
 * sentence that isn't a chart, of the sentence's words only, whose words to change are in it once.
 * None for a result that isn't checked: the agent is asked to report that sentence again anyway.
 */
export function changeOf(
  judged: JudgedSentence,
  result: ClaimCheckResult,
  text: string,
  chart: boolean,
): { change: ClaimChange } | { notKept: ChangeNotKept } | null {
  const change = givenChange(judged.change);
  if (!change || result.verdict === "not-checked") return null;
  if (chart || !CHANGED.has(judged.verdict)) return { notKept: "takes-none" };
  const problem = changeProblem(change);
  if (problem) return { notKept: problem };
  const at = text.indexOf(change.replace);
  return at >= 0 && at === text.lastIndexOf(change.replace) ? { change } : { notKept: "not-once" };
}

const citationIdentityKey = (citation: Citation): string =>
  JSON.stringify([
    citation.documentId,
    citation.contentHash,
    citation.passageId,
    citation.pageFrom,
    citation.pageTo,
    boundedQuote(citation.quote),
  ]);

/**
 * When a `supported` report lists the same Citation in both `cites` and `replaced`, takes it out
 * of supporting `cites` first so it counts as `replaced` (#4376). Keeps `cites` as sent and drops
 * `replaced` if taking overlapping entries out would leave no supporting Citation.
 */
export function separateReplacedFromEvidence(
  verdict: JudgedVerdict,
  evidence: readonly Citation[],
  replaced: readonly Citation[] | undefined,
): { evidence: Citation[]; replaced: readonly Citation[] | undefined; droppedReplaced: boolean } {
  if (verdict !== "supported" || !replaced?.length) {
    return { evidence: [...evidence], replaced, droppedReplaced: false };
  }
  const replacedKeys = new Set(replaced.map(citationIdentityKey));
  const remaining = evidence.filter((citation) => !replacedKeys.has(citationIdentityKey(citation)));
  if (remaining.length === evidence.length) {
    return { evidence: [...evidence], replaced, droppedReplaced: false };
  }
  if (remaining.length === 0) {
    return { evidence: [...evidence], replaced: undefined, droppedReplaced: true };
  }
  return { evidence: remaining, replaced, droppedReplaced: false };
}

/**
 * Confirmed older-Document quotes a newer dated Document replaced on a `supported` mark (#4376):
 * kept only on `supported`, each found in its Document and from a Document other than the
 * supporting `cites` Documents.
 */
export function confirmedReplacedOf(
  result: ClaimCheckResult,
  replaced: readonly Citation[] | undefined,
  supporting: readonly Citation[],
): { kept: CitationAttributes[]; dropped: boolean } {
  if (result.verdict !== "supported" || !replaced?.length) return { kept: [], dropped: false };
  const supportingDocs = new Set<string>();
  for (const cite of supporting) {
    if (cite.documentId) supportingDocs.add(cite.documentId);
  }
  if (result.evidence?.documentId) supportingDocs.add(result.evidence.documentId);
  for (const part of result.parts ?? []) {
    for (const cite of part.evidence) {
      if (cite.documentId) supportingDocs.add(cite.documentId);
    }
  }
  const seen = new Set<string>();
  const kept: CitationAttributes[] = [];
  let dropped = false;
  for (const citation of replaced) {
    if (!citation.documentId || isLibraryCitation(citation)) {
      dropped = true;
      continue;
    }
    if (supportingDocs.has(citation.documentId)) {
      dropped = true;
      continue;
    }
    const key = citationIdentityKey(citation);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({
      passageId: citation.passageId,
      documentId: citation.documentId,
      documentName: citation.documentName,
      contentHash: citation.contentHash,
      pageFrom: citation.pageFrom,
      pageTo: citation.pageTo,
      location: citation.location,
      quote: boundedQuote(citation.quote),
      ...(citation.yourNoteAt !== undefined && { yourNoteAt: citation.yourNoteAt }),
      check: citation.check,
      checkReason: citation.checkReason,
    });
  }
  return { kept, dropped };
}

export function attachOutsideMarkExtras(
  base: ClaimCheckAttributes,
  result: ClaimCheckResult,
  change: ClaimChange | null,
  confirmedOtherwise: readonly Citation[],
  scopedReplaced: readonly Citation[] | undefined,
  evidence: readonly Citation[],
  worked: Worked | null | undefined,
  priorReplacedDropped = false,
): { mark: ClaimCheckAttributes; replacedNotKept: boolean } {
  const otherwise = otherwiseQuotesOf(result, confirmedOtherwise);
  const { kept: replaced, dropped: droppedReplaced } = confirmedReplacedOf(result, scopedReplaced, [
    ...evidence,
    ...(worked?.ok ? worked.backing.evidence : []),
  ]);
  return {
    mark: {
      ...base,
      ...(change && { change }),
      ...(otherwise.length > 0 && { otherwise }),
      ...(replaced.length > 0 && { replaced }),
    },
    replacedNotKept: result.verdict === "supported" && (priorReplacedDropped || droppedReplaced),
  };
}

export function finishOutsideMark(input: {
  base: ClaimCheckAttributes;
  confirmedItem: JudgedSentence;
  result: ClaimCheckResult;
  sentenceText: string;
  chart: boolean;
  confirmedOtherwise: readonly Citation[];
  candidateReplaced: readonly Citation[] | undefined;
  evidence: readonly Citation[];
  worked: Worked | null | undefined;
  priorReplacedDropped: boolean;
}) {
  const givenChangeVal = changeOf(
    input.confirmedItem,
    input.result,
    input.sentenceText,
    input.chart,
  );
  const change = givenChangeVal && "change" in givenChangeVal ? givenChangeVal.change : null;
  const { mark, replacedNotKept } = attachOutsideMarkExtras(
    input.base,
    input.result,
    change,
    input.confirmedOtherwise,
    input.candidateReplaced,
    input.evidence,
    input.worked,
    input.priorReplacedDropped,
  );
  return { fullMark: mark, givenChangeVal, replacedNotKept };
}

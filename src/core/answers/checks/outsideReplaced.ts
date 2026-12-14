import { boundedQuote } from "../../../shared/claimParts";
import { isLibraryCitation } from "../../../shared/libraryFacts";
import type {
  Citation,
  CitationAttributes,
  ClaimChange,
  ClaimCheckAttributes,
  ClaimCheckResult,
} from "../../api";
import type { JudgedVerdict, Worked } from "./judgedOutside";
import { otherwiseQuotesOf } from "./outsideResult";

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
): { evidence: Citation[]; replaced: readonly Citation[] | undefined } {
  if (verdict !== "supported" || !replaced?.length) {
    return { evidence: [...evidence], replaced };
  }
  const replacedKeys = new Set(replaced.map(citationIdentityKey));
  const remaining = evidence.filter((citation) => !replacedKeys.has(citationIdentityKey(citation)));
  if (remaining.length === evidence.length) {
    return { evidence: [...evidence], replaced };
  }
  if (remaining.length === 0) {
    return { evidence: [...evidence], replaced: undefined };
  }
  return { evidence: remaining, replaced };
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
): CitationAttributes[] {
  if (result.verdict !== "supported" || !replaced?.length) return [];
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
  for (const citation of replaced) {
    if (!citation.documentId || isLibraryCitation(citation)) continue;
    if (supportingDocs.has(citation.documentId)) continue;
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
  return kept;
}

export function scopedOutsideEvidence(
  itemEvidence: readonly Citation[],
  replaced: readonly Citation[] | undefined,
  citedOnSentence: readonly { documentId?: string }[],
  scopeIds: ReadonlySet<string>,
  citedOutside: (documentId: string) => boolean,
): { evidence: Citation[]; scopedReplaced: Citation[] | undefined } {
  const citesItself = new Set(citedOnSentence.map((quote) => quote.documentId));
  const inCheckScope = (citation: Citation) =>
    scopeIds.has(citation.documentId) ||
    (citesItself.has(citation.documentId) && citedOutside(citation.documentId));
  return {
    evidence: itemEvidence.filter(inCheckScope),
    scopedReplaced: replaced?.filter(inCheckScope),
  };
}

export function attachOutsideMarkExtras(
  base: ClaimCheckAttributes,
  result: ClaimCheckResult,
  change: ClaimChange | null,
  confirmedOtherwise: readonly Citation[],
  scopedReplaced: readonly Citation[] | undefined,
  evidence: readonly Citation[],
  worked: Worked | null | undefined,
): ClaimCheckAttributes {
  const otherwise = otherwiseQuotesOf(result, confirmedOtherwise);
  const replaced = confirmedReplacedOf(result, scopedReplaced, [
    ...evidence,
    ...(worked?.ok ? worked.backing.evidence : []),
  ]);
  return {
    ...base,
    ...(change && { change }),
    ...(otherwise.length > 0 && { otherwise }),
    ...(replaced.length > 0 && { replaced }),
  };
}

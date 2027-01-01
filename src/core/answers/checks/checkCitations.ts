import { type CitedSentence, citedSentences } from "../../../shared/citedSentences";
import type { ClaimCheckResult, MarkedCitation } from "../../api";
import type { CitationSource } from "../../documents";
import type { EvidenceScope } from "../../documents/evidence";
import type { AnswerCheckInput, UncitedSentence } from "./answerCheck";
import type { CheckedCitation, ClaimCheckDependencies } from "./claimCheck";
import type { BatchPassage } from "./sentenceBatch";

export function citedSources(
  cited: readonly CheckedCitation[],
  scope: EvidenceScope,
  deps: Pick<ClaimCheckDependencies, "documents" | "walledDocument">,
): CitationSource[] {
  const found = new Map<string, CitationSource>();
  for (const citation of cited) {
    const { passageId } = citation;
    if (citedBehindWall(deps, citation, scope)) continue;
    const source = passageId ? deps.documents.citationSource(passageId) : null;
    if (!source || source.documentDeleted || source.notCited) continue;
    if (scope.excluded.has(source.documentId)) continue;
    // A file an agent cited by path is evidence for the sentence that cites it, wherever it is (#3509).
    const inScope = scope.documentIds === null || scope.documentIds.includes(source.documentId);
    if (!inScope && source.citedBy === null) continue;
    found.set(source.passageId, source);
  }
  return [...found.values()];
}

export function citedBehindWall(
  deps: Pick<ClaimCheckDependencies, "documents" | "walledDocument">,
  citation: CheckedCitation,
  scope: EvidenceScope,
): string | null {
  const id =
    citation.documentId ??
    citation.goneDocumentId ??
    (citation.passageId ? deps.documents.citationSource(citation.passageId)?.documentId : null);
  if (!id || deps.walledDocument(id) === null) return null;
  return scope.documentIds === null || !scope.documentIds.includes(id) || scope.excluded.has(id)
    ? id
    : null;
}

export function withoutWalledCitation(
  result: ClaimCheckResult,
  detail: string | null,
): ClaimCheckResult {
  if (detail === null || result.verdict !== "unsupported" || result.kept) return result;
  return {
    verdict: "not-checked",
    reason: "kept-inside",
    detail,
    versions: result.versions,
    excluded: result.excluded,
    ...(result.recordCites && { recordCites: result.recordCites }),
  };
}

export function wallForCitations(
  ids: ReadonlySet<string | undefined>,
  gate?: { keptInside(id: string): string | null } | null,
): string | null {
  for (const id of ids) {
    const wall = id ? gate?.keptInside(id) : null;
    if (wall != null) return wall;
  }
  return null;
}

export function visibleCitations(
  deps: Pick<ClaimCheckDependencies, "documents" | "walledDocument" | "walledFolderName">,
  cited: readonly CheckedCitation[],
  scope: EvidenceScope,
) {
  const id = cited
    .map((citation) => citedBehindWall(deps, citation, scope))
    .find((each) => each !== null);
  return {
    quotes: cited.filter((citation) => !citedBehindWall(deps, citation, scope)),
    hidden: id ? (deps.walledFolderName(id) ?? "") : null,
  };
}

/** A sentence the judgement reads: one with Citations, or one its model cited nothing in (`place`). */
export type AnswerCheckJudged = CitedSentence & {
  found: MarkedCitation[];
  quotes: CheckedCitation[];
  hidden: string | null;
  passages: BatchPassage[];
  uncited?: true;
  place?: UncitedSentence;
};

/** The sentences that hold a waiting Citation, each with its Citations whose quotes were found. */
export function sentencesToCheck(
  input: Pick<AnswerCheckInput, "text" | "citations" | "figures" | "waiting">,
): (CitedSentence & { found: MarkedCitation[] })[] {
  return citedSentences(input.text, input.figures, input.citations)
    .filter((each) => !each.calculated)
    .filter((each) => each.markers.some((marker) => input.waiting.has(marker)))
    .map((each) => ({
      ...each,
      found: each.markers.flatMap((marker) => {
        const citation = input.citations.find((cited) => cited.marker === marker);
        return citation && (citation.check === "found" || input.waiting.has(marker))
          ? [citation]
          : [];
      }),
    }));
}

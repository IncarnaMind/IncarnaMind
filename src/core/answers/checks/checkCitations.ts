import type { CitationSource } from "../../documents";
import type { EvidenceScope } from "../../documents/evidence";
import type { CheckedCitation, ClaimCheckDependencies } from "./claimCheck";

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
    (citation.passageId ? deps.documents.citationSource(citation.passageId)?.documentId : null);
  if (!id || deps.walledDocument(id) === null) return null;
  return scope.documentIds === null || !scope.documentIds.includes(id) || scope.excluded.has(id)
    ? id
    : null;
}

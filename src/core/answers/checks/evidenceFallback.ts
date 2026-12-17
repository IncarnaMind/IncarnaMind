/**
 * Fallback `not-checked` reasons when an outside verdict has no confirmed in-scope quote (#4346).
 */
import { unsureStretches, unsureWordsDetail } from "../../../shared/unsureWords";
import type { CheckedVersion, Citation, ClaimCheckFailure, ClaimCheckResult } from "../../api";
import type { JudgedSentence } from "./judgedOutside";

export interface EvidenceFallback {
  readonly reason: ClaimCheckFailure;
  readonly detail: string | null;
  readonly detailDocumentId?: string;
  readonly evidence?: Citation | null;
  readonly versions: readonly CheckedVersion[];
}

/**
 * Fallback Not checked reason when an outside verdict has no confirmed in-scope quote (#4346).
 * `not-found` stays Not found; `overstated` and `partly-supported` fall back only on in-scope
 * `unsure-word` or `no-text`; `supported` and `contradicted` also report `document-removed` and
 * `outside-scope` (for Library Documents, never path-cited files).
 */
/** Whether a quote of an outside verdict is in the Note's scope, or a file the sentence cites. */
export function inScopeCiteOf(
  scopeDocumentIds: ReadonlySet<string>,
  scopeAllDocumentIds: readonly string[] | null,
  citesItself: ReadonlySet<string | undefined>,
  citedOutside: (documentId: string) => boolean,
): (citation: Citation) => boolean {
  // A no-text Document has no Passages so `scopeDocumentIds` omits it even when it sits in scope.
  const inNoteScope = (documentId: string) =>
    scopeDocumentIds.has(documentId) ||
    (scopeAllDocumentIds === null
      ? !citedOutside(documentId)
      : scopeAllDocumentIds.includes(documentId));
  return (citation) =>
    inNoteScope(citation.documentId) ||
    (citesItself.has(citation.documentId) && citedOutside(citation.documentId));
}

export function evidenceFallbackFor(
  item: JudgedSentence,
  inScopeEvidence: readonly Citation[],
  scopeDocumentIds: ReadonlySet<string>,
  scopeAllDocumentIds: readonly string[] | null,
  citesItself: ReadonlySet<string | undefined>,
  citedOutside: (documentId: string) => boolean,
): EvidenceFallback | undefined {
  if (inScopeEvidence.length > 0) return undefined;
  const { verdict, cantCheckCites } = item;
  const inScopeCite = inScopeCiteOf(
    scopeDocumentIds,
    scopeAllDocumentIds,
    citesItself,
    citedOutside,
  );
  const inScopeUnsure = (cantCheckCites?.unsureQuotes ?? []).filter(inScopeCite);
  const inScopeNoText = (cantCheckCites?.noTextQuotes ?? []).filter(inScopeCite);

  if (
    verdict === "supported" ||
    verdict === "contradicted" ||
    verdict === "overstated" ||
    verdict === "partly-supported"
  ) {
    const firstUnsure = inScopeUnsure[0];
    if (firstUnsure) {
      const stretches = unsureStretches(firstUnsure.quote, firstUnsure.unsure ?? []);
      return {
        reason: "unsure-word",
        detail: unsureWordsDetail(stretches),
        evidence: firstUnsure,
        versions: [{ documentId: firstUnsure.documentId, contentHash: firstUnsure.contentHash }],
      };
    }
    const firstNoText = inScopeNoText[0];
    if (firstNoText) {
      return {
        reason: "no-text",
        detail: null,
        evidence: firstNoText,
        versions: [{ documentId: firstNoText.documentId, contentHash: firstNoText.contentHash }],
      };
    }
  }

  if (verdict !== "supported" && verdict !== "contradicted") return undefined;
  if (cantCheckCites?.documentRemoved) {
    return { reason: "document-removed", detail: null, versions: [] };
  }
  const outOfScope = [
    ...item.evidence,
    ...(cantCheckCites?.unsureQuotes ?? []),
    ...(cantCheckCites?.noTextQuotes ?? []),
  ].find((citation) => !inScopeCite(citation) && !citedOutside(citation.documentId));
  if (outOfScope) {
    return {
      reason: "outside-scope",
      detail: outOfScope.documentName || null,
      ...(outOfScope.documentId ? { detailDocumentId: outOfScope.documentId } : {}),
      versions: [],
    };
  }
  return undefined;
}

export const notCheckedFallback = (fallback: EvidenceFallback): ClaimCheckResult => ({
  verdict: "not-checked",
  reason: fallback.reason,
  detail: fallback.detail,
  ...(fallback.detailDocumentId ? { detailDocumentId: fallback.detailDocumentId } : {}),
  ...(fallback.evidence ? { evidence: fallback.evidence } : {}),
  versions: [...fallback.versions],
  excluded: [],
});

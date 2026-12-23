/**
 * Fallback `not-checked` reasons when an outside verdict has no confirmed in-scope quote (#4346).
 */
import { unsureStretches, unsureWordsDetail } from "../../../shared/unsureWords";
import type {
  CheckedVersion,
  Citation,
  ClaimCheckFailure,
  ClaimCheckResult,
  EvidenceExclusion,
  LeftOutDocument,
} from "../../api";
import type { CantCheckCites } from "./claimFailureTypes";
import type { JudgedSentence, JudgedVerdict } from "./judgedOutside";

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

const RESTS_ON_QUOTES: ReadonlySet<JudgedVerdict> = new Set([
  "supported",
  "contradicted",
  "overstated",
  "partly-supported",
]);

/** What says a sentence only because it is, or shares, the text being checked. */
const SAYS_IT_AGAIN: ReadonlySet<EvidenceExclusion | undefined> = new Set([
  "checked-document",
  "same-text",
  "shared-text",
]);

/**
 * A verdict whose quotes are all from the document being checked, its copies, or files the User
 * checked before that share its text (#5011): they don't count, so its sentence is Not found and
 * names those files.
 */
export function withoutSharedText(
  item: JudgedSentence,
  inScopeCite: (citation: Citation) => boolean,
  excluded: ReadonlyMap<string, EvidenceExclusion>,
): { item: JudgedSentence; leftOut: LeftOutDocument[] } {
  if (item.worked || !RESTS_ON_QUOTES.has(item.verdict)) return { item, leftOut: [] };
  const { unsureQuotes = [], noTextQuotes = [] } = item.cantCheckCites ?? {};
  const cited = [...item.evidence, ...unsureQuotes, ...noTextQuotes];
  if (
    cited.some(inScopeCite) ||
    !cited.some(({ documentId }) => SAYS_IT_AGAIN.has(excluded.get(documentId)))
  )
    return { item, leftOut: [] };
  const leftOut = [
    ...new Map(
      cited.flatMap(({ documentId, documentName }): [string, LeftOutDocument][] => {
        const reason = excluded.get(documentId);
        return reason === "same-text" || reason === "shared-text"
          ? [[documentId, { documentId, documentName, reason }]]
          : [];
      }),
    ).values(),
  ];
  return {
    item: { n: item.n, verdict: "not-found", explanation: null, evidence: [] },
    leftOut,
  };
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
  return fallbackOf(
    item.verdict,
    item.cantCheckCites,
    item.evidence,
    inScopeCiteOf(scopeDocumentIds, scopeAllDocumentIds, citesItself, citedOutside),
    citedOutside,
  );
}

/**
 * The quotes a verdict gave that the Citation check couldn't check, by why (#4346): what the
 * built-in Check reads off its own Citations, as `report_check` reads them off an agent's cites.
 */
export function cantCheckOf(citations: readonly Citation[]): CantCheckCites | undefined {
  const why = (citation: Citation) =>
    citation.check === "cant-check" ? (citation.checkReason ?? null) : null;
  const unsureQuotes = citations.filter((citation) => why(citation) === "unsure-word");
  const noTextQuotes = citations.filter(
    (citation) => why(citation) === "no-text" || why(citation) === "picture",
  );
  const documentRemoved = citations.some((citation) => why(citation) === "document-removed");
  if (unsureQuotes.length === 0 && noTextQuotes.length === 0 && !documentRemoved) return undefined;
  return {
    ...(unsureQuotes.length > 0 && { unsureQuotes }),
    ...(noTextQuotes.length > 0 && { noTextQuotes }),
    ...(documentRemoved && { documentRemoved: true }),
  };
}

/** The Not checked reason a verdict with no found quote takes from the quotes it gave (#4346). */
export function fallbackOf(
  verdict: JudgedVerdict,
  cantCheckCites: CantCheckCites | undefined,
  cited: readonly Citation[],
  inScopeCite: (citation: Citation) => boolean,
  citedOutside: (documentId: string) => boolean,
): EvidenceFallback | undefined {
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
    ...cited,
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

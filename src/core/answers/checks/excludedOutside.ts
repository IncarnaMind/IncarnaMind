import { caseCitations, isOpinionOf } from "../../../shared/caseCitations";
import type {
  ClaimCheckResult,
  EvidenceExclusion,
  LeftOutDocument,
  SharedTextDocument,
} from "../../api";

const NAMED_EXCLUSIONS: ReadonlySet<EvidenceExclusion> = new Set([
  "checked-document",
  "same-text",
  "shared-text",
  "own-note",
  "own-workings",
]);

/**
 * Attaches excluded same-text copies, own Notes and own workings (#2216, #4256) to an
 * outside-agent `unsupported` result so its card names the left-out Document just as built-in checks do.
 */
export function withExcludedSameText(
  result: ClaimCheckResult,
  excludedOf: () => ReadonlyMap<string, EvidenceExclusion> | null,
  documents: { live(ids: readonly string[]): readonly { id: string; name: string }[] },
  matchesSentence?: (documentId: string) => boolean,
  verifiedDocumentId?: string | null,
): ClaimCheckResult {
  if (result.verdict !== "unsupported" || result.excluded.length > 0) {
    return result;
  }
  const excluded = excludedOf();
  if (!excluded || excluded.size === 0) return result;
  const matched: { id: string; reason: EvidenceExclusion }[] = [];
  for (const [id, reason] of excluded) {
    if (!NAMED_EXCLUSIONS.has(reason)) continue;
    if (reason === "checked-document" && id === verifiedDocumentId) continue;
    if (reason !== "same-text" && matchesSentence && !matchesSentence(id)) continue;
    matched.push({ id, reason });
  }
  if (matched.length === 0) return result;
  const names = new Map(
    documents.live(matched.map((each) => each.id)).map((doc) => [doc.id, doc.name]),
  );
  const leftOut: LeftOutDocument[] = [];
  for (const { id: documentId, reason } of matched) {
    const documentName = names.get(documentId);
    if (documentName) leftOut.push({ documentId, documentName, reason });
  }
  if (leftOut.length === 0) return result;
  const parts = result.parts?.map((part) =>
    part.excluded.length > 0 ? part : { ...part, excluded: leftOut },
  );
  return parts ? { ...result, excluded: leftOut, parts } : { ...result, excluded: leftOut };
}

/** The first Document a scope left out as "shared-text", for a check with nothing else to search (#4978). */
export function firstSharedText(
  scope: { excluded: ReadonlyMap<string, EvidenceExclusion> },
  documents: { live(ids: readonly string[]): readonly { id: string; name: string }[] },
): SharedTextDocument | undefined {
  const ids = [...scope.excluded].filter(([, why]) => why === "shared-text").map(([id]) => id);
  const [first] = documents.live(ids);
  return first && { documentId: first.id, documentName: first.name };
}

/**
 * Attaches court-decision flags (`citedCaseUnchecked`, `citedCaseFound`) to an outside-agent
 * result using the same `caseCitations` and `isOpinionOf` rules as built-in checks (#4256).
 */
export function withCourtDecisions(
  text: string,
  result: ClaimCheckResult,
  documentIdsOf: () => readonly string[] | null | undefined,
  documents: {
    names(): readonly { id: string }[];
    live(ids: readonly string[]): readonly { id: string; name: string; contentHash: string }[];
    pageTexts(
      documentId: string,
      contentHash: string,
      from: number | null,
      to: number | null,
    ): readonly { text: string }[];
  },
): ClaimCheckResult {
  if (result.verdict === "not-checked") return result;
  const decisions = caseCitations(text);
  if (decisions.length === 0) return result;
  const ids = documentIdsOf();
  const candidates = documents.live(ids ?? documents.names().map((doc) => doc.id));
  const opinionIds = new Set<string>();
  const starts = new Map<string, string>();
  const startOf = (doc: { id: string; contentHash: string }) => {
    const cached = starts.get(doc.id);
    if (cached !== undefined) return cached;
    const [first] = documents.pageTexts(doc.id, doc.contentHash, 1, 1);
    const start =
      first?.text ?? documents.pageTexts(doc.id, doc.contentHash, null, null)[0]?.text ?? "";
    starts.set(doc.id, start);
    return start;
  };
  let missing = false;
  for (const decision of decisions) {
    const matched = candidates.filter((doc) =>
      isOpinionOf({ name: doc.name, start: startOf(doc) }, decision),
    );
    if (matched.length === 0) missing = true;
    for (const doc of matched) opinionIds.add(doc.id);
  }
  const flagsFor = (evidence: { documentId: string | null } | null) => ({
    citedCaseUnchecked: missing,
    citedCaseFound:
      !missing &&
      evidence !== null &&
      evidence.documentId !== null &&
      opinionIds.has(evidence.documentId),
  });
  const top = flagsFor(result.evidence);
  const parts = result.parts?.map((part) => ({
    ...part,
    ...flagsFor(part.evidence[part.decidingEvidence ?? 0] ?? part.evidence[0] ?? null),
  }));
  return parts ? { ...result, ...top, parts } : { ...result, ...top };
}

/** Composes excluded-document notes and court-decision flags for an outside-agent result (#4256). */
export function enrichOutsideResult(
  text: string,
  result: ClaimCheckResult,
  excludedOf: () => ReadonlyMap<string, EvidenceExclusion> | null,
  documentIdsOf: () => readonly string[] | null | undefined,
  documents: {
    names(): readonly { id: string }[];
    live(ids: readonly string[]): readonly { id: string; name: string; contentHash: string }[];
    pageTexts(
      documentId: string,
      contentHash: string,
      from: number | null,
      to: number | null,
    ): readonly { text: string }[];
    othersHoldTerms(
      text: string,
      context: string,
      onlyIds: readonly string[],
      skipIds: readonly string[],
    ): boolean;
  },
  verifiedDocumentId?: string | null,
): ClaimCheckResult {
  const matchesSentence = (documentId: string) =>
    text.trim().length > 0 && documents.othersHoldTerms(text, "", [documentId], []);
  const withExcluded = withExcludedSameText(
    result,
    excludedOf,
    documents,
    matchesSentence,
    verifiedDocumentId,
  );
  return withCourtDecisions(text, withExcluded, documentIdsOf, documents);
}

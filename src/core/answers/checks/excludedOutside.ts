import { caseCitations, isOpinionOf } from "../../../shared/caseCitations";
import type { ClaimCheckResult, EvidenceExclusion, LeftOutDocument } from "../../api";

/**
 * Attaches excluded same-text copies (such as a PDF copy of a Word file being checked, #2216) to an
 * outside-agent `unsupported` result so its card names the left-out copy just as built-in checks do.
 */
export function withExcludedSameText(
  result: ClaimCheckResult,
  excludedOf: () => ReadonlyMap<string, EvidenceExclusion> | null,
  documents: { live(ids: readonly string[]): readonly { id: string; name: string }[] },
): ClaimCheckResult {
  if (result.verdict !== "unsupported" || result.excluded.length > 0) {
    return result;
  }
  const excluded = excludedOf();
  if (!excluded || excluded.size === 0) return result;
  const sameTextIds: string[] = [];
  for (const [id, reason] of excluded) {
    if (reason === "same-text") sameTextIds.push(id);
  }
  if (sameTextIds.length === 0) return result;
  const names = new Map(documents.live(sameTextIds).map((doc) => [doc.id, doc.name]));
  const leftOut: LeftOutDocument[] = [];
  for (const documentId of sameTextIds) {
    const documentName = names.get(documentId);
    if (documentName) leftOut.push({ documentId, documentName, reason: "same-text" });
  }
  if (leftOut.length === 0) return result;
  const parts = result.parts?.map((part) =>
    part.excluded.length > 0 ? part : { ...part, excluded: leftOut },
  );
  return parts ? { ...result, excluded: leftOut, parts } : { ...result, excluded: leftOut };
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

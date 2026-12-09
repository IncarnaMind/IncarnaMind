import type { ClaimCheckResult, EvidenceExclusion, LeftOutDocument } from "../../api";

const NAMED_EXCLUSIONS: ReadonlySet<EvidenceExclusion> = new Set([
  "same-text",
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
): ClaimCheckResult {
  if (result.verdict !== "unsupported" || result.excluded.length > 0) {
    return result;
  }
  const excluded = excludedOf();
  if (!excluded || excluded.size === 0) return result;
  const matched: { id: string; reason: EvidenceExclusion }[] = [];
  for (const [id, reason] of excluded) {
    if (!NAMED_EXCLUSIONS.has(reason)) continue;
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

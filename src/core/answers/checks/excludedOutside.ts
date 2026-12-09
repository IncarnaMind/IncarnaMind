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

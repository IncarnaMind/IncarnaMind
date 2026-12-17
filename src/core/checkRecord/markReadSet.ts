import type * as Y from "yjs";
import { checkReadOf } from "../../shared/checkRead";
import { liveDocumentOf } from "../../shared/citations";
import { isLibraryDocumentId } from "../../shared/libraryFacts";
import type { SourceDocument } from "../../shared/sources";
import type { ClaimCheckAttributes } from "../api";
import { checkLevelReadRefs, extraReadRefs, isReportedOutside } from "./wallGate";

/**
 * Every non-Library Document id read when `check` was produced, and whether the mark's own read
 * set is unknown (an older outside-AI mark without recorded reads or an older `fromAnswer` mark
 * without `readBeyondEvidence`), for second-order session tracking (#4050).
 */
export function markReadSet(
  doc: Y.Doc | null | undefined,
  check: ClaimCheckAttributes,
  documents: readonly SourceDocument[],
  fixedNoReading = false,
): { documentIds: string[]; unknown: boolean } {
  const reportedOutside = isReportedOutside(check);
  const outsideIds = reportedOutside && !fixedNoReading ? checkReadOf(doc, check.request) : null;
  const outsideUnknown = reportedOutside && !fixedNoReading && outsideIds === null;
  const fromAnswerUnknown = check.fromAnswer !== undefined && !check.readBeyondEvidence;
  const ids = new Set<string>();
  let unresolved = false;
  const recordId = (rawId: string | null | undefined, contentHash?: string | null) => {
    const id = typeof rawId === "string" ? rawId : "";
    const hash = typeof contentHash === "string" && contentHash !== "" ? contentHash : undefined;
    if (isLibraryDocumentId(id) || (id === "" && !hash)) return;
    const live = liveDocumentOf(
      { documentId: id, ...(hash ? { contentHash: hash } : {}) },
      documents,
    );
    // Named by its bytes alone, and no Document has them: which one it was is not known (#4080).
    if (live || id !== "") ids.add(live?.id ?? id);
    else unresolved = true;
  };
  if (check.evidence) recordId(check.evidence.documentId, check.evidence.contentHash);
  for (const ref of checkLevelReadRefs(check)) recordId(ref.id, ref.contentHash);
  for (const part of check.parts ?? []) {
    for (const cite of part.evidence ?? []) recordId(cite.documentId, cite.contentHash);
    for (const ref of extraReadRefs(part)) recordId(ref.id, ref.contentHash);
  }
  for (const id of outsideIds ?? []) recordId(id);
  return { documentIds: [...ids], unknown: outsideUnknown || fromAnswerUnknown || unresolved };
}

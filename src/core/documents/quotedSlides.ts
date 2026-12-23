import { quoteInUnits } from "../../shared/locations";
import type { CitedUnits } from "../answers/citedVersions";
import type { Database } from "../storage";
import type { ProcessingResult } from "./processing";

/** Whether every line of the earlier text is in the later one, in its order. */
function onlyGainedLines(earlier: string, later: string): boolean {
  const lines = later.split("\n");
  let at = 0;
  return earlier.split("\n").every((line) => {
    at = lines.indexOf(line, at) + 1;
    return at > 0;
  });
}

/**
 * Whether a slide a Citation quotes comes out with another text when the same deck is read again:
 * its words were the slide's when the User took them, so the earlier reading stays (#4908). A slide
 * that only gains lines, with the quote still in one place on it, is read anew: its check would
 * otherwise never ask about them (#5099).
 */
export function quotedSlideChanges(
  db: Database,
  document: { id: string; kind: string },
  read: ProcessingResult,
  citedUnits: ((documentIds: readonly string[]) => CitedUnits[]) | undefined,
): boolean {
  if (document.kind !== "pptx" || read.outcome !== "ready") return false;
  const now = new Map<number | null, string>(read.pages.map((slide) => [slide.page, slide.text]));
  const changed = db
    .all<{ page: number | null; text: string }>(
      `SELECT page, text FROM document_pages
       WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL`,
      [document.id, read.contentHash],
    )
    .filter((slide) => slide.text !== now.get(slide.page))
    .map(({ page, text }) => ({
      page: page ?? 0,
      gained: onlyGainedLines(text, now.get(page) ?? ""),
    }));
  if (changed.length === 0) return false;
  return (citedUnits?.([document.id]) ?? []).some(({ contentHash, pageFrom, pageTo, quote }) => {
    if ((contentHash ?? read.contentHash) !== read.contentHash) return false;
    const isCited = (page: number) => page >= (pageFrom ?? 0) && page <= (pageTo ?? page);
    const quoted = changed.filter(({ page }) => isCited(page));
    if (quoted.length === 0) return false;
    if (quoted.some(({ gained }) => !gained)) return true;
    const slides = read.pages.filter(({ page }) => isCited(page ?? 0));
    return quote !== undefined && quoteInUnits(slides, quote, { unique: true }) === null;
  });
}

/**
 * Takes up again the Passages of a version that comes back, as they were when another took its
 * place, so that they still read as its kept slides do. Returns whether it had any. Run in a
 * transaction, once the other version's Passages are deleted.
 */
export function reviveVersionPassages(
  db: Database,
  version: { documentId: string; contentHash: string },
  at: string,
): boolean {
  return (
    db.all(
      `UPDATE passages SET deleted_at = NULL, updated_at = ?
       WHERE document_id = ? AND content_hash = ? AND deleted_at = (
         SELECT MAX(deleted_at) FROM passages WHERE document_id = ? AND content_hash = ?)
       RETURNING seq`,
      [at, version.documentId, version.contentHash, version.documentId, version.contentHash],
    ).length > 0
  );
}

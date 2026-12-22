import type { CitedUnits } from "../answers/citedVersions";
import type { Database } from "../storage";
import type { ProcessingResult } from "./processing";

/**
 * Whether a slide a Citation quotes comes out with another text when the same deck is read again:
 * its words were the slide's when the User took them, so the earlier reading stays (#4908).
 */
export function quotedSlideChanges(
  db: Database,
  document: { id: string; kind: string },
  read: Extract<ProcessingResult, { outcome: "ready" }>,
  citedUnits: ((documentIds: readonly string[]) => CitedUnits[]) | undefined,
): boolean {
  if (document.kind !== "pptx") return false;
  const now = new Map<number | null, string>(read.pages.map((slide) => [slide.page, slide.text]));
  const changed = db
    .all<{ page: number | null; text: string }>(
      `SELECT page, text FROM document_pages
       WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL`,
      [document.id, read.contentHash],
    )
    .filter((slide) => slide.text !== now.get(slide.page))
    .map((slide) => slide.page ?? 0);
  if (changed.length === 0) return false;
  return (citedUnits?.([document.id]) ?? []).some(
    (cited) =>
      (cited.contentHash ?? read.contentHash) === read.contentHash &&
      changed.some((page) => page >= (cited.pageFrom ?? 0) && page <= (cited.pageTo ?? page)),
  );
}

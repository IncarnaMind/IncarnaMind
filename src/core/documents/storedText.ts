/** How the text a Document has stored compares with what a new read of its file gives. */
import { ownPart } from "../../shared/pictureText";
import type { Database } from "../storage";
import { joinCjkLineWraps, onlyCjkLineWrapChange } from "./lineWrap";
import { laidOut, type PageText } from "./passages";
import type { PictureStore } from "./pictures/store";
import type { ProcessedPassage } from "./processing";

export function createStoredText(db: Database, pictureStore: PictureStore) {
  /** Whether a Document's live Passages are exactly these, in order. */
  function samePassages(documentId: string, passages: readonly ProcessedPassage[]): boolean {
    const live = db.all<{
      position: number;
      page_from: number | null;
      page_to: number | null;
      window_from: number;
      window_to: number;
      text: string;
    }>(
      `SELECT position, page_from, page_to, window_from, window_to, text FROM passages
       WHERE document_id = ? AND deleted_at IS NULL ORDER BY position`,
      [documentId],
    );
    return (
      live.length === passages.length &&
      live.every((stored, index) => {
        const passage = passages[index] as ProcessedPassage;
        return (
          stored.position === passage.position &&
          stored.page_from === passage.pageFrom &&
          stored.page_to === passage.pageTo &&
          stored.window_from === passage.windowFrom &&
          stored.window_to === passage.windowTo &&
          stored.text === passage.text
        );
      })
    );
  }

  /**
   * How re-reading a PDF changed the text of its pages: not at all, only by
   * joining wrapped lines, or otherwise.
   */
  function pageTextChange(
    documentId: string,
    contentHash: string,
    pages: readonly PageText[],
  ): "same" | "wraps" | "changed" {
    const stored = db.all<{ page: number | null; text: string }>(
      `SELECT page, text FROM document_pages
       WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL ORDER BY page`,
      [documentId, contentHash],
    );
    if (stored.length !== pages.length) return "changed";
    let changed = false;
    for (const [index, unit] of pages.entries()) {
      const earlier = stored[index] as { page: number | null; text: string };
      if (earlier.page !== unit.page) return "changed";
      if (earlier.text === unit.text) continue;
      if (!onlyCjkLineWrapChange(earlier.text, unit.text)) return "changed";
      changed = true;
    }
    return changed ? "wraps" : "same";
  }

  /**
   * Whether the stored Passages still run through the pages' text from start
   * to end, as a join keeps them: a Passage read from an older, shorter scan
   * leaves the rest uncovered.
   */
  function passagesFitPages(documentId: string, pages: readonly PageText[]): boolean {
    const text = laidOut(pages.map(ownPart));
    if (text === "") return false;
    const rows = pictureStore.ownPassages(documentId, pages);
    if (rows.length === 0) return false;
    let from = 0;
    let end = 0;
    for (const [index, row] of rows.entries()) {
      const joined = joinCjkLineWraps(row.text);
      const at = text.indexOf(joined, from);
      if (at === -1 || (index === 0 && at !== 0)) return false;
      from = at;
      end = at + joined.length;
    }
    return end === text.length;
  }

  return { samePassages, pageTextChange, passagesFitPages };
}

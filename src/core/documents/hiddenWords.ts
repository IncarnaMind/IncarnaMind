/** The words a Word file hides, which nothing reads: kept only to tell a Citation of them (#5198). */

import { cleanQuote } from "../../shared/quotedSpans";
import { findQuote, longEnough } from "../../shared/quoteMatch";
import type { UnreadParts } from "../api";
import type { Database } from "../storage";

/** As stored. `parseUnreadParts` leaves the words out, so no window, search or AI is given them. */
interface StoredParts extends UnreadParts {
  hiddenWords?: string[];
}

/** `hidden`: each paragraph that holds hidden words, whole. */
export const withHiddenWords = (
  parts: UnreadParts | null,
  hidden: readonly string[],
): StoredParts | null =>
  hidden.length === 0
    ? parts
    : {
        ...(parts ?? { hiddenSheets: [], rowsCut: [], sheetsNotRead: [] }),
        hiddenText: true,
        hiddenWords: [...hidden],
      };

export const hiddenWordsIn = (parts: UnreadParts | null): readonly string[] =>
  (parts as StoredParts | null)?.hiddenWords ?? [];

export function hiddenWordsOf(db: Database, documentId: string): readonly string[] {
  const row = db.get<{ parts: string | null }>(
    `SELECT unread_parts AS parts FROM documents
     WHERE id = ? AND deleted_at IS NULL AND json_extract(unread_parts, '$.hiddenText') = 1`,
    [documentId],
  );
  return row?.parts ? hiddenWordsIn(JSON.parse(row.parts)) : [];
}

/** Whether a quote no longer found stood on hidden words: in a paragraph with some, or around one. */
export function quotesHidden(quote: string, hidden: readonly string[]): boolean {
  const words = cleanQuote(quote);
  return hidden.some(
    (paragraph) =>
      findQuote(paragraph, words) !== null ||
      (longEnough(paragraph) && findQuote(words, paragraph) !== null),
  );
}

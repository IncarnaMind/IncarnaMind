/**
 * The last store of a version first stored while its scanned pages were read (#3289), and of one
 * whose same bytes a newer reader read again (#5198): only what the reading changed is written. A page or Passage that reads as it did keeps its row, its id,
 * its index entries and its vector, so a Citation of it, and the AI's handle on it, stay as they
 * were. Run in a transaction.
 */

import type { DocumentStatus } from "../api";
import { writeFileReference } from "../referenceRecords/store";
import type { Database } from "../storage";
import { storedFileProperties } from "./fileProperties";
import { METADATA_VERSION } from "./metadataVersion";
import type { PageText } from "./passages";
import {
  KEYWORDS_INDEX_VERSION,
  PROCESSING_VERSION,
  type ProcessedPassage,
  type ProcessingResult,
} from "./processing";
import type { StillReading } from "./stillReading";
import { type StoreChangesDeps, storeChangedPassages } from "./storeChangedPassages";
import type { createTextCopies } from "./textCopies";
import { unreadMessage } from "./unreadMessage";

/**
 * Stores the rest of a version stored early, or a new reading of one: its changed pages and Passages, its fingerprint, the
 * pages it still couldn't read and its metadata as read now. Returns its status, and whether any
 * of its Passages was dropped or added.
 */
export function storeChanges(input: {
  db: Database;
  at: string;
  documentId: string;
  result: Extract<ProcessingResult, { outcome: "ready" }>;
  insertPages(pages: readonly PageText[]): void;
  insertPassages(passages: ProcessedPassage[]): void;
  index(seq: number, keywords: string, ownKeywords: string): void;
  textCopies: ReturnType<typeof createTextCopies>;
  stillReading: StillReading;
  /** Its status once its Passages are written: ready, or to be embedded. */
  status(): DocumentStatus;
}): { status: DocumentStatus; passages: boolean } {
  const { db, at, documentId, result } = input;
  const { contentHash } = result;
  const deps: StoreChangesDeps = {
    db,
    at,
    insertPages: input.insertPages,
    insertPassages: input.insertPassages,
    indexAgain: (seq, passage) => {
      db.run("DELETE FROM passages_fts WHERE rowid = ?", [BigInt(seq)]);
      db.run("DELETE FROM passages_own_fts WHERE rowid = ?", [BigInt(seq)]);
      input.index(seq, passage.keywords, passage.ownKeywords);
    },
  };
  storeChangedUnits(deps, documentId, contentHash, result.pages);
  const passages = storeChangedPassages(deps, documentId, result.passages);
  const version = { documentId, contentHash };
  input.textCopies.record(version, result.pages, result.shingles, result.readDigest);
  input.stillReading.stored(documentId, contentHash, result.pages);
  const status = input.status();
  const { unread } = result;
  db.run(
    `UPDATE documents SET status = ?, page_count = ?, failure_reason = ?, failure_message = ?,
       unread_parts = ?, processing_version = ?, creation_date = ?, title = ?,
       file_properties = ?, saved_from = ?, metadata_version = ?, updated_at = ?
     WHERE id = ?`,
    [
      status,
      result.pageCount === null ? null : BigInt(result.pageCount),
      unread ? (unread.forms ? "forms-unread" : "pages-unread") : null,
      unread ? unreadMessage(unread) : null,
      result.parts == null ? null : JSON.stringify(result.parts),
      BigInt(PROCESSING_VERSION),
      result.creationDate,
      result.title,
      storedFileProperties(result.properties),
      result.savedFrom ?? null,
      BigInt(METADATA_VERSION),
      at,
      documentId,
    ],
  );
  writeFileReference(db, documentId, result.reference, at);
  return { status, passages };
}

interface StoredUnit {
  id: string;
  page: number | null;
  kind: string;
  label: string | null;
  anchors: string | null;
  scale_marker: string;
  text: string;
}

const sameUnit = (stored: StoredUnit, unit: PageText): boolean =>
  stored.text === unit.text &&
  stored.kind === (unit.kind ?? "page") &&
  stored.label === (unit.label ? JSON.stringify(unit.label) : null) &&
  stored.anchors ===
    (unit.anchors && unit.anchors.length > 0 ? JSON.stringify(unit.anchors) : null) &&
  stored.scale_marker === (unit.scaleMarker ?? "");

/** Replaces the version's Units that differ from `pages`, page by page. */
function storeChangedUnits(
  deps: StoreChangesDeps,
  documentId: string,
  contentHash: string,
  pages: readonly PageText[],
): void {
  const { db, at } = deps;
  const byPage = new Map(
    db
      .all<StoredUnit>(
        `SELECT id, page, kind, label, anchors, scale_marker, text FROM document_pages
         WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL`,
        [documentId, contentHash],
      )
      .map((row) => [row.page, row]),
  );
  const changed: PageText[] = [];
  const gone: string[] = [];
  for (const unit of pages) {
    const stored = byPage.get(unit.page);
    byPage.delete(unit.page);
    if (stored && sameUnit(stored, unit)) continue;
    if (stored) gone.push(stored.id);
    changed.push(unit);
  }
  for (const stored of byPage.values()) gone.push(stored.id);
  if (gone.length > 0) {
    db.run(
      `UPDATE document_pages SET deleted_at = ?, updated_at = ?
       WHERE id IN (SELECT value FROM json_each(?))`,
      [at, at, JSON.stringify(gone)],
    );
  }
  deps.insertPages(changed);
}

/** What else a new reading of the same bytes says of a Document (#5198). Run in a transaction. */
export function recordReadAgain(
  db: Database,
  documentId: string,
  read: { size: number; textEncoding?: string | null; readHiddenSheets: boolean },
): void {
  db.run(
    `UPDATE documents SET size = ?, file_status = 'available', text_encoding = ?,
       indexed_read_hidden_sheets = ?, keywords_version = ? WHERE id = ?`,
    [
      read.size,
      read.textEncoding ?? null,
      read.readHiddenSheets ? 1 : 0,
      BigInt(KEYWORDS_INDEX_VERSION),
      documentId,
    ],
  );
}

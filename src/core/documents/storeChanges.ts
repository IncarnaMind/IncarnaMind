/**
 * The last store of a version first stored while its scanned pages were read (#3289): only what
 * reading them changed is written. A page or Passage that reads as it did keeps its row, its id,
 * its index entries and its vector, so a Citation of it, and the AI's handle on it, stay as they
 * were. Run in a transaction.
 */

import type { DocumentStatus } from "../api";
import { writeFileReference } from "../referenceRecords/store";
import type { Database } from "../storage";
import { storedFileProperties } from "./fileProperties";
import { METADATA_VERSION } from "./metadataVersion";
import type { PageText } from "./passages";
import { PROCESSING_VERSION, type ProcessedPassage, type ProcessingResult } from "./processing";
import type { StillReading } from "./stillReading";
import type { createTextCopies } from "./textCopies";
import { unreadMessage } from "./unreadMessage";

interface StoreChangesDeps {
  db: Database;
  at: string;
  insertPages(pages: readonly PageText[]): void;
  insertPassages(passages: ProcessedPassage[]): void;
  /** Writes a kept Passage's index entries again, from its words as built now. */
  indexAgain(seq: number, passage: ProcessedPassage): void;
}

/**
 * Stores the rest of a version stored early: its changed pages and Passages, its fingerprint, the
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

interface StoredPassage {
  seq: number;
  position: number;
  page_from: number | null;
  page_to: number | null;
  window_from: number;
  window_to: number;
  text: string;
}

const passageKey = (text: string, from: number | null, to: number | null) =>
  JSON.stringify([text, from, to]);

/**
 * Keeps each live Passage that `passages` still holds, in the same order, moving it to its new
 * position and window; drops the rest and adds the new ones. Returns whether any was dropped or
 * added.
 */
function storeChangedPassages(
  deps: StoreChangesDeps,
  documentId: string,
  passages: readonly ProcessedPassage[],
): boolean {
  const { db, at } = deps;
  const stored = db.all<StoredPassage>(
    `SELECT seq, position, page_from, page_to, window_from, window_to, text FROM passages
     WHERE document_id = ? AND deleted_at IS NULL ORDER BY position`,
    [documentId],
  );
  const waiting = new Map<string, number[]>();
  stored.forEach((row, index) => {
    const key = passageKey(row.text, row.page_from, row.page_to);
    const indexes = waiting.get(key);
    if (indexes) indexes.push(index);
    else waiting.set(key, [index]);
  });
  const kept = new Set<number>();
  const added: ProcessedPassage[] = [];
  let last = -1;
  // The stored index of the Passage before this one, as kept; null after an added one.
  let before: number | null = -1;
  for (const passage of passages) {
    const indexes = waiting.get(passageKey(passage.text, passage.pageFrom, passage.pageTo));
    while (indexes && indexes.length > 0 && (indexes[0] as number) <= last) indexes.shift();
    const index = indexes?.shift();
    if (index === undefined) {
      added.push(passage);
      before = null;
      continue;
    }
    const row = stored[index] as StoredPassage;
    kept.add(index);
    if (
      row.position !== passage.position ||
      row.window_from !== passage.windowFrom ||
      row.window_to !== passage.windowTo
    ) {
      db.run(
        `UPDATE passages SET position = ?, window_from = ?, window_to = ?, updated_at = ?
         WHERE seq = ?`,
        [
          BigInt(passage.position),
          BigInt(passage.windowFrom),
          BigInt(passage.windowTo),
          at,
          BigInt(row.seq),
        ],
      );
    }
    // Its own words are those past what it repeats of the Passage before it, which changed.
    if (before !== index - 1) deps.indexAgain(row.seq, passage);
    last = index;
    before = index;
  }
  const dropped = stored.filter((_, index) => !kept.has(index)).map((row) => row.seq);
  if (dropped.length > 0) {
    db.run(
      `UPDATE passages SET deleted_at = ?, updated_at = ?, embedding = NULL, embedding_b = NULL
       WHERE seq IN (SELECT value FROM json_each(?))`,
      [at, at, JSON.stringify(dropped)],
    );
  }
  deps.insertPassages(added);
  return dropped.length > 0 || added.length > 0;
}

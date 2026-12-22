import { randomUUID } from "node:crypto";
import type { Database } from "../storage";
import type { PageText } from "./passages";
import type { ProcessedPassage } from "./processing";
import { withBulkPassageInsert } from "./searchCatalog";

/**
 * Inserts Passages with explicit monotonic `seq` values and a single post-batch data-stamp bump
 * instead of `RETURNING seq` + per-row trigger writes (#231).
 */
export function insertPassagesFast(
  db: Database,
  index: (seq: number, keywords: string, ownKeywords: string) => void,
  now: () => string,
  documentId: string,
  contentHash: string,
  passages: readonly ProcessedPassage[],
): void {
  if (passages.length === 0) return;
  const at = now();
  withBulkPassageInsert(db, () => {
    const startRow = db.get<{ next: number }>(
      "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM passages",
    );
    let seq = Number(startRow?.next ?? 1);
    for (const passage of passages) {
      db.run(
        `INSERT INTO passages (seq, id, document_id, content_hash, position, page_from, page_to,
           window_from, window_to, text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          BigInt(seq),
          randomUUID(),
          documentId,
          contentHash,
          BigInt(passage.position),
          passage.pageFrom === null ? null : BigInt(passage.pageFrom),
          passage.pageTo === null ? null : BigInt(passage.pageTo),
          BigInt(passage.windowFrom),
          BigInt(passage.windowTo),
          passage.text,
          at,
          at,
        ],
      );
      index(seq, passage.keywords, passage.ownKeywords);
      seq += 1;
    }
  });
}

/** Deletes the stored Pages of one Document version. */
export function deletePages(
  db: Database,
  version: { documentId: string; contentHash: string },
  at: string,
): void {
  db.run(
    `UPDATE document_pages SET deleted_at = ?, updated_at = ?
     WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL`,
    [at, at, version.documentId, version.contentHash],
  );
}

/** Inserts stored Pages (`document_pages`) for one Document version. */
export function insertPagesFast(
  db: Database,
  now: () => string,
  documentId: string,
  contentHash: string,
  pages: readonly PageText[],
  versionAt: string,
): void {
  if (pages.length === 0) return;
  const at = now();
  for (const { page, text, kind, label, anchors, scaleMarker } of pages) {
    db.run(
      `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors,
         scale_marker, text, created_at, updated_at, version_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        documentId,
        contentHash,
        page === null ? null : BigInt(page),
        kind ?? "page",
        label ? JSON.stringify(label) : null,
        anchors && anchors.length > 0 ? JSON.stringify(anchors) : null,
        scaleMarker ?? "",
        text,
        at,
        at,
        versionAt,
      ],
    );
  }
}

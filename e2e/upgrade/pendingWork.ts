/**
 * Version-driven checks of whether an upgrade snapshot has pending schema migrations or Document
 * re-reads in this build. Derived purely from the snapshot's SQLite database against the running
 * build's own `migrations` and `processingVersions` constants — never from release tag names.
 */

import {
  CURRENT_SINCE,
  HAN_CURRENT_SINCE,
  MISNAMED_CURRENT_SINCE,
  PICTURES_CURRENT_SINCE,
  PROCESSING_VERSION,
  SCAN_CURRENT_SINCE,
} from "../../src/core/documents/processingVersions";
import { hasTable, withDbCopy } from "./migrationState";

export {
  type PendingMigrations,
  pendingMigrations,
  type UnknownMigrations,
  unknownMigrations,
} from "./migrationState";

const HAS_HAN = "*[\u2e80-\u2fdf\u3400-\u9fff\uf900-\ufaff]*";
const NOT_STOPPED = "failure_reason IS NOT 'app-stopped'";
const MIN_SCAN_PAGE_TEXT = 200;
const KEPT_SCAN_MIN = 42;
const KEPT_SCAN_MAX_EXCLUSIVE = 44;

export interface PendingRereads {
  due: boolean;
  count: number;
  dueIds: string[];
  targetProcessingVersion: number;
  snapshotMinProcessingVersion: number;
  snapshotMaxProcessingVersion: number;
  byReason: Record<string, number>;
}

/**
 * Computes which Documents in `dataDir` this build's startup rules (`src/core/documents/index.ts`)
 * will queue to read again, from the snapshot's own `documents` rows and this build's version
 * constants.
 */
export async function pendingRereads(
  dataDir: string,
  options: { textRecognition?: boolean } = {},
): Promise<PendingRereads> {
  const textRecognition = options.textRecognition !== false;
  return withDbCopy(dataDir, (db) => {
    const range = db
      .prepare(
        `SELECT COALESCE(MIN(processing_version), 0) AS lo,
                COALESCE(MAX(processing_version), 0) AS hi
         FROM documents WHERE deleted_at IS NULL`,
      )
      .get() as { lo: number; hi: number } | undefined;

    const currentSinceJson = JSON.stringify(CURRENT_SINCE);
    const hasPages = hasTable(db, "document_pages");
    const hasPassages = hasTable(db, "passages");
    const hasWebPictures = hasTable(db, "web_page_pictures");

    // Matches `keepScannedPdfs` (`src/core/documents/scannedPdfsKept.ts`): scanned-only PDFs at
    // versions 42..43 are bumped in place rather than queued for re-read.
    const keptScannedIds = new Set<string>(
      hasPages
        ? (
            db
              .prepare(
                `SELECT id FROM documents
                 WHERE deleted_at IS NULL AND kind = 'pdf'
                   AND processing_version >= ? AND processing_version < ?
                   AND status IN ('ready', 'embedding', 'waiting-for-model')
                   AND NOT EXISTS (
                     SELECT 1 FROM document_pages dp
                     WHERE dp.document_id = documents.id
                       AND dp.content_hash = documents.content_hash
                       AND dp.deleted_at IS NULL
                       AND json_extract(dp.label, '$.scan') IS NULL)`,
              )
              .all(KEPT_SCAN_MIN, KEPT_SCAN_MAX_EXCLUSIVE) as { id: string }[]
          ).map((row) => row.id)
        : [],
    );

    const dueIds = new Set<string>();
    const byReason: Record<string, number> = {};
    const collect = (reason: string, rows: { id: string }[], skipKeptScanned = false) => {
      let added = 0;
      for (const { id } of rows) {
        if (skipKeptScanned && keptScannedIds.has(id)) continue;
        if (!dueIds.has(id)) {
          dueIds.add(id);
          added += 1;
        }
      }
      if (added > 0) byReason[reason] = added;
    };

    // Any Document already left queued/extracting before exit will be read on startup (`unfinished`),
    // except rows that the next `countStops` pass will mark `app-stopped` (`stops` reaching 2).
    const docCols = new Set(
      (db.prepare("PRAGMA table_info(documents)").all() as { name: string }[]).map(
        (col) => col.name,
      ),
    );
    const stopsGuard =
      docCols.has("stops") && docCols.has("opened")
        ? "AND NOT (stops + (opened = 1 OR status = 'extracting') >= 2)"
        : "";
    collect(
      "unfinished",
      db
        .prepare(
          `SELECT id FROM documents
           WHERE deleted_at IS NULL AND status IN ('queued', 'extracting')
             ${stopsGuard}
             AND ${NOT_STOPPED}`,
        )
        .all() as { id: string }[],
    );

    collect(
      "currentSince",
      db
        .prepare(
          `SELECT id FROM documents
           WHERE deleted_at IS NULL
             AND processing_version < coalesce(json_extract(?, '$.' || kind), ?)
             AND status IN ('ready', 'embedding', 'waiting-for-model')
             AND ${NOT_STOPPED}`,
        )
        .all(currentSinceJson, PROCESSING_VERSION) as { id: string }[],
      true,
    );

    if (hasPassages) {
      collect(
        "han",
        db
          .prepare(
            `SELECT id FROM documents
             WHERE deleted_at IS NULL AND processing_version < ?
               AND status IN ('ready', 'embedding', 'waiting-for-model')
               AND ${NOT_STOPPED}
               AND (name GLOB ? OR EXISTS (
                 SELECT 1 FROM passages p
                 WHERE p.document_id = documents.id
                   AND p.deleted_at IS NULL AND p.text GLOB ?))`,
          )
          .all(HAN_CURRENT_SINCE, HAS_HAN, HAS_HAN) as { id: string }[],
        true,
      );
    }

    collect(
      "emptyOffice",
      db
        .prepare(
          `SELECT id FROM documents
           WHERE deleted_at IS NULL AND kind IN ('pptx', 'xlsx') AND status = 'no-text'
             AND processing_version < json_extract(?, '$.' || kind)`,
        )
        .all(currentSinceJson) as { id: string }[],
    );

    collect(
      "misnamed",
      db
        .prepare(
          `SELECT id FROM documents
           WHERE deleted_at IS NULL AND status = 'failed'
             AND kind NOT IN ('web', 'transcript')
             AND (failure_reason = 'unreadable'
                  OR (kind = 'image' AND failure_reason = 'picture-unreadable'))
             AND processing_version < ?`,
        )
        .all(MISNAMED_CURRENT_SINCE) as { id: string }[],
    );

    collect(
      "officeUnreadable",
      db
        .prepare(
          `SELECT id FROM documents
           WHERE deleted_at IS NULL AND kind IN ('docx', 'pptx', 'xlsx')
             AND status = 'failed' AND failure_reason = 'unreadable'
             AND processing_version < coalesce(json_extract(?, '$.' || kind), ?)`,
        )
        .all(currentSinceJson, PROCESSING_VERSION) as { id: string }[],
    );

    if (textRecognition && hasPages) {
      collect(
        "scan",
        db
          .prepare(
            `SELECT id FROM documents
             WHERE deleted_at IS NULL AND kind IN ('pdf', 'image')
               AND processing_version < ?
               AND status IN ('ready', 'embedding', 'waiting-for-model', 'no-text')
               AND ${NOT_STOPPED}
               AND (status = 'no-text' OR EXISTS (
                 SELECT 1 FROM document_pages dp
                 WHERE dp.document_id = documents.id
                   AND dp.content_hash = documents.content_hash
                   AND dp.deleted_at IS NULL
                   AND (length(trim(dp.text)) < ?
                        OR json_extract(dp.label, '$.scan') IS NOT NULL)))`,
          )
          .all(SCAN_CURRENT_SINCE, MIN_SCAN_PAGE_TEXT) as { id: string }[],
        true,
      );
    }

    if (textRecognition && hasWebPictures) {
      collect(
        "webPictures",
        db
          .prepare(
            `SELECT id FROM documents
             WHERE deleted_at IS NULL AND kind = 'web' AND processing_version < ?
               AND status IN ('ready', 'embedding', 'waiting-for-model')
               AND ${NOT_STOPPED}
               AND EXISTS (
                 SELECT 1 FROM web_page_pictures wp
                 WHERE wp.document_id = documents.id
                   AND wp.content_hash = documents.content_hash
                   AND wp.deleted_at IS NULL)`,
          )
          .all(PICTURES_CURRENT_SINCE) as { id: string }[],
        true,
      );
    }

    return {
      due: dueIds.size > 0,
      count: dueIds.size,
      dueIds: [...dueIds],
      targetProcessingVersion: PROCESSING_VERSION,
      snapshotMinProcessingVersion: Number(range?.lo ?? 0),
      snapshotMaxProcessingVersion: Number(range?.hi ?? 0),
      byReason,
    };
  });
}

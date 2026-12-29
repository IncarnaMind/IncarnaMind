/**
 * Version-driven checks of whether an upgrade snapshot has pending schema migrations, Document
 * re-reads, or schema versions beyond an earlier release. Derived purely from the snapshot's
 * SQLite database against the running build's own `migrations` and document-processing version
 * constants — never from release tag names.
 */

import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CURRENT_SINCE,
  HAN_CURRENT_SINCE,
  MISNAMED_CURRENT_SINCE,
  PICTURES_CURRENT_SINCE,
  PROCESSING_VERSION,
  SCAN_CURRENT_SINCE,
} from "../../src/core/documents/processing";
import { migrations } from "../../src/core/storage/migrations";

const DATABASE_FILE = "incarnamind.db";
const HAS_HAN = "*[\u2e80-\u2fdf\u3400-\u9fff\uf900-\ufaff]*";
const NOT_STOPPED = "failure_reason IS NOT 'app-stopped'";
const MIN_SCAN_PAGE_TEXT = 200;
const KEPT_SCAN_MIN = 42;
const KEPT_SCAN_MAX_EXCLUSIVE = 44;

async function withDbCopy<T>(dataDir: string, use: (db: DatabaseSync) => T): Promise<T> {
  const scratch = await mkdtemp(join(tmpdir(), "incarnamind-upgrade-pending-"));
  try {
    const copied = join(scratch, DATABASE_FILE);
    for (const suffix of ["", "-wal", "-shm"]) {
      const source = join(dataDir, `${DATABASE_FILE}${suffix}`);
      if (existsSync(source)) await copyFile(source, join(scratch, `${DATABASE_FILE}${suffix}`));
    }
    const db = new DatabaseSync(copied);
    try {
      return use(db);
    } finally {
      db.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

function readAppliedVersions(db: DatabaseSync): number[] {
  if (hasTable(db, "schema_migrations")) {
    const rows = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as {
      version: number;
    }[];
    return rows.map((row) => Number(row.version));
  }
  const legacy = Number(
    (db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined)
      ?.user_version ?? 0,
  );
  if (legacy <= 0) return [];
  const applied = migrations.map((m) => m.version).filter((v) => v <= legacy);
  if (legacy > (migrations.at(-1)?.version ?? 0)) applied.push(legacy);
  return applied;
}

export interface PendingMigrations {
  due: boolean;
  appliedMax: number;
  targetMax: number;
  pending: number[];
}

/** Whether `dataDir` has any schema migrations in this build that have not been applied yet. */
export async function pendingMigrations(dataDir: string): Promise<PendingMigrations> {
  return withDbCopy(dataDir, (db) => {
    const applied = readAppliedVersions(db);
    const appliedSet = new Set(applied);
    const pending = migrations.map((m) => m.version).filter((v) => !appliedSet.has(v));
    return {
      due: pending.length > 0,
      appliedMax: applied.length > 0 ? Math.max(...applied) : 0,
      targetMax: migrations.at(-1)?.version ?? 0,
      pending,
    };
  });
}

export interface UnknownMigrations {
  shouldRefuse: boolean;
  appliedMax: number;
  knownMax: number;
  unknown: number[];
}

/**
 * Whether this build must refuse `dataDir` because it records schema migrations this build does
 * not know (matching `migrate()` in `src/core/storage/migrate.ts`).
 */
export async function unknownMigrations(dataDir: string): Promise<UnknownMigrations> {
  return withDbCopy(dataDir, (db) => {
    const applied = readAppliedVersions(db);
    const known = new Set(migrations.map((m) => m.version));
    const unknown = applied.filter((v) => !known.has(v));
    return {
      shouldRefuse: unknown.length > 0,
      appliedMax: applied.length > 0 ? Math.max(...applied) : 0,
      knownMax: migrations.at(-1)?.version ?? 0,
      unknown,
    };
  });
}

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

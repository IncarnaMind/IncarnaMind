import type { DocumentKind } from "../api";
import { writeFileReference } from "../referenceRecords/store";
import { createWriteRest, isRefusedWrite } from "../refusedWrites";
import type { Database } from "../storage";
import { storedFileProperties } from "./fileProperties";
import { NOT_STOPPED } from "./libraryHelpers";
import {
  HTML_METADATA_CURRENT_SINCE,
  METADATA_CURRENT_SINCE,
  METADATA_VERSION,
} from "./metadataVersion";
import { type MetadataJob, type MetadataResult, PROCESSING_VERSION } from "./processing";
import { writeQueued } from "./queuedStatus";

interface Waiting {
  id: string;
  kind: string;
  path: string;
  content_hash: string;
  stops: number;
}

/** As SQL: a Document `d` whose metadata an older version read. */
const OLDER = "d.metadata_version < CASE d.kind WHEN 'docx' THEN ? WHEN 'html' THEN ? ELSE ? END";
const CURRENT = [METADATA_VERSION, HTML_METADATA_CURRENT_SINCE, METADATA_CURRENT_SINCE].map(BigInt);

export interface MetadataFillOptions {
  db: Database;
  now(): string;
  isClosed(): boolean;
  enqueue(job: MetadataJob): void;
  /** The own text of a version's first Unit, as stored. */
  firstUnit(documentId: string, contentHash: string): string | null;
  /** A Document has its file's metadata now; `again`: and is to be processed again. */
  written(documentId: string, again: boolean): void;
  reportError(error: unknown): void;
}

/**
 * The one-time fill of creation dates (#53): `readNext` queues a metadata job for the
 * next Document whose metadata this version hasn't read (see
 * `METADATA_VERSION`; every Document from before migration 24), most
 * recently added first. Its text isn't extracted again and nothing is
 * embedded: the job reads the creation date in the file's metadata, and
 * the year written in the stored first Unit; of a Word file, also whether it may
 * hide text, and then its text is read again. One job at a time, each
 * queued when the last is done, so processing jobs queued meanwhile go
 * first. Documents being processed (which reads their date), in a paused
 * Linked folder, whose file isn't there, or skipped this session wait for
 * a later turn: at the next start, or when their folder is resumed.
 */
export function createMetadataFill(options: MetadataFillOptions) {
  const { db, now } = options;
  /** Documents whose metadata job didn't read their metadata this session. */
  const skipped = new Set<string>();
  /** Whether a metadata job is queued or under way: there is at most one. */
  let queued = false;
  const rest = createWriteRest(() => readNext(), options.reportError);

  function readNext(): void {
    if (options.isClosed() || queued || rest.resting()) return;
    const row = db.get<Waiting>(
      `SELECT d.id, d.kind, d.path, d.content_hash, d.stops FROM documents d
       WHERE d.deleted_at IS NULL AND ${OLDER}
         AND d.status NOT IN ('queued', 'extracting') AND d.file_status = 'available'
         AND ${NOT_STOPPED} AND d.id NOT IN (SELECT value FROM json_each(?))
         AND NOT EXISTS (SELECT 1 FROM linked_folders l
                         WHERE l.id = d.linked_folder_id AND l.paused = 1 AND l.deleted_at IS NULL)
       ORDER BY d.stops, d.created_at DESC, d.rowid DESC LIMIT 1`,
      [...CURRENT, JSON.stringify([...skipped])],
    );
    if (!row) return;
    queued = true;
    options.enqueue({
      task: "metadata",
      documentId: row.id,
      kind: row.kind as DocumentKind,
      file: row.path,
      contentHash: row.content_hash,
      firstUnit: options.firstUnit(row.id, row.content_hash),
      ...(row.stops > 0 && { alone: true as const }),
    });
  }

  /** Whether its Passages are of a version before this one, which left hidden text in (#5198). */
  const readEarlier = (documentId: string): boolean =>
    db.get(
      `SELECT 1 FROM documents WHERE id = ? AND processing_version < ?
         AND status IN ('ready', 'embedding', 'waiting-for-model')`,
      [documentId, BigInt(PROCESSING_VERSION)],
    ) !== undefined;

  function refused(): void {
    queued = false;
    rest.begin();
  }

  return {
    readNext,
    close: rest.end,
    /** Whether a Document's metadata is still to be read, now or at a later start. */
    waitsFor: (documentId: string): boolean =>
      db.get(`SELECT 1 FROM documents d WHERE d.id = ? AND ${OLDER}`, [documentId, ...CURRENT]) !==
      undefined,
    /** A write its job needs was refused: the same Document is read after a rest. */
    refused,
    /** What a metadata job came to. */
    read(job: MetadataJob, result: MetadataResult): void {
      queued = false;
      if (result.outcome === "read") {
        // Only for the version read, and unless processing it again read it meanwhile.
        const store = () => {
          const at = now();
          const updated = db.get<{ id: string }>(
            `UPDATE documents SET creation_date = ?, title = ?, file_properties = ?, saved_from = ?,
               metadata_version = ?, updated_at = ?
             WHERE id = ? AND content_hash = ? AND metadata_version < ? AND deleted_at IS NULL
             RETURNING id`,
            [
              result.creationDate,
              result.title,
              storedFileProperties(result.properties),
              result.savedFrom ?? null,
              BigInt(METADATA_VERSION),
              at,
              job.documentId,
              job.contentHash,
              BigInt(METADATA_VERSION),
            ],
          );
          if (!updated) return null;
          writeFileReference(db, job.documentId, result.reference, at);
          // Queued with its metadata, so a quit loses neither.
          const again = result.mayHideText === true && readEarlier(job.documentId);
          return { again: again && writeQueued(db, now, job.documentId) };
        };
        let written: ReturnType<typeof store>;
        try {
          written = db.transaction(store);
        } catch (error) {
          if (isRefusedWrite(error)) refused();
          throw error;
        }
        rest.written();
        // Its reference record is new, whatever else was found.
        if (written) options.written(job.documentId, written.again);
      } else {
        // The file changed (processing the new version reads its date), can't
        // be read now, or stopped the worker: tried again at the next start.
        skipped.add(job.documentId);
      }
      readNext();
    },
  };
}

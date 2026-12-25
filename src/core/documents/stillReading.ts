/**
 * The scanned pages of each Document whose text its Passages don't hold yet, while the rest of it
 * can be used (#3289): those still being read, and those read since its first store. They are
 * stored as its version's pending Units (`UnitLabel.pending`), so a restart knows them; this keeps
 * them in memory too, so listing the Library reads no Unit. A Document stays here until its last
 * store, or until it is read again from the start.
 */
import type { UnitLabel } from "../../shared/units";
import type { Database } from "../storage/database";
import { NOT_STOPPED } from "./libraryHelpers";

/** The statuses of a Document whose text can be searched, asked about and cited. */
export const USABLE_STATUSES: ReadonlySet<string> = new Set([
  "ready",
  "embedding",
  "waiting-for-model",
]);

export interface StillReading {
  /** Its pending pages of `contentHash`, from the Units a store just wrote; none forgets it. */
  stored(
    documentId: string,
    contentHash: string,
    units: readonly { page: number | null; label?: UnitLabel | null }[],
  ): void;
  /** Whether that version of it was stored with pages still to read, and its last store is to come. */
  has(documentId: string, contentHash: string | null): boolean;
  /** Whether a Document was stored while its scanned pages are read, its last store to come (#3289). */
  early(row: { id: string; status: string; content_hash: string | null }): boolean;
  /** The pending pages of that version, in order; empty for any other version. */
  pagesOf(documentId: string, contentHash: string | null): number[];
  /** The Documents with pending pages, with the version they are of. */
  all(): { documentId: string; contentHash: string }[];
  forget(documentId: string): void;
  /** Reads its pending pages again from its stored Units, as a start does: whether it has any. */
  reload(documentId: string): boolean;
}

export function createStillReading(db: Database): StillReading {
  const byDocument = new Map<string, { contentHash: string; pages: Set<number> }>();
  const load = (documentId: string | null) => {
    for (const row of db.all<{ document_id: string; content_hash: string; page: number }>(
      `SELECT dp.document_id, dp.content_hash, dp.page FROM document_pages dp
       JOIN documents d ON d.id = dp.document_id AND d.content_hash = dp.content_hash
       WHERE dp.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0 AND json_extract(dp.label, '$.pending') = 1
         AND d.status IN ('ready', 'embedding', 'waiting-for-model') AND ${NOT_STOPPED} AND (? IS NULL OR d.id = ?)
       ORDER BY dp.page`,
      [documentId, documentId],
    )) {
      const entry = byDocument.get(row.document_id);
      if (entry) entry.pages.add(row.page);
      else
        byDocument.set(row.document_id, {
          contentHash: row.content_hash,
          pages: new Set([row.page]),
        });
    }
  };
  load(null);
  return {
    stored(documentId, contentHash, units) {
      const pages = units.flatMap((unit) =>
        unit.label?.pending && unit.page !== null ? [unit.page] : [],
      );
      if (pages.length === 0) byDocument.delete(documentId);
      else byDocument.set(documentId, { contentHash, pages: new Set(pages) });
    },
    has: (documentId, contentHash) => byDocument.get(documentId)?.contentHash === contentHash,
    early: (row) =>
      USABLE_STATUSES.has(row.status) && byDocument.get(row.id)?.contentHash === row.content_hash,
    pagesOf(documentId, contentHash) {
      const entry = byDocument.get(documentId);
      return entry && entry.contentHash === contentHash
        ? [...entry.pages].sort((a, b) => a - b)
        : [];
    },
    all: () =>
      [...byDocument].map(([documentId, { contentHash }]) => ({ documentId, contentHash })),
    forget(documentId) {
      byDocument.delete(documentId);
    },
    reload(documentId) {
      byDocument.delete(documentId);
      load(documentId);
      return byDocument.has(documentId);
    },
  };
}

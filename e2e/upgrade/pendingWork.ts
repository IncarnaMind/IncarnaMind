/**
 * Version-driven checks of whether an upgrade snapshot has pending schema migrations or Document
 * re-reads in this build. Derived purely from the snapshot's SQLite database against the running
 * build's own `migrations` and `processingVersions` constants — never from release tag names.
 */

import { CURRENT_SINCE, PROCESSING_VERSION } from "../../src/core/documents/processingVersions";
import { withDbCopy } from "./migrationState";

export {
  type PendingMigrations,
  pendingMigrations,
  type UnknownMigrations,
  unknownMigrations,
} from "./migrationState";

export interface PendingRereads {
  due: boolean;
  count: number;
  targetProcessingVersion: number;
  snapshotMinProcessingVersion: number;
  snapshotMaxProcessingVersion: number;
}

/**
 * Whether any live Document in `dataDir` has `processing_version < CURRENT_SINCE[kind]`.
 * Other startup re-read rules (Han folding, scanned pages, misnamed files, etc.) are not checked
 * here and do not switch the upgrade pass's strict re-read assertions on.
 */
export async function pendingRereads(dataDir: string): Promise<PendingRereads> {
  return withDbCopy(dataDir, (db) => {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN processing_version < coalesce(json_extract(?, '$.' || kind), ?)
                                  THEN 1 ELSE 0 END), 0) AS dueCount,
                COALESCE(MIN(processing_version), 0) AS lo,
                COALESCE(MAX(processing_version), 0) AS hi
         FROM documents WHERE deleted_at IS NULL`,
      )
      .get(JSON.stringify(CURRENT_SINCE), PROCESSING_VERSION) as
      | { dueCount: number; lo: number; hi: number }
      | undefined;
    const count = Number(row?.dueCount ?? 0);
    return {
      due: count > 0,
      count,
      targetProcessingVersion: PROCESSING_VERSION,
      snapshotMinProcessingVersion: Number(row?.lo ?? 0),
      snapshotMaxProcessingVersion: Number(row?.hi ?? 0),
    };
  });
}

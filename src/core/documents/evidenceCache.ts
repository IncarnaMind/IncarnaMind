import type { Database } from "../storage";
import { documentDataStamp } from "./searchCatalog";
import { isSource } from "./sources";

export interface EvidenceSnapshot {
  stamp: string;
  citedByIds: readonly string[];
  ownFileExcluded: readonly string[];
  /** The Documents the User counts as evidence all the same. */
  counted: ReadonlySet<string>;
  ownWorkings: readonly string[];
  ownNoteDocs: readonly { id: string; mindId: string }[];
  duplicatedFrom: ReadonlyMap<string, string>;
}

/**
 * Stamp-keyed cache for the small sets `evidence.scope` filters out on every Check step
 * (agent-written files, un-cited workings, snapshots of Notes, and cited-by-path files).
 */
export function createEvidenceSnapshotCache(db: Database): () => EvidenceSnapshot {
  let cached: EvidenceSnapshot | null = null;
  return () => {
    const stamp = documentDataStamp(db);
    if (cached?.stamp === stamp) return cached;
    const citedByIds = db
      .all<{ id: string }>(
        "SELECT id FROM documents WHERE cited_by IS NOT NULL AND deleted_at IS NULL",
      )
      .map((row) => row.id);
    const ownFileExcluded = db
      .all<{ id: string }>(
        `SELECT d.id FROM documents d
         WHERE d.deleted_at IS NULL AND d.own_file IS NOT NULL AND d.counted_as_evidence = 0
           AND NOT EXISTS (
             SELECT 1 FROM document_groups a JOIN library_groups g ON g.id = a.group_id
             WHERE a.document_id = d.id AND a.deleted_at IS NULL AND g.deleted_at IS NULL
               AND g.counts_own_files = 1
           )`,
      )
      .map((row) => row.id);
    const counted = new Set(
      db
        .all<{ id: string }>(
          "SELECT id FROM documents WHERE deleted_at IS NULL AND counted_as_evidence = 1",
        )
        .map((row) => row.id),
    );
    const ownWorkings = db
      .all<{ id: string }>(
        `SELECT d.id FROM documents d
         WHERE d.deleted_at IS NULL AND d.not_cited = 1 AND ${isSource("d")}`,
      )
      .map((row) => row.id);
    const ownNoteDocs = db.all<{ id: string; mindId: string }>(
      `SELECT id, your_note_mind_id AS mindId FROM documents
         WHERE deleted_at IS NULL AND your_note_mind_id IS NOT NULL`,
    );
    const duplicatedFrom = new Map<string, string>();
    if (ownNoteDocs.length > 0) {
      for (const row of db.all<{ id: string; source: string }>(
        "SELECT id, duplicated_from_mind_id AS source FROM minds WHERE duplicated_from_mind_id IS NOT NULL",
      )) {
        duplicatedFrom.set(row.id, row.source);
      }
    }
    cached = {
      stamp,
      citedByIds,
      ownFileExcluded,
      counted,
      ownWorkings,
      ownNoteDocs,
      duplicatedFrom,
    };
    return cached;
  };
}

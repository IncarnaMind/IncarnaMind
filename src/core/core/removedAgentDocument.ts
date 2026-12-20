import { NOT_IN_A_FOLDER_ID } from "../api";
import { isSource } from "../documents/sources";
import type { Database } from "../storage";

export interface RemovedAgentDocument {
  id: string;
  name: string;
  contentHash: string;
}

interface RemovedRow {
  id: string;
  name: string;
  contentHash: string;
  citedBy: string | null;
  meetingMindId: string | null;
  groupId: string | null;
  groupSource: "automatic" | "user" | null;
}

interface FolderReach {
  liveFolderIds(): Set<string>;
  wallOf(folderId: string): string | null;
}

function folderKeyOf(db: Database, folders: FolderReach, row: RemovedRow): string {
  const live = folders.liveFolderIds();
  if (row.meetingMindId !== null) {
    const mind = db.get<{ folder_id: string | null }>("SELECT folder_id FROM minds WHERE id = ?", [
      row.meetingMindId,
    ]);
    const folderId = mind?.folder_id ?? null;
    return folderId !== null && live.has(folderId) ? folderId : NOT_IN_A_FOLDER_ID;
  }
  if (row.groupId !== null && live.has(row.groupId)) {
    if (folders.wallOf(row.groupId) !== null && row.groupSource !== "user") {
      return NOT_IN_A_FOLDER_ID;
    }
    return row.groupId;
  }
  return NOT_IN_A_FOLDER_ID;
}

/**
 * Looks up a soft-deleted Document when it still falls inside `reached` (or was cited outside by
 * path with `allowCitedOutside`), so `check_citations` reports removed Documents as `cant-check`
 * without revealing Documents outside the pairing's Folders (#406).
 */
export function findRemovedAgentDocument(
  db: Database,
  folders: FolderReach,
  documentId: string,
  reached: ReadonlySet<string>,
  allowCitedOutside: boolean,
): RemovedAgentDocument | null {
  const row = db.get<RemovedRow>(
    `SELECT d.id, d.name, d.content_hash AS contentHash, d.cited_by AS citedBy,
            d.meeting_mind_id AS meetingMindId, dg.group_id AS groupId, dg.source AS groupSource
     FROM documents d
     LEFT JOIN document_groups dg ON dg.document_id = d.id AND dg.deleted_at IS NULL
     WHERE d.id = ? AND d.deleted_at IS NOT NULL`,
    [documentId],
  );
  if (!row) return null;
  if (row.citedBy !== null) {
    return allowCitedOutside ? { id: row.id, name: row.name, contentHash: row.contentHash } : null;
  }
  const source = db.get(`SELECT 1 FROM documents d WHERE d.id = ? AND ${isSource("d")}`, [
    documentId,
  ]);
  if (!source) return null;
  return reached.has(folderKeyOf(db, folders, row))
    ? { id: row.id, name: row.name, contentHash: row.contentHash }
    : null;
}

/**
 * Soft-deleted source Documents inside `reached` whose `content_hash` begins with `prefix`
 * (validated lowercase hex), in deterministic id order (#406).
 */
export function findRemovedByFingerprint(
  db: Database,
  folders: FolderReach,
  prefix: string,
  reached: ReadonlySet<string>,
): RemovedAgentDocument[] {
  const rows = db.all<RemovedRow>(
    `SELECT d.id, d.name, d.content_hash AS contentHash, d.cited_by AS citedBy,
            d.meeting_mind_id AS meetingMindId, dg.group_id AS groupId, dg.source AS groupSource
     FROM documents d
     LEFT JOIN document_groups dg ON dg.document_id = d.id AND dg.deleted_at IS NULL
     WHERE d.deleted_at IS NOT NULL
       AND ${isSource("d")}
       AND lower(d.content_hash) LIKE ? ESCAPE '\\'
     ORDER BY d.id`,
    [`${prefix}%`],
  );
  return rows
    .filter((row) => reached.has(folderKeyOf(db, folders, row)))
    .map((row) => ({ id: row.id, name: row.name, contentHash: row.contentHash }));
}

export function removedDocumentLookups(
  db: Database,
  library: { folders(): { id: string }[]; wallOf(folderId: string): string | null },
) {
  const reach: FolderReach = {
    liveFolderIds: () => new Set(library.folders().map((f) => f.id)),
    wallOf: library.wallOf,
  };
  return {
    removedDocument: (
      documentId: string,
      reached: ReadonlySet<string>,
      allowCitedOutside: boolean,
    ) => findRemovedAgentDocument(db, reach, documentId, reached, allowCitedOutside),
    removedByFingerprint: (prefix: string, reached: ReadonlySet<string>) =>
      findRemovedByFingerprint(db, reach, prefix, reached),
  };
}

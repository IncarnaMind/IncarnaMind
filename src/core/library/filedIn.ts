import { documentDataStamp } from "../documents/searchCatalog";
import type { Database } from "../storage";

/**
 * Which Documents are filed in Folders: the Documents the User or Organize filed there, and the
 * Transcripts of the Meetings whose Notes are there, a Transcript having no Folder of its own
 * (#2528). A walled Folder holds only what the User filed in it.
 */
export function filedDocuments(db: Database, wallOf: (folderId: string) => string | null) {
  let cacheStamp = "";
  const filedCache = new Map<string, readonly string[]>();

  const resetIfStale = (): void => {
    const stamp = documentDataStamp(db);
    if (stamp !== cacheStamp) {
      cacheStamp = stamp;
      filedCache.clear();
    }
  };

  const transcriptIdsIn = (folderId: string): string[] =>
    db
      .all<{ id: string }>(
        `SELECT d.id FROM documents d JOIN minds n ON n.id = d.meeting_mind_id
         JOIN library_groups g ON g.id = n.folder_id
         WHERE g.id = ? AND g.deleted_at IS NULL AND n.deleted_at IS NULL AND d.deleted_at IS NULL`,
        [folderId],
      )
      .map((row) => row.id);

  /** The Documents filed in this Folder (a suggestion too, unless the Folder keeps its work inside it). */
  const filedDocumentIdsOf = (folderId: string): string[] => {
    resetIfStale();
    const cached = filedCache.get(folderId);
    if (cached !== undefined) return [...cached];
    const walled = wallOf(folderId) !== null;
    const ids = [
      ...db
        .all<{ document_id: string }>(
          `SELECT a.document_id FROM document_groups a JOIN library_groups g ON g.id = a.group_id JOIN documents d ON d.id = a.document_id WHERE g.id = ? AND g.deleted_at IS NULL AND a.deleted_at IS NULL AND d.deleted_at IS NULL${walled ? " AND a.source = 'user'" : ""}`,
          [folderId],
        )
        .map((row) => row.document_id),
      ...transcriptIdsIn(folderId),
    ];
    filedCache.set(folderId, ids);
    return [...ids];
  };

  /** The same for several Folders, in one batch (#3989). */
  const documentIdsIn = (folderIds: readonly string[]): string[] => {
    if (folderIds.length === 0) return [];
    if (folderIds.length === 1) return filedDocumentIdsOf(folderIds[0] ?? "");
    const walled: string[] = [];
    const open: string[] = [];
    for (const id of folderIds) {
      if (wallOf(id) !== null) walled.push(id);
      else open.push(id);
    }
    const ids: string[] = [];
    const queryFiled = (list: readonly string[], userOnly: boolean) => {
      if (list.length === 0) return;
      for (const row of db.all<{ document_id: string }>(
        `SELECT a.document_id FROM document_groups a
         JOIN library_groups g ON g.id = a.group_id
         JOIN documents d ON d.id = a.document_id
         WHERE g.id IN (SELECT value FROM json_each(?))
           AND g.deleted_at IS NULL AND a.deleted_at IS NULL AND d.deleted_at IS NULL${userOnly ? " AND a.source = 'user'" : ""}`,
        [JSON.stringify(list)],
      )) {
        ids.push(row.document_id);
      }
    };
    queryFiled(open, false);
    queryFiled(walled, true);
    for (const row of db.all<{ id: string }>(
      `SELECT d.id FROM documents d JOIN minds n ON n.id = d.meeting_mind_id
       JOIN library_groups g ON g.id = n.folder_id
       WHERE g.id IN (SELECT value FROM json_each(?))
         AND g.deleted_at IS NULL AND n.deleted_at IS NULL AND d.deleted_at IS NULL`,
      [JSON.stringify(folderIds)],
    )) {
      ids.push(row.id);
    }
    return ids;
  };

  return { transcriptIdsIn, filedDocumentIdsOf, documentIdsIn };
}

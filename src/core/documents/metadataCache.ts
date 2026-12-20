import { fileNameOf } from "../../shared/documentNames";
import type { DocumentKind } from "../api";
import type { Database } from "../storage";
import { documentDataStamp } from "./searchCatalog";

export interface NamedDocumentRow {
  id: string;
  name: string;
  kind: DocumentKind;
  contentHash: string;
}

/**
 * Stamp-keyed caches for lightweight Document metadata lookups (`hasText`, `problemIdsIn`,
 * `fileNames`, `named`) that previously hydrated full `Document` records on every Check step.
 */
export function createDocumentMetadataCache(db: Database) {
  let cachedHoldsText: { stamp: string; ids: ReadonlySet<string> } | null = null;
  let cachedProblemIds: { stamp: string; ids: ReadonlySet<string> } | null = null;
  let cachedFileNames: { stamp: string; map: ReadonlyMap<string, string> } | null = null;
  let cachedNamed: { stamp: string; map: ReadonlyMap<string, NamedDocumentRow> } | null = null;
  let cachedFolderIds: { stamp: string; map: ReadonlyMap<string, string> } | null = null;

  const holdsTextSet = (): ReadonlySet<string> => {
    const stamp = documentDataStamp(db);
    if (cachedHoldsText?.stamp === stamp) return cachedHoldsText.ids;
    const ids = new Set(
      db
        .all<{ id: string }>(
          `SELECT id FROM documents WHERE deleted_at IS NULL
           AND file_status <> 'missing' AND status <> 'no-text'
           AND (
             (status <> 'failed'
              AND NOT (failure_reason IS NOT NULL AND status IN ('ready', 'embedding', 'waiting-for-model')))
             OR (failure_reason IN ('pages-unread', 'forms-unread') AND page_count IS NOT NULL)
           )`,
        )
        .map((row) => row.id),
    );
    cachedHoldsText = { stamp, ids };
    return ids;
  };

  const problemIdSet = (): ReadonlySet<string> => {
    const stamp = documentDataStamp(db);
    if (cachedProblemIds?.stamp === stamp) return cachedProblemIds.ids;
    const ids = new Set(
      db
        .all<{ id: string }>(
          `SELECT id FROM documents WHERE deleted_at IS NULL
           AND (status IN ('failed', 'no-text') OR failure_reason IS NOT NULL OR unread_parts IS NOT NULL)`,
        )
        .map((row) => row.id),
    );
    cachedProblemIds = { stamp, ids };
    return ids;
  };

  const fileNameMap = (): ReadonlyMap<string, string> => {
    const stamp = documentDataStamp(db);
    if (cachedFileNames?.stamp === stamp) return cachedFileNames.map;
    const map = new Map<string, string>();
    for (const row of db.all<{ id: string; name: string; path: string }>(
      `SELECT d.id, d.name, d.path FROM documents d
       WHERE d.deleted_at IS NULL
         AND (d.kind <> 'web' OR NOT EXISTS (SELECT 1 FROM web_pages w WHERE w.document_id = d.id AND w.deleted_at IS NULL))`,
    )) {
      const file = fileNameOf(row.path);
      if (file.length > row.name.length + 1 && file.startsWith(`${row.name}.`)) {
        map.set(row.id, file);
      }
    }
    cachedFileNames = { stamp, map };
    return map;
  };

  const namedMap = (): ReadonlyMap<string, NamedDocumentRow> => {
    const stamp = documentDataStamp(db);
    if (cachedNamed?.stamp === stamp) return cachedNamed.map;
    const map = new Map<string, NamedDocumentRow>();
    for (const row of db.all<{
      id: string;
      name: string;
      kind: DocumentKind;
      content_hash: string;
    }>("SELECT id, name, kind, content_hash FROM documents WHERE deleted_at IS NULL")) {
      map.set(row.id, {
        id: row.id,
        name: row.name,
        kind: row.kind,
        contentHash: row.content_hash,
      });
    }
    cachedNamed = { stamp, map };
    return map;
  };

  const folderIdMap = (): ReadonlyMap<string, string> => {
    const stamp = documentDataStamp(db);
    if (cachedFolderIds?.stamp === stamp) return cachedFolderIds.map;
    const map = new Map<string, string>();
    for (const row of db.all<{ id: string; folder_id: string }>(
      "SELECT id, folder_id FROM documents WHERE deleted_at IS NULL AND folder_id IS NOT NULL",
    )) {
      map.set(row.id, row.folder_id);
    }
    cachedFolderIds = { stamp, map };
    return map;
  };

  return {
    hasText(documentIds: readonly string[]): boolean {
      if (documentIds.length === 0) return false;
      const set = holdsTextSet();
      if (set.size === 0) return false;
      return documentIds.some((id) => set.has(id));
    },

    problemIdsIn(documentIds?: readonly string[]): string[] {
      const set = problemIdSet();
      if (set.size === 0) return [];
      if (documentIds === undefined) return [...set];
      if (documentIds.length === 0) return [];
      const out: string[] = [];
      const seen = new Set<string>();
      for (const id of documentIds) {
        if (set.has(id) && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
      return out;
    },

    fileNames(documentIds: readonly string[]): Map<string, string> {
      const files = new Map<string, string>();
      if (documentIds.length === 0) return files;
      const all = fileNameMap();
      if (all.size === 0) return files;
      for (const id of documentIds) {
        const file = all.get(id);
        if (file !== undefined) files.set(id, file);
      }
      return files;
    },

    named(documentIds: readonly string[]): NamedDocumentRow[] {
      if (documentIds.length === 0) return [];
      const all = namedMap();
      const out: NamedDocumentRow[] = [];
      for (const id of documentIds) {
        const doc = all.get(id);
        if (doc !== undefined) out.push(doc);
      }
      return out;
    },

    folderIdsOf(documentIds: readonly string[]): Set<string> {
      const out = new Set<string>();
      if (documentIds.length === 0) return out;
      const all = folderIdMap();
      if (all.size === 0) return out;
      for (const id of documentIds) {
        const folderId = all.get(id);
        if (folderId !== undefined) out.add(folderId);
      }
      return out;
    },
  };
}

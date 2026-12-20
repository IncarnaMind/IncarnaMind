import type { LiveDocument } from "../../shared/citations";
import type { Database } from "../storage";
import { documentDataStamp } from "./searchCatalog";

export interface SizedDocumentRow {
  id: string;
  name: string;
  title: string | null;
  size: number;
}

export interface SearchableSql {
  where: string;
  params: (string | number | bigint | null)[];
}

/**
 * Stamp-keyed cache for read-heavy Document listings that are queried repeatedly during a Check
 * (`names`, `searchableIds`, `searchableBySize`). Every entry invalidates automatically when
 * `documentDataStamp(db)` advances on any Document, Passage, Folder, Wall or Transcript change.
 */
export function createDocumentReadCache(
  db: Database,
  deps: {
    searchable: (documentIds: readonly string[] | undefined) => SearchableSql;
    readSpeakers: (stored: string) => LiveDocument["speakers"];
  },
) {
  let cachedNames: { stamp: string; list: readonly LiveDocument[] } | null = null;
  let cachedIds: { stamp: string; ids: readonly string[] } | null = null;
  let cachedBySize: { stamp: string; rows: readonly SizedDocumentRow[] } | null = null;

  const queryIds = (documentIds: readonly string[] | undefined): string[] => {
    const { where, params } = deps.searchable(documentIds);
    return db
      .all<{ id: string }>(`SELECT d.id FROM documents d WHERE ${where}`, params)
      .map((row) => row.id);
  };

  const queryBySize = (documentIds: readonly string[] | undefined): SizedDocumentRow[] => {
    const { where, params } = deps.searchable(documentIds);
    return db
      .all<{ id: string; name: string; title: string | null; size: bigint | number }>(
        `SELECT d.id, d.name, d.title,
           (SELECT coalesce(sum(length(p.text)), 0) FROM passages p
             WHERE p.document_id = d.id AND p.deleted_at IS NULL) AS size
         FROM documents d WHERE ${where}
         ORDER BY size DESC, d.created_at DESC, d.rowid DESC`,
        params,
      )
      .map((row) => ({
        id: row.id,
        name: row.name,
        title: row.title,
        size: Number(row.size),
      }));
  };

  return {
    names(): readonly LiveDocument[] {
      const stamp = documentDataStamp(db);
      if (cachedNames?.stamp === stamp) return cachedNames.list;
      const list: readonly LiveDocument[] = db
        .all<{
          id: string;
          content_hash: string;
          name: string;
          title: string | null;
          speakers: string | null;
          not_cited: number;
        }>(
          `SELECT id, content_hash, name, title, speakers, not_cited FROM documents
           WHERE deleted_at IS NULL ORDER BY created_at DESC, rowid DESC`,
        )
        .map((row) => ({
          id: row.id,
          contentHash: row.content_hash,
          name: row.name,
          title: row.title,
          speakers: row.speakers === null ? null : deps.readSpeakers(row.speakers),
          notCited: row.not_cited === 1,
        }));
      cachedNames = { stamp, list };
      return list;
    },

    searchableIds(documentIds: readonly string[] | undefined): readonly string[] {
      if (documentIds !== undefined) return queryIds(documentIds);
      const stamp = documentDataStamp(db);
      if (cachedIds?.stamp === stamp) return cachedIds.ids;
      const ids = queryIds(undefined);
      cachedIds = { stamp, ids };
      return ids;
    },

    searchableBySize(documentIds: readonly string[] | undefined): SizedDocumentRow[] {
      if (documentIds !== undefined) return queryBySize(documentIds);
      const stamp = documentDataStamp(db);
      if (cachedBySize?.stamp === stamp) return [...cachedBySize.rows];
      const rows = queryBySize(undefined);
      cachedBySize = { stamp, rows };
      return [...rows];
    },
  };
}

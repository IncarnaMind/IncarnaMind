import type { LiveDocument } from "../../shared/citations";
import type { Database } from "../storage";
import { createDocumentMetadataCache } from "./metadataCache";
import { documentDataStamp } from "./searchCatalog";
import { isSource } from "./sources";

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

interface NonMissingCache {
  stamp: string;
  narrowed: boolean;
  ids: ReadonlySet<string>;
}

interface UnsearchableCache {
  stamp: string;
  reading: ReadonlySet<string>;
  unreadable: ReadonlySet<string>;
}

/**
 * Stamp-keyed cache for read-heavy Document listings that are queried repeatedly during a Check
 * (`names`, `searchableIds`, `searchableCount`, `searchableBySize`, `unsearchable`, `searchScope`).
 * Every entry invalidates automatically when `documentDataStamp(db)` advances on any Document,
 * Passage, Folder, Wall or Transcript change.
 */
export function createDocumentReadCache(
  db: Database,
  deps: {
    searchable: (documentIds: readonly string[] | undefined) => SearchableSql;
    readSpeakers: (stored: string) => LiveDocument["speakers"];
  },
) {
  const metadata = createDocumentMetadataCache(db);
  let cachedNames: { stamp: string; list: readonly LiveDocument[] } | null = null;
  let cachedIds: { stamp: string; ids: readonly string[]; set: ReadonlySet<string> } | null = null;
  let cachedBySize: { stamp: string; rows: readonly SizedDocumentRow[] } | null = null;
  let cachedNonMissingSources: NonMissingCache | null = null;
  let cachedNonMissingAll: NonMissingCache | null = null;
  let cachedUnsearchable: UnsearchableCache | null = null;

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

  const searchableEntry = (): {
    stamp: string;
    ids: readonly string[];
    set: ReadonlySet<string>;
  } => {
    const stamp = documentDataStamp(db);
    if (cachedIds?.stamp === stamp) return cachedIds;
    const ids = queryIds(undefined);
    cachedIds = { stamp, ids, set: new Set(ids) };
    return cachedIds;
  };

  const nonMissingEntry = (sources: boolean): NonMissingCache => {
    const stamp = documentDataStamp(db);
    const cached = sources ? cachedNonMissingSources : cachedNonMissingAll;
    if (cached?.stamp === stamp) return cached;
    const sourceFilter = sources ? ` AND ${isSource("d")}` : "";
    const narrowed = Boolean(
      db.get(
        `SELECT 1 FROM documents d WHERE d.deleted_at IS NULL
         AND (d.file_status = 'missing' ${sources ? `OR NOT ${isSource("d")}` : ""}) LIMIT 1`,
      ),
    );
    const ids = new Set(
      db
        .all<{ id: string }>(
          `SELECT d.id FROM documents d WHERE d.deleted_at IS NULL AND d.file_status <> 'missing'${sourceFilter}`,
        )
        .map((row) => row.id),
    );
    const entry: NonMissingCache = { stamp, narrowed, ids };
    if (sources) cachedNonMissingSources = entry;
    else cachedNonMissingAll = entry;
    return entry;
  };

  const unsearchableEntry = (): UnsearchableCache => {
    const stamp = documentDataStamp(db);
    if (cachedUnsearchable?.stamp === stamp) return cachedUnsearchable;
    const rows = db.all<{ id: string; reading: number; unreadable: number }>(
      `SELECT d.id,
         CASE WHEN d.status IN ('queued', 'extracting') AND d.file_status <> 'missing'
           AND NOT EXISTS (SELECT 1 FROM linked_folders l WHERE l.id = d.linked_folder_id
                           AND l.paused = 1 AND l.deleted_at IS NULL)
         THEN 1 ELSE 0 END AS reading,
         CASE WHEN d.status IN ('failed', 'no-text') OR d.file_status = 'missing'
         THEN 1 ELSE 0 END AS unreadable
       FROM documents d
       WHERE d.deleted_at IS NULL AND ${isSource("d")}
         AND (
           d.processing_version = 0
           OR NOT EXISTS (SELECT 1 FROM passages p WHERE p.document_id = d.id AND p.deleted_at IS NULL)
         )`,
    );
    const reading = new Set<string>();
    const unreadable = new Set<string>();
    for (const row of rows) {
      if (row.reading === 1) reading.add(row.id);
      if (row.unreadable === 1) unreadable.add(row.id);
    }
    cachedUnsearchable = { stamp, reading, unreadable };
    return cachedUnsearchable;
  };

  return {
    ...metadata,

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
      if (documentIds !== undefined) {
        const set = searchableEntry().set;
        const out: string[] = [];
        const seen = new Set<string>();
        for (const id of documentIds) {
          if (set.has(id) && !seen.has(id)) {
            seen.add(id);
            out.push(id);
          }
        }
        return out;
      }
      return searchableEntry().ids;
    },

    searchableCount(documentIds?: readonly string[]): number {
      const set = searchableEntry().set;
      if (documentIds === undefined) return set.size;
      if (documentIds.length === 0 || set.size === 0) return 0;
      const seen = new Set<string>();
      let count = 0;
      for (const id of documentIds) {
        if (set.has(id) && !seen.has(id)) {
          seen.add(id);
          count += 1;
        }
      }
      return count;
    },

    searchableBySize(documentIds: readonly string[] | undefined): SizedDocumentRow[] {
      if (documentIds !== undefined) return queryBySize(documentIds);
      const stamp = documentDataStamp(db);
      if (cachedBySize?.stamp === stamp) return [...cachedBySize.rows];
      const rows = queryBySize(undefined);
      cachedBySize = { stamp, rows };
      return [...rows];
    },

    searchScope(
      documentIds: readonly string[] | undefined,
      sources: boolean,
    ): string[] | undefined {
      const entry = nonMissingEntry(sources);
      if (documentIds === undefined) return entry.narrowed ? [...entry.ids] : undefined;
      if (documentIds.length === 0 || entry.ids.size === 0) return [];
      const out: string[] = [];
      const seen = new Set<string>();
      for (const id of documentIds) {
        if (entry.ids.has(id) && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
      return out;
    },

    unsearchable(documentIds?: readonly string[]): { reading: number; unreadable: number } {
      const entry = unsearchableEntry();
      if (documentIds === undefined) {
        return { reading: entry.reading.size, unreadable: entry.unreadable.size };
      }
      if (documentIds.length === 0 || (entry.reading.size === 0 && entry.unreadable.size === 0)) {
        return { reading: 0, unreadable: 0 };
      }
      let reading = 0;
      let unreadable = 0;
      const seen = new Set<string>();
      for (const id of documentIds) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (entry.reading.has(id)) reading += 1;
        if (entry.unreadable.has(id)) unreadable += 1;
      }
      return { reading, unreadable };
    },
  };
}

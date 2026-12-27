import type { Database } from "../storage";
import { detectLanguages, languageList, type TextLanguage } from "./textLanguage";

/** Spread evenly over the Document, its first and last among them: a call can change language halfway. */
const LANGUAGE_SAMPLE_PASSAGES = 6;
const LANGUAGE_SAMPLE_CHARACTERS = 600;
/** Of a Document with fewer Passages than that, each is read further: one of them may hold both halves. */
const SHORT_SAMPLE_CHARACTERS = 2000;

interface DocumentRow {
  id: string;
  content_hash: string;
}

export interface LanguageScanner {
  searchableLanguages(
    loadRows: () => readonly DocumentRow[],
    stamp: string | null,
    documentIds?: readonly string[],
  ): { language: TextLanguage; documents: number }[];
}

const MAX_SCOPED_LANGUAGE_ENTRIES = 32;

const canonicalIds = (documentIds: readonly string[]): readonly string[] => {
  const unique = [...new Set(documentIds)];
  unique.sort();
  return unique;
};

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * Caches each Document's detected languages by `(id, contentHash)` and batches the first scan over
 * large Libraries so asking for 10,000 Documents' languages takes one pass instead of 10,000
 * per-Document queries (#3989).
 */
export function createLanguageScanner(db: Database): LanguageScanner {
  const cache = new Map<string, { contentHash: string; languages: readonly TextLanguage[] }>();
  let allCache: { stamp: string; list: { language: TextLanguage; documents: number }[] } | null =
    null;
  let scopedStamp: string | null = null;
  const scopedCache = new Map<
    string,
    Array<{ ids: readonly string[]; list: { language: TextLanguage; documents: number }[] }>
  >();

  function read(wanted: readonly DocumentRow[]): void {
    const samples = new Map<string, string[]>();
    for (const passage of db.all<{ document_id: string; text: string }>(
      `WITH ends AS (
         SELECT d.id, (SELECT max(position) FROM passages
                       WHERE document_id = d.id AND deleted_at IS NULL) AS last
         FROM documents d
         WHERE d.id IN (SELECT value FROM json_each(?)) AND d.processing_version != 0
       ), places AS (
         SELECT DISTINCT ends.id, ends.last * step.value / ? AS position,
           CASE WHEN ends.last < ? THEN ? ELSE ? END AS characters
         FROM ends, json_each(?) step
       )
       SELECT p.document_id, substr(p.text, 1, places.characters) AS text
       FROM places CROSS JOIN passages p
         ON p.document_id = places.id AND p.position = places.position AND p.deleted_at IS NULL
       ORDER BY p.document_id, p.position`,
      [
        JSON.stringify(wanted.map((row) => row.id)),
        BigInt(LANGUAGE_SAMPLE_PASSAGES - 1),
        BigInt(LANGUAGE_SAMPLE_PASSAGES - 1),
        BigInt(SHORT_SAMPLE_CHARACTERS),
        BigInt(LANGUAGE_SAMPLE_CHARACTERS),
        JSON.stringify(Array.from({ length: LANGUAGE_SAMPLE_PASSAGES }, (_, step) => step)),
      ],
    )) {
      const list = samples.get(passage.document_id);
      if (list) list.push(passage.text);
      else samples.set(passage.document_id, [passage.text]);
    }
    for (const row of wanted) {
      const sample = samples.get(row.id);
      if (sample)
        cache.set(row.id, {
          contentHash: row.content_hash,
          languages: detectLanguages(sample.join("\n")),
        });
      else cache.delete(row.id);
    }
  }

  return {
    searchableLanguages(loadRows, stamp, documentIds) {
      const isAll = documentIds === undefined;
      if (isAll && stamp !== null && allCache?.stamp === stamp) return allCache.list;
      let sortedIds: readonly string[] | null = null;
      let bucketKey = "";
      if (!isAll && stamp !== null) {
        if (scopedStamp !== stamp) {
          scopedCache.clear();
          scopedStamp = stamp;
        }
        const targetIds = canonicalIds(documentIds);
        sortedIds = targetIds;
        bucketKey = targetIds.join("\0");
        const hit = scopedCache.get(bucketKey)?.find((entry) => sameIds(entry.ids, targetIds));
        if (hit) return hit.list;
      }
      const rows = loadRows();
      if (isAll && stamp !== null) {
        const live = new Set(rows.map((row) => row.id));
        for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
      }
      const uncached = rows.filter((row) => cache.get(row.id)?.contentHash !== row.content_hash);
      if (uncached.length > 0) read(uncached);
      const list = languageList(rows.flatMap((row) => cache.get(row.id)?.languages ?? []));
      if (isAll && stamp !== null) {
        allCache = { stamp, list };
      } else if (sortedIds !== null && stamp !== null) {
        if (scopedCache.size >= MAX_SCOPED_LANGUAGE_ENTRIES) {
          const oldest = scopedCache.keys().next().value;
          if (oldest !== undefined) scopedCache.delete(oldest);
        }
        const bucket = scopedCache.get(bucketKey) ?? [];
        bucket.push({ ids: sortedIds, list });
        scopedCache.set(bucketKey, bucket);
      }
      return list;
    },
  };
}

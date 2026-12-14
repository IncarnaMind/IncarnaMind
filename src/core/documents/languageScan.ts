import type { Database } from "../storage";
import { detectLanguage, languageList, type TextLanguage } from "./textLanguage";

const LANGUAGE_SAMPLE_PASSAGES = 4;
const LANGUAGE_SAMPLE_CHARACTERS = 1000;
const BATCH_UNCACHED_THRESHOLD = 20;

export interface LanguageScanner {
  documentLanguage(id: string, contentHash: string): TextLanguage | null;
  searchableLanguages(
    loadRows: () => readonly { id: string; content_hash: string }[],
    allLiveStamp: string | null,
  ): { language: TextLanguage; documents: number }[];
}

/**
 * Caches each Document's detected language by `(id, contentHash)` and batches the first scan over
 * large Libraries so asking for 10,000 Documents' languages takes one pass instead of 10,000
 * per-Document queries (#3989).
 */
export function createLanguageScanner(db: Database): LanguageScanner {
  const cache = new Map<string, { contentHash: string; language: TextLanguage | null }>();
  let allCache: { stamp: string; list: { language: TextLanguage; documents: number }[] } | null =
    null;

  function documentLanguage(id: string, contentHash: string): TextLanguage | null {
    const known = cache.get(id);
    if (known?.contentHash === contentHash) return known.language;
    const sample = db
      .all<{ text: string }>(
        `SELECT substr(text, 1, ?) AS text FROM passages
         WHERE document_id = ? AND deleted_at IS NULL ORDER BY position LIMIT ?`,
        [BigInt(LANGUAGE_SAMPLE_CHARACTERS), id, BigInt(LANGUAGE_SAMPLE_PASSAGES)],
      )
      .map((row) => row.text)
      .join("\n");
    const language = detectLanguage(sample);
    cache.set(id, { contentHash, language });
    return language;
  }

  function warmBatch(uncached: readonly { id: string; content_hash: string }[]): void {
    const samples = new Map<string, string[]>();
    const wantedIds = JSON.stringify(uncached.map((row) => row.id));
    for (const passage of db.all<{ document_id: string; text: string }>(
      `SELECT document_id, substr(text, 1, ?) AS text FROM passages
       WHERE deleted_at IS NULL
         AND document_id IN (SELECT value FROM json_each(?))
         AND position < ?
       ORDER BY document_id, position`,
      [BigInt(LANGUAGE_SAMPLE_CHARACTERS), wantedIds, BigInt(LANGUAGE_SAMPLE_PASSAGES)],
    )) {
      const list = samples.get(passage.document_id);
      if (list) list.push(passage.text);
      else samples.set(passage.document_id, [passage.text]);
    }
    for (const row of uncached) {
      const list = samples.get(row.id);
      if (!list) continue;
      cache.set(row.id, {
        contentHash: row.content_hash,
        language: detectLanguage(list.join("\n")),
      });
    }
  }

  return {
    documentLanguage,
    searchableLanguages(loadRows, allLiveStamp) {
      if (allLiveStamp !== null && allCache?.stamp === allLiveStamp) return allCache.list;
      const rows = loadRows();
      if (allLiveStamp !== null) {
        const live = new Set(rows.map((row) => row.id));
        for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
      }
      const uncached = rows.filter((row) => cache.get(row.id)?.contentHash !== row.content_hash);
      if (uncached.length > BATCH_UNCACHED_THRESHOLD) warmBatch(uncached);
      const list = languageList(rows.map((row) => documentLanguage(row.id, row.content_hash)));
      if (allLiveStamp !== null) allCache = { stamp: allLiveStamp, list };
      return list;
    },
  };
}

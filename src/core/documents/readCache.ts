import type { Database } from "../storage";
import { documentDataStamp } from "./searchCatalog";

const MAX_ENTRIES = 512;
/** Character ceiling per read cache (~8 MB); entries larger than a quarter aren't kept. */
export const MAX_READ_CACHE_CHARS = 4_000_000;
export const MAX_READ_CACHE_ENTRY_CHARS = MAX_READ_CACHE_CHARS / 4;

interface CacheEntry<V> {
  readonly value: V;
  readonly chars: number;
}

interface CacheState<V> {
  stamp: string;
  totalChars: number;
  entries: Map<string, CacheEntry<V>>;
}

const passageCaches = new WeakMap<Database, CacheState<unknown>>();
const pageCaches = new WeakMap<Database, CacheState<unknown>>();
const pagesWatched = new WeakSet<Database>();

function pagesDataStamp(db: Database): string | null {
  try {
    if (!pagesWatched.has(db)) {
      db.exec(
        `CREATE TEMP TABLE IF NOT EXISTS _read_pages_ver (v INTEGER NOT NULL);
         INSERT INTO temp._read_pages_ver (v) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM temp._read_pages_ver);`,
      );
      const existing = new Set(
        db
          .all<{ name: string }>("SELECT name FROM main.sqlite_master WHERE type = 'table'")
          .map((row) => row.name),
      );
      const stmts: string[] = [];
      for (const tbl of ["document_pages", "documents"] as const) {
        if (!existing.has(tbl)) continue;
        stmts.push(
          `CREATE TEMP TRIGGER IF NOT EXISTS _rpv_ins_${tbl} AFTER INSERT ON main.${tbl}
           BEGIN UPDATE _read_pages_ver SET v = v + 1; END;`,
          `CREATE TEMP TRIGGER IF NOT EXISTS _rpv_upd_${tbl} AFTER UPDATE ON main.${tbl}
           BEGIN UPDATE _read_pages_ver SET v = v + 1; END;`,
          `CREATE TEMP TRIGGER IF NOT EXISTS _rpv_del_${tbl} AFTER DELETE ON main.${tbl}
           BEGIN UPDATE _read_pages_ver SET v = v + 1; END;`,
        );
      }
      if (stmts.length > 0) db.exec(stmts.join("\n"));
      pagesWatched.add(db);
    }
    const row = db.get<{ v: number | bigint }>("SELECT v FROM temp._read_pages_ver LIMIT 1");
    const dv = Number(
      db.get<{ data_version: number | bigint }>("PRAGMA data_version")?.data_version ?? 0,
    );
    return `${Number(row?.v ?? 0)}:${dv}:${db.rollbacks?.() ?? 0}`;
  } catch {
    return null;
  }
}

function getLru<V>(
  weak: WeakMap<Database, CacheState<unknown>>,
  db: Database,
  stamp: string | null,
  key: string,
  compute: () => V,
  measure: (value: V) => number,
): V {
  if (stamp === null) return compute();
  let state = weak.get(db) as CacheState<V> | undefined;
  if (!state || state.stamp !== stamp) {
    state = { stamp, totalChars: 0, entries: new Map() };
    weak.set(db, state);
  }
  const hit = state.entries.get(key);
  if (hit !== undefined) {
    state.entries.delete(key);
    state.entries.set(key, hit);
    return hit.value;
  }
  const value = compute();
  const chars = Math.max(0, measure(value));
  if (chars > MAX_READ_CACHE_ENTRY_CHARS) return value;
  while (
    state.entries.size > 0 &&
    (state.entries.size >= MAX_ENTRIES || state.totalChars + chars > MAX_READ_CACHE_CHARS)
  ) {
    const oldest = state.entries.entries().next().value;
    if (!oldest) break;
    state.entries.delete(oldest[0]);
    state.totalChars -= oldest[1].chars;
  }
  state.entries.set(key, { value, chars });
  state.totalChars += chars;
  return value;
}

function measurePassage(value: unknown): number {
  if (!value || typeof value !== "object") return 64;
  const text = (value as { text?: unknown }).text;
  return (typeof text === "string" ? text.length : 0) + 128;
}

function measurePages(pages: readonly unknown[]): number {
  let total = 64;
  for (const page of pages) {
    if (!page || typeof page !== "object") {
      total += 64;
      continue;
    }
    const item = page as { text?: unknown; label?: unknown; scaleMarker?: unknown };
    total +=
      (typeof item.text === "string" ? item.text.length : 0) +
      (typeof item.label === "string" ? item.label.length : 0) +
      (typeof item.scaleMarker === "string" ? item.scaleMarker.length : 0) +
      64;
  }
  return total;
}

/** Caches `livePassage(db, passageId)` while `documents`/`passages` are unchanged. */
export function cachedLivePassage<V>(db: Database, passageId: string, compute: () => V): V {
  let stamp: string | null;
  try {
    stamp = documentDataStamp(db);
  } catch {
    stamp = null;
  }
  return getLru(passageCaches, db, stamp, passageId, compute, measurePassage);
}

/** Caches `pageTexts(docId, hash, from, to)` while `documents`/`document_pages` are unchanged. */
export function cachedPageTexts<Row, V>(
  db: Database,
  documentId: string,
  contentHash: string,
  from: number | null,
  to: number | null,
  mapRow: (row: Row) => V,
): readonly V[] {
  const key = `${documentId}\u0000${contentHash}\u0000${from ?? ""}\u0000${to ?? ""}`;
  return getLru(
    pageCaches,
    db,
    pagesDataStamp(db),
    key,
    () => {
      const range = from === null || to === null ? "" : "AND dp.page BETWEEN ? AND ?";
      const params = from === null || to === null ? [] : [BigInt(from), BigInt(to)];
      return db
        .all<Row>(
          `SELECT dp.page, dp.text, dp.kind, dp.label, dp.anchors, dp.scale_marker
         FROM document_pages dp
         JOIN documents d ON d.id = dp.document_id
         WHERE dp.document_id = ? AND dp.content_hash = ? AND dp.deleted_at IS NULL
           AND d.deleted_at IS NULL AND d.processing_version != 0 ${range}
         ORDER BY dp.page`,
          [documentId, contentHash, ...params],
        )
        .map(mapRow);
    },
    measurePages,
  );
}

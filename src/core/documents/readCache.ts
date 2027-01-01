import type { Database } from "../storage";
import { documentDataStamp } from "./searchCatalog";

const MAX_ENTRIES = 512;

interface CacheState<V> {
  stamp: string;
  entries: Map<string, V>;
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
): V {
  if (stamp === null) return compute();
  let state = weak.get(db) as CacheState<V> | undefined;
  if (!state || state.stamp !== stamp) {
    state = { stamp, entries: new Map() };
    weak.set(db, state);
  }
  if (state.entries.has(key)) {
    const hit = state.entries.get(key) as V;
    state.entries.delete(key);
    state.entries.set(key, hit);
    return hit;
  }
  const value = compute();
  if (state.entries.size >= MAX_ENTRIES) {
    const oldest = state.entries.keys().next().value;
    if (oldest !== undefined) state.entries.delete(oldest);
  }
  state.entries.set(key, value);
  return value;
}

/** Caches `livePassage(db, passageId)` while `documents`/`passages` are unchanged. */
export function cachedLivePassage<V>(db: Database, passageId: string, compute: () => V): V {
  let stamp: string | null;
  try {
    stamp = documentDataStamp(db);
  } catch {
    stamp = null;
  }
  return getLru(passageCaches, db, stamp, passageId, compute);
}

/** Caches `pageTexts(docId, hash, from, to)` while `documents`/`document_pages` are unchanged. */
export function cachedPageTexts<Row, V>(
  db: Database,
  documentId: string,
  contentHash: string,
  from: number | null,
  to: number | null,
  mapRow: (row: Row) => V,
): V[] {
  const key = `${documentId}\u0000${contentHash}\u0000${from ?? ""}\u0000${to ?? ""}`;
  return getLru(pageCaches, db, pagesDataStamp(db), key, () => {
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
  });
}

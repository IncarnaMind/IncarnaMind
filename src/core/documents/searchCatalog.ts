import type { Database } from "../storage";
import { hasLegacyOwn } from "./searchSql";

/**
 * In-memory map of live Documents and Passages for fast keyword search (#3989).
 * Built from `documents` and the covering index `passages_by_document` (no Passage text reads),
 * and invalidated whenever any Document, Passage, Folder, Wall or Transcript table changes.
 */
export interface PassageCatalog {
  readonly docIds: readonly string[];
  readonly docIndex: ReadonlyMap<string, number>;
  readonly contentHashOfDoc: readonly (string | null)[];
  readonly canonicalOfDoc: Int32Array;
  readonly hasDuplicates: boolean;
  readonly docOf: (seq: number) => number;
  readonly posOf: (seq: number) => number;
  readonly docOfName: (row: number) => number;
  readonly firstSeqOfDoc: Int32Array;
  readonly minSeqOfDoc: Int32Array;
  readonly maxSeqOfDoc: Int32Array;
  readonly totalPassages: number;
  readonly docsWithPassagesCount: number;
  readonly docsWithoutPassages: ReadonlySet<string>;
}

const WATCHED_TABLES = [
  "documents",
  "passages",
  "document_groups",
  "library_groups",
  "minds",
  "meetings",
  "own_files",
  "linked_folders",
  "agent_files",
] as const;

const WATCHED_DOCUMENT_UPDATE_COLS =
  "id, content_hash, deleted_at, file_status, status, failure_reason, keywords_version, cited_by, not_cited, own_file_folder_id, meeting_mind_id, folder_id, linked_folder_id, created_at";
const DENSE_LOOKUP_FLOOR = 500_000;
const DENSE_LOOKUP_FACTOR = 4;

const SIMPLE_FTS_TERM = /^[a-z0-9\u3400-\u9fff]+$/;

interface CatalogEntry {
  stamp: string;
  catalog: PassageCatalog;
}

interface LegacyEntry {
  stamp: string;
  legacy: boolean;
}

interface AvgdlEntry {
  stamp: string;
  avgdl: number;
}

const watchedDbs = new WeakSet<Database>();
const vocabReady = new WeakMap<Database, boolean>();
const catalogCache = new WeakMap<Database, CatalogEntry>();
const legacyCache = new WeakMap<Database, LegacyEntry>();
const avgdlCache = new WeakMap<Database, AvgdlEntry>();

function ensureWatchTriggers(db: Database): void {
  if (watchedDbs.has(db)) return;
  db.exec(
    `CREATE TEMP TABLE IF NOT EXISTS _search_doc_ver (v INTEGER NOT NULL);
     INSERT INTO temp._search_doc_ver (v) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM temp._search_doc_ver);`,
  );
  const existing = new Set(
    db
      .all<{ name: string }>("SELECT name FROM main.sqlite_master WHERE type = 'table'")
      .map((row) => row.name),
  );
  const stmts: string[] = [];
  for (const tbl of WATCHED_TABLES) {
    if (!existing.has(tbl)) continue;
    const updTarget =
      tbl === "documents"
        ? `UPDATE OF ${WATCHED_DOCUMENT_UPDATE_COLS} ON main.documents`
        : tbl === "agent_files"
          ? "UPDATE OF document_id, deleted_at ON main.agent_files"
          : `UPDATE ON main.${tbl}`;
    stmts.push(
      `CREATE TEMP TRIGGER IF NOT EXISTS _sdv_ins_${tbl} AFTER INSERT ON main.${tbl}
       BEGIN UPDATE _search_doc_ver SET v = v + 1; END;`,
      `CREATE TEMP TRIGGER IF NOT EXISTS _sdv_upd_${tbl} AFTER ${updTarget}
       BEGIN UPDATE _search_doc_ver SET v = v + 1; END;`,
      `CREATE TEMP TRIGGER IF NOT EXISTS _sdv_del_${tbl} AFTER DELETE ON main.${tbl}
       BEGIN UPDATE _search_doc_ver SET v = v + 1; END;`,
    );
  }
  if (stmts.length > 0) db.exec(stmts.join("\n"));
  watchedDbs.add(db);
}

function ensureVocabTables(db: Database): boolean {
  const known = vocabReady.get(db);
  if (known !== undefined) return known;
  try {
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS temp._own_vocab USING fts5vocab(main, passages_own_fts, row);
       CREATE VIRTUAL TABLE IF NOT EXISTS temp._names_vocab USING fts5vocab(main, document_names_fts, col);`,
    );
    vocabReady.set(db, true);
    return true;
  } catch {
    vocabReady.set(db, false);
    return false;
  }
}

/**
 * Changes whenever any Document, Passage, Folder, Wall or Transcript table changes on `db`,
 * or another connection commits (`PRAGMA data_version`). Unrelated writes such as agent activity
 * or usage events do not advance it (#3989).
 */
export function documentDataStamp(db: Database): string {
  ensureWatchTriggers(db);
  const v = Number(db.get<{ v: number | bigint }>("SELECT v FROM temp._search_doc_ver")?.v ?? 0);
  const dv = Number(
    db.get<{ data_version: number | bigint }>("PRAGMA data_version")?.data_version ?? 0,
  );
  return `${v}:${dv}`;
}

/** Cached `hasLegacyOwn(db)` invalidated automatically by `documentDataStamp`. */
export function hasLegacyOwnCached(db: Database): boolean {
  const stamp = documentDataStamp(db);
  const cached = legacyCache.get(db);
  if (cached && cached.stamp === stamp) return cached.legacy;
  const legacy = hasLegacyOwn(db);
  legacyCache.set(db, { stamp, legacy });
  return legacy;
}

/** Exact average token count per row of `passages_own_fts`, cached by `documentDataStamp`. */
export function ownAvgDocLength(db: Database, totalPassages: number): number {
  if (totalPassages <= 0) return 120;
  const stamp = documentDataStamp(db);
  const cached = avgdlCache.get(db);
  if (cached && cached.stamp === stamp) return cached.avgdl;
  let avgdl = 120;
  if (ensureVocabTables(db)) {
    const totalTokens = Number(
      db.get<{ s: number | bigint | null }>("SELECT sum(cnt) AS s FROM temp._own_vocab")?.s ?? 0,
    );
    if (totalTokens > 0) avgdl = totalTokens / totalPassages;
  }
  avgdlCache.set(db, { stamp, avgdl });
  return avgdl;
}

/**
 * Exact matching row counts in `passages_own_fts` and `document_names_fts` for one `keywordTerms`
 * term, using `fts5vocab` O(log V) lookups for plain single tokens and FTS5 `count(*)` otherwise.
 */
export function termDocCounts(
  db: Database,
  term: string,
  quoted: string,
): { pCount: number; nCount: number } {
  if (SIMPLE_FTS_TERM.test(term) && ensureVocabTables(db)) {
    const pCount = Number(
      db.get<{ doc: number | bigint }>("SELECT doc FROM temp._own_vocab WHERE term = ?", [term])
        ?.doc ?? 0,
    );
    const nCount = Number(
      db.get<{ doc: number | bigint }>(
        "SELECT doc FROM temp._names_vocab WHERE term = ? AND col = 'text'",
        [term],
      )?.doc ?? 0,
    );
    return { pCount, nCount };
  }
  const pCount = Number(
    db.get<{ c: number | bigint }>(
      "SELECT count(*) AS c FROM passages_own_fts WHERE passages_own_fts MATCH ?",
      [quoted],
    )?.c ?? 0,
  );
  const nCount = Number(
    db.get<{ c: number | bigint }>(
      "SELECT count(*) AS c FROM document_names_fts WHERE document_names_fts MATCH ?",
      [quoted],
    )?.c ?? 0,
  );
  return { pCount, nCount };
}

function buildCatalog(db: Database): PassageCatalog {
  const docRows = db.all<{ id: string; content_hash: string | null }>(
    `SELECT id, content_hash FROM documents
     WHERE deleted_at IS NULL
     ORDER BY file_status <> 'available', created_at, rowid`,
  );
  const docCount = docRows.length;
  const docIds: string[] = new Array(docCount);
  const contentHashOfDoc: (string | null)[] = new Array(docCount);
  const docIndex = new Map<string, number>();
  const canonicalOfDoc = new Int32Array(docCount);
  const firstByHash = new Map<string, number>();
  let hasDuplicates = false;
  for (let i = 0; i < docCount; i += 1) {
    const row = docRows[i];
    if (!row) continue;
    docIds[i] = row.id;
    contentHashOfDoc[i] = row.content_hash;
    docIndex.set(row.id, i);
    if (row.content_hash !== null) {
      const canonical = firstByHash.get(row.content_hash);
      if (canonical === undefined) {
        firstByHash.set(row.content_hash, i);
        canonicalOfDoc[i] = i;
      } else {
        canonicalOfDoc[i] = canonical;
        hasDuplicates = true;
      }
    } else {
      canonicalOfDoc[i] = i;
    }
  }

  // Uses covering index `passages_by_document (document_id, position) WHERE deleted_at IS NULL`.
  const passageRows = db.all<{ document_id: string; position: number; seq: number }>(
    "SELECT document_id, position, seq FROM passages WHERE deleted_at IS NULL",
  );
  let maxSeq = 0;
  for (const row of passageRows) {
    if (row.seq > maxSeq) maxSeq = row.seq;
  }
  const denseSeq = maxSeq <= Math.max(DENSE_LOOKUP_FLOOR, passageRows.length * DENSE_LOOKUP_FACTOR);
  const docOfSeqArr = denseSeq ? new Int32Array(maxSeq + 1).fill(-1) : null;
  const posOfSeqArr = denseSeq ? new Int32Array(maxSeq + 1) : null;
  const docOfSeqMap = denseSeq ? null : new Map<number, number>();
  const posOfSeqMap = denseSeq ? null : new Map<number, number>();
  const firstSeqOfDoc = new Int32Array(docCount).fill(-1);
  const firstPosOfDoc = new Int32Array(docCount).fill(2_147_483_647);
  const minSeqOfDoc = new Int32Array(docCount).fill(2_147_483_647);
  const maxSeqOfDoc = new Int32Array(docCount).fill(-1);
  let totalPassages = 0;

  for (const row of passageRows) {
    const d = docIndex.get(row.document_id);
    if (d === undefined) continue;
    if (docOfSeqArr && posOfSeqArr) {
      docOfSeqArr[row.seq] = d;
      posOfSeqArr[row.seq] = row.position;
    } else {
      docOfSeqMap?.set(row.seq, d);
      posOfSeqMap?.set(row.seq, row.position);
    }
    totalPassages += 1;
    const prevPos = firstPosOfDoc[d] ?? 2_147_483_647;
    if (row.position < prevPos || (row.position === prevPos && row.seq < (firstSeqOfDoc[d] ?? 0))) {
      firstPosOfDoc[d] = row.position;
      firstSeqOfDoc[d] = row.seq;
    }
    if (row.seq < (minSeqOfDoc[d] ?? 2_147_483_647)) minSeqOfDoc[d] = row.seq;
    if (row.seq > (maxSeqOfDoc[d] ?? -1)) maxSeqOfDoc[d] = row.seq;
  }

  const docsWithoutPassages = new Set<string>();
  let docsWithPassagesCount = 0;
  for (let i = 0; i < docCount; i += 1) {
    if (firstSeqOfDoc[i] === -1) {
      const id = docIds[i];
      if (id !== undefined) docsWithoutPassages.add(id);
    } else {
      docsWithPassagesCount += 1;
    }
  }

  const nameRows = db.all<{ row: number; document_id: string }>(
    "SELECT row, document_id FROM document_name_rows",
  );
  let maxNameRow = 0;
  for (const nr of nameRows) {
    if (nr.row > maxNameRow) maxNameRow = nr.row;
  }
  const denseName =
    maxNameRow <= Math.max(DENSE_LOOKUP_FLOOR, nameRows.length * DENSE_LOOKUP_FACTOR);
  const docOfNameArr = denseName ? new Int32Array(maxNameRow + 1).fill(-1) : null;
  const docOfNameMap = denseName ? null : new Map<number, number>();
  for (const nr of nameRows) {
    const d = docIndex.get(nr.document_id);
    if (d === undefined) continue;
    if (docOfNameArr) docOfNameArr[nr.row] = d;
    else docOfNameMap?.set(nr.row, d);
  }

  const docOf = docOfSeqArr
    ? (seq: number) => docOfSeqArr[seq] ?? -1
    : (seq: number) => docOfSeqMap?.get(seq) ?? -1;
  const posOf = posOfSeqArr
    ? (seq: number) => posOfSeqArr[seq] ?? 0
    : (seq: number) => posOfSeqMap?.get(seq) ?? 0;
  const docOfName = docOfNameArr
    ? (row: number) => docOfNameArr[row] ?? -1
    : (row: number) => docOfNameMap?.get(row) ?? -1;

  return {
    docIds,
    docIndex,
    contentHashOfDoc,
    canonicalOfDoc,
    hasDuplicates,
    docOf,
    posOf,
    docOfName,
    firstSeqOfDoc,
    minSeqOfDoc,
    maxSeqOfDoc,
    totalPassages,
    docsWithPassagesCount,
    docsWithoutPassages,
  };
}

/** Returns the cached `PassageCatalog` for `db`, rebuilding only when document data changed. */
export function passageCatalog(db: Database): PassageCatalog {
  const stamp = documentDataStamp(db);
  const existing = catalogCache.get(db);
  if (existing && existing.stamp === stamp) return existing.catalog;
  const catalog = buildCatalog(db);
  catalogCache.set(db, { stamp, catalog });
  return catalog;
}

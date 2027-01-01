import type { Database } from "../storage";
import type { NamedDocument } from "./documentOrder";
import { indexedTextKey } from "./indexedText";
import { hasLegacyOwn } from "./searchSql";

/**
 * In-memory map of live Documents and Passages for fast keyword search (#3989).
 * Built from `documents` and the covering index `passages_by_document` (no Passage text reads),
 * and invalidated whenever any Document, Passage, Folder, Wall or Transcript table changes.
 */
export interface PassageCatalog {
  readonly docIds: readonly string[];
  readonly documents: readonly NamedDocument[];
  readonly docIndex: ReadonlyMap<string, number>;
  readonly canonicalOfDoc: Int32Array;
  readonly hasDuplicates: boolean;
  readonly docOf: (seq: number) => number;
  readonly posOf: (seq: number) => number;
  readonly docOfName: (row: number) => number;
  readonly firstSeqOfDoc: Int32Array;
  readonly minSeqOfDoc: Int32Array;
  readonly maxSeqOfDoc: Int32Array;
  readonly totalPassages: number;
  readonly totalNameRows: number;
  readonly docsWithPassagesCount: number;
  readonly docsWithoutPassages: ReadonlySet<string>;
  /** True when any soft-deleted/missing Document, deleted Passage, or stale name row exists. */
  readonly hasNonLiveRows: boolean;
}

const WATCHED_TABLES = [
  "documents",
  "document_name_rows",
  "passages",
  "document_groups",
  "library_groups",
  "minds",
  "meetings",
  "own_files",
  "linked_folders",
  "agent_files",
  "web_pages",
] as const;

const WATCHED_DOCUMENT_UPDATE_COLS =
  "id, content_hash, name, title, kind, path, page_count, unread_parts, speakers, read_hidden_sheets, text_encoding, vault_root, aliases, deleted_at, file_status, status, processing_version, failure_reason, keywords_version, cited_by, not_cited, own_file, own_file_folder_id, counted_as_evidence, your_note_mind_id, meeting_mind_id, folder_id, linked_folder_id, created_at";
const WATCHED_MIND_UPDATE_COLS =
  "id, title, auto_title, kind, folder_id, deleted_at, purged_at, discarded_at, duplicated_from_mind_id";
const DENSE_LOOKUP_FLOOR = 500_000;
const DENSE_LOOKUP_FACTOR = 4;

interface CatalogEntry {
  stamp: string;
  catalog: PassageCatalog;
}

interface LegacyEntry {
  stamp: string;
  legacy: boolean;
}

const watchedDbs = new WeakSet<Database>();
const catalogCache = new WeakMap<Database, CatalogEntry>();
const legacyCache = new WeakMap<Database, LegacyEntry>();

function ensureWatchTriggers(db: Database): void {
  if (watchedDbs.has(db)) return;
  db.exec(
    `CREATE TEMP TABLE IF NOT EXISTS _search_doc_ver (v INTEGER NOT NULL);
     INSERT INTO temp._search_doc_ver (v) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM temp._search_doc_ver);
     CREATE TEMP TABLE IF NOT EXISTS _search_lend_ver (v INTEGER NOT NULL);
     INSERT INTO temp._search_lend_ver (v) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM temp._search_lend_ver);`,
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
        : tbl === "minds"
          ? `UPDATE OF ${WATCHED_MIND_UPDATE_COLS} ON main.minds`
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
  if (existing.has("agent_requests")) {
    stmts.push(
      `CREATE TEMP TRIGGER IF NOT EXISTS _slv_ins_agent_requests AFTER INSERT ON main.agent_requests
       BEGIN UPDATE _search_lend_ver SET v = v + 1; END;`,
      `CREATE TEMP TRIGGER IF NOT EXISTS _slv_upd_agent_requests AFTER UPDATE ON main.agent_requests
       BEGIN UPDATE _search_lend_ver SET v = v + 1; END;`,
      `CREATE TEMP TRIGGER IF NOT EXISTS _slv_del_agent_requests AFTER DELETE ON main.agent_requests
       BEGIN UPDATE _search_lend_ver SET v = v + 1; END;`,
    );
  }
  if (stmts.length > 0) db.exec(stmts.join("\n"));
  watchedDbs.add(db);
}

/**
 * Pauses the per-row `_sdv_ins_passages` TEMP trigger during a bulk Passage insert so thousands of
 * inserted rows do not execute thousands of `_search_doc_ver` updates, then restores the trigger
 * and bumps `_search_doc_ver` once (#231).
 */
export function withBulkPassageInsert<T>(db: Database, run: () => T): T {
  if (!watchedDbs.has(db)) return run();
  db.exec("DROP TRIGGER IF EXISTS temp._sdv_ins_passages;");
  try {
    return run();
  } finally {
    db.exec(
      `CREATE TEMP TRIGGER IF NOT EXISTS _sdv_ins_passages AFTER INSERT ON main.passages
       BEGIN UPDATE _search_doc_ver SET v = v + 1; END;
       UPDATE temp._search_doc_ver SET v = v + 1;`,
    );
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
  return `${v}:${dv}:${db.rollbacks?.() ?? 0}`;
}

/** Combined document-data and lending versions in one SQLite read for `reachVersion`. */
export function reachStamps(db: Database): { docStamp: string; lendVersion: number } {
  ensureWatchTriggers(db);
  const row = db.get<{ v: number | bigint; lv: number | bigint }>(
    "SELECT (SELECT v FROM temp._search_doc_ver) AS v, (SELECT v FROM temp._search_lend_ver) AS lv",
  );
  const dv = Number(
    db.get<{ data_version: number | bigint }>("PRAGMA data_version")?.data_version ?? 0,
  );
  return {
    docStamp: `${Number(row?.v ?? 0)}:${dv}:${db.rollbacks?.() ?? 0}`,
    lendVersion: Number(row?.lv ?? 0),
  };
}

/** Cached `hasLegacyOwn(db)` invalidated automatically by `documentDataStamp`. */
export function hasLegacyOwnCached(db: Database, knownStamp?: string): boolean {
  const stamp = knownStamp ?? documentDataStamp(db);
  const cached = legacyCache.get(db);
  if (cached && cached.stamp === stamp) return cached.legacy;
  const legacy = hasLegacyOwn(db);
  legacyCache.set(db, { stamp, legacy });
  return legacy;
}

function buildCatalog(db: Database): PassageCatalog {
  const docRows = db.all<{
    id: string;
    name: string;
    path: string | null;
    content_hash: string | null;
    read_hidden_sheets: number;
    text_encoding: string | null;
    processing_version: number;
  }>(
    `SELECT id, name, path, content_hash, read_hidden_sheets, text_encoding, processing_version FROM documents
     WHERE deleted_at IS NULL
     ORDER BY file_status <> 'available', created_at, rowid`,
  );
  const docCount = docRows.length;
  const docIds: string[] = new Array(docCount);
  const documents: NamedDocument[] = new Array(docCount);
  const docIndex = new Map<string, number>();
  const stagedDoc = new Uint8Array(docCount);
  const canonicalOfDoc = new Int32Array(docCount);
  const firstByText = new Map<string, number>();
  let hasDuplicates = false;
  for (let i = 0; i < docCount; i += 1) {
    const row = docRows[i];
    if (!row) continue;
    docIds[i] = row.id;
    documents[i] = { id: row.id, name: row.name, path: row.path };
    docIndex.set(row.id, i);
    const staging = row.processing_version === 0;
    if (staging) stagedDoc[i] = 1;
    const key = staging ? null : indexedTextKey(row);
    if (key !== null) {
      const canonical = firstByText.get(key);
      if (canonical === undefined) {
        firstByText.set(key, i);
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
    if (d === undefined || stagedDoc[d] === 1) continue;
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
  let liveNameRows = 0;
  for (const nr of nameRows) {
    const d = docIndex.get(nr.document_id);
    if (d === undefined) continue;
    liveNameRows += 1;
    if (docOfNameArr) docOfNameArr[nr.row] = d;
    else docOfNameMap?.set(nr.row, d);
  }
  const hasNonLiveRows =
    nameRows.length !== liveNameRows ||
    totalPassages !== passageRows.length ||
    db.get<{ d: number }>(
      "SELECT EXISTS(SELECT 1 FROM documents WHERE deleted_at IS NOT NULL OR file_status = 'missing') AS d",
    )?.d === 1 ||
    db.get<{ d: number }>("SELECT EXISTS(SELECT 1 FROM passages WHERE deleted_at IS NOT NULL) AS d")
      ?.d === 1;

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
    documents,
    docIndex,
    canonicalOfDoc,
    hasDuplicates,
    docOf,
    posOf,
    docOfName,
    firstSeqOfDoc,
    minSeqOfDoc,
    maxSeqOfDoc,
    totalPassages,
    totalNameRows: nameRows.length,
    docsWithPassagesCount,
    docsWithoutPassages,
    hasNonLiveRows,
  };
}

/** Returns the cached `PassageCatalog` for `db`, rebuilding only when document data changed. */
export function passageCatalog(db: Database, knownStamp?: string): PassageCatalog {
  const stamp = knownStamp ?? documentDataStamp(db);
  const existing = catalogCache.get(db);
  if (existing && existing.stamp === stamp) return existing.catalog;
  const catalog = buildCatalog(db);
  catalogCache.set(db, { stamp, catalog });
  return catalog;
}

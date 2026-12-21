/**
 * Bulk side-table loaders for `documents.list()`, `documents.reading()` and the check record
 * (#4411): one query per side table instead of five per Document row.
 */

import { readStoredSpeakers } from "../../shared/speakers";
import type {
  Document,
  DocumentFoundSource,
  DocumentTag,
  ReferenceRecord,
  TagSource,
  WebPageInfo,
} from "../api";
import { referencesOfDocuments } from "../referenceRecords/store";
import { foundSourcesOfDocuments } from "../sources/store";
import type { Database } from "../storage";
import { keywordText } from "./keywords";
import { type WebPageRow, webPageFromRows } from "./web/store";

/** Above this many rows, scanning live side-table rows beats passing a JSON id list. */
const BULK_ALL_THRESHOLD = 500;

export interface DocumentSideTables {
  tags: ReadonlyMap<string, DocumentTag[]>;
  references: ReadonlyMap<string, ReferenceRecord>;
  foundSources: ReadonlyMap<string, DocumentFoundSource | null>;
  importedMinds: ReadonlyMap<string, string>;
  handedBy: ReadonlyMap<string, string>;
  webPages: ReadonlyMap<string, WebPageInfo>;
}

/** Document fields the check record reads (no tags, reference, found source, import or handed-by). */
export type CheckRecordDocument = Pick<
  Document,
  "id" | "contentHash" | "name" | "title" | "speakers" | "notCited" | "path" | "size" | "web"
>;

function tagsOfDocuments(
  db: Database,
  documentIds: readonly string[] | null,
): Map<string, DocumentTag[]> {
  if (documentIds !== null && documentIds.length === 0) return new Map();
  const rows =
    documentIds === null
      ? db.all<{
          document_id: string;
          tag_id: string;
          source: TagSource;
          confidence: number | null;
          needs_review: number;
        }>(
          `SELECT l.document_id, l.tag_id, l.source, l.confidence, l.needs_review
           FROM document_tags l JOIN tags t ON t.id = l.tag_id
           WHERE l.deleted_at IS NULL AND t.deleted_at IS NULL
           ORDER BY CASE WHEN t.kind IS NOT NULL AND t.name = '' THEN t.kind ELSE t.name END
             COLLATE NOCASE, t.created_at, t.rowid`,
        )
      : db.all<{
          document_id: string;
          tag_id: string;
          source: TagSource;
          confidence: number | null;
          needs_review: number;
        }>(
          `SELECT l.document_id, l.tag_id, l.source, l.confidence, l.needs_review
           FROM document_tags l JOIN tags t ON t.id = l.tag_id
           WHERE l.document_id IN (SELECT value FROM json_each(?))
             AND l.deleted_at IS NULL AND t.deleted_at IS NULL
           ORDER BY CASE WHEN t.kind IS NOT NULL AND t.name = '' THEN t.kind ELSE t.name END
             COLLATE NOCASE, t.created_at, t.rowid`,
          [JSON.stringify(documentIds)],
        );
  const byDocument = new Map<string, DocumentTag[]>();
  for (const row of rows) {
    let list = byDocument.get(row.document_id);
    if (!list) {
      list = [];
      byDocument.set(row.document_id, list);
    }
    list.push({
      tagId: row.tag_id,
      source: row.source,
      confidence: row.confidence,
      needsReview: row.needs_review !== 0,
    });
  }
  return byDocument;
}

function importedMindsOfDocuments(
  db: Database,
  documentIds: readonly string[] | null,
): Map<string, string> {
  if (documentIds !== null && documentIds.length === 0) return new Map();
  const rows =
    documentIds === null
      ? db.all<{ document_id: string; mind_id: string }>(
          `SELECT p.document_id, p.mind_id
           FROM word_packages p JOIN minds m ON m.id = p.mind_id
           WHERE p.deleted_at IS NULL AND m.deleted_at IS NULL
           ORDER BY p.created_at DESC, p.rowid DESC`,
        )
      : db.all<{ document_id: string; mind_id: string }>(
          `SELECT p.document_id, p.mind_id
           FROM word_packages p JOIN minds m ON m.id = p.mind_id
           WHERE p.document_id IN (SELECT value FROM json_each(?))
             AND p.deleted_at IS NULL AND m.deleted_at IS NULL
           ORDER BY p.created_at DESC, p.rowid DESC`,
          [JSON.stringify(documentIds)],
        );
  const byDocument = new Map<string, string>();
  for (const row of rows) {
    if (!byDocument.has(row.document_id)) byDocument.set(row.document_id, row.mind_id);
  }
  return byDocument;
}

function handedByOfDocuments(
  db: Database,
  documentIds: readonly string[] | null,
): Map<string, string> {
  if (documentIds !== null && documentIds.length === 0) return new Map();
  const rows =
    documentIds === null
      ? db.all<{ document_id: string; agent: string }>(
          `SELECT document_id, agent FROM agent_files
           WHERE document_id IS NOT NULL AND deleted_at IS NULL
           ORDER BY created_at, rowid`,
        )
      : db.all<{ document_id: string; agent: string }>(
          `SELECT document_id, agent FROM agent_files
           WHERE document_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
           ORDER BY created_at, rowid`,
          [JSON.stringify(documentIds)],
        );
  const byDocument = new Map<string, string>();
  for (const row of rows) {
    if (!byDocument.has(row.document_id)) byDocument.set(row.document_id, row.agent);
  }
  return byDocument;
}

export function webPagesOfDocuments(
  db: Database,
  documentIds: readonly string[],
): Map<string, WebPageInfo> {
  if (documentIds.length === 0) return new Map();
  const rows =
    documentIds.length > BULK_ALL_THRESHOLD
      ? db.all<WebPageRow & { document_id: string }>(
          `SELECT document_id, content_hash, address, site_name, author, published, fetched_at,
             pictures_left_out, origin, look_status, look_hash, look_saved_at, look_failure
           FROM web_pages
           WHERE deleted_at IS NULL ORDER BY fetched_at DESC, rowid DESC`,
        )
      : db.all<WebPageRow & { document_id: string }>(
          `SELECT document_id, content_hash, address, site_name, author, published, fetched_at,
             pictures_left_out, origin, look_status, look_hash, look_saved_at, look_failure
           FROM web_pages
           WHERE document_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
           ORDER BY fetched_at DESC, rowid DESC`,
          [JSON.stringify(documentIds)],
        );
  const grouped = new Map<string, WebPageRow[]>();
  for (const row of rows) {
    let list = grouped.get(row.document_id);
    if (!list) {
      list = [];
      grouped.set(row.document_id, list);
    }
    list.push(row);
  }
  const byDocument = new Map<string, WebPageInfo>();
  for (const [id, list] of grouped) {
    const info = webPageFromRows(list);
    if (info) byDocument.set(id, info);
  }
  return byDocument;
}

/** Loads all five side tables (plus `web_pages` when web Documents are present) in bulk. */
export function loadDocumentSides(
  db: Database,
  rows: readonly { id: string; kind: string }[],
  allLive: boolean,
): DocumentSideTables {
  const filterIds = allLive || rows.length > BULK_ALL_THRESHOLD ? null : rows.map((row) => row.id);
  const webIds = rows.filter((row) => row.kind === "web").map((row) => row.id);
  return {
    tags: tagsOfDocuments(db, filterIds),
    references: referencesOfDocuments(db, filterIds),
    foundSources: foundSourcesOfDocuments(db, filterIds),
    importedMinds: importedMindsOfDocuments(db, filterIds),
    handedBy: handedByOfDocuments(db, filterIds),
    webPages: webPagesOfDocuments(db, webIds),
  };
}

/** Live Documents with only the columns the check record reads (`refs` limits to referenced rows). */
export function listCheckRecordDocuments(
  db: Database,
  refs?: { ids: readonly string[]; hashes: readonly string[] },
): CheckRecordDocument[] {
  type CheckDocRow = {
    id: string;
    content_hash: string;
    name: string;
    title: string | null;
    speakers: string | null;
    not_cited: number;
    path: string;
    size: number;
    kind: string;
  };
  let rows: CheckDocRow[];
  if (!refs) {
    rows = db.all<CheckDocRow>(
      `SELECT id, content_hash, name, title, speakers, not_cited, path, size, kind
       FROM documents WHERE deleted_at IS NULL ORDER BY created_at DESC, rowid DESC`,
    );
  } else if (refs.ids.length === 0 && refs.hashes.length === 0) {
    return [];
  } else if (refs.ids.length > 0 && refs.hashes.length > 0) {
    rows = db.all<CheckDocRow>(
      `SELECT id, content_hash, name, title, speakers, not_cited, path, size, kind
       FROM documents WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))
       UNION
       SELECT id, content_hash, name, title, speakers, not_cited, path, size, kind
       FROM documents WHERE deleted_at IS NULL AND content_hash IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(refs.ids), JSON.stringify(refs.hashes)],
    );
  } else if (refs.ids.length > 0) {
    rows = db.all<CheckDocRow>(
      `SELECT id, content_hash, name, title, speakers, not_cited, path, size, kind
       FROM documents WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(refs.ids)],
    );
  } else {
    rows = db.all<CheckDocRow>(
      `SELECT id, content_hash, name, title, speakers, not_cited, path, size, kind
       FROM documents WHERE deleted_at IS NULL AND content_hash IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(refs.hashes)],
    );
  }
  const webIds = rows.filter((row) => row.kind === "web").map((row) => row.id);
  const webPages = webPagesOfDocuments(db, webIds);
  return rows.map((row) => ({
    id: row.id,
    contentHash: row.content_hash,
    name: row.name,
    title: row.title,
    speakers: row.speakers === null ? null : readStoredSpeakers(row.speakers).speakers,
    notCited: row.not_cited === 1,
    path: row.path,
    size: row.size,
    web: row.kind === "web" ? (webPages.get(row.id) ?? null) : null,
  }));
}

/** Loads id, name and live passage text for `documentIds` in one query (#4837). */
export function loadDocumentTexts(
  db: Database,
  documentIds: readonly string[],
): { id: string; name: string; text: string }[] {
  if (documentIds.length === 0) return [];
  const rows = db.all<{ id: string; name: string; text: string | null }>(
    `SELECT d.id, d.name, p.text
     FROM documents d
     LEFT JOIN passages p ON p.document_id = d.id AND p.deleted_at IS NULL
     WHERE d.id IN (SELECT value FROM json_each(?)) AND d.deleted_at IS NULL
     ORDER BY d.id, p.position`,
    [JSON.stringify(documentIds)],
  );
  const byId = new Map<string, { id: string; name: string; parts: string[] }>();
  for (const row of rows) {
    let entry = byId.get(row.id);
    if (!entry) {
      entry = { id: row.id, name: row.name, parts: [] };
      byId.set(row.id, entry);
    }
    if (row.text) entry.parts.push(row.text);
  }
  return [...byId.values()].map(({ id, name, parts }) => ({ id, name, text: parts.join("\n") }));
}

const PASSAGE_PHRASE_SQL =
  "SELECT p.document_id FROM passages_fts JOIN passages p ON p.seq = passages_fts.rowid JOIN documents d ON d.id = p.document_id WHERE passages_fts MATCH ?1 AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND d.processing_version != 0";

const NAME_PHRASE_SQL =
  "SELECT n.document_id FROM document_names_fts n JOIN documents d ON d.id = n.document_id WHERE document_names_fts MATCH ?1 AND d.deleted_at IS NULL";

/**
 * Whether any live Document in `candidateIds` holds `phrase` in its indexed Passage text or name
 * via FTS5, without loading those Documents' text into memory (#4837).
 */
export function anyDocumentHoldsPhrase(
  db: Database,
  phrase: string,
  candidateIds: ReadonlySet<string>,
): boolean {
  if (candidateIds.size === 0) return false;
  const indexed = keywordText(phrase);
  if (!indexed) return false;
  const ftsQuery = `"${indexed.replaceAll('"', '""')}"`;
  const holds = (sql: string): boolean => {
    if (db.eachRow) {
      let found = false;
      db.eachRow(sql, [ftsQuery], (row) => {
        if (typeof row[0] === "string" && candidateIds.has(row[0])) {
          found = true;
          return false;
        }
        return undefined;
      });
      return found;
    }
    return db
      .all<{ document_id: string }>(sql, [ftsQuery])
      .some((row) => candidateIds.has(row.document_id));
  };
  return holds(PASSAGE_PHRASE_SQL) || holds(NAME_PHRASE_SQL);
}

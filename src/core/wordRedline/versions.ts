import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { HANDED_FOLDER } from "../agentFiles/handOver";
import type { Document, DocumentVersionText, EarlierWordVersion } from "../api";
import { hashBytes } from "../documents/files";
import { readWordStructure, type WordStructure } from "../documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../documents/formats/docxPackage";
import type { Database } from "../storage";
import { WORD_PACKAGES_FOLDER } from "../wordImports";

interface VersionEntry {
  contentHash: string;
  at: string;
}

export type WordRedlineVersionSource =
  | {
      kind: "package";
      contentHash: string;
      bytes: Uint8Array;
      part: string;
      structure: WordStructure;
    }
  | {
      kind: "text";
      contentHash: string;
      pages: DocumentVersionText["pages"];
    };

const SHA256_RE = /^[0-9a-f]{64}$/;

const packageFile = (dataDir: string, sha256: string): string | null =>
  SHA256_RE.test(sha256) ? join(dataDir, WORD_PACKAGES_FOLDER, `${sha256}.docx`) : null;

const handedFile = (dataDir: string, rel: string): string => join(dataDir, HANDED_FOLDER, rel);

function addEarliest(map: Map<string, string>, hash: string, at: string): void {
  const prev = map.get(hash);
  if (prev === undefined || at < prev) map.set(hash, at);
}

function resolveEarlier(
  versions: ReadonlyMap<string, string>,
  currentHash: string,
  currentReadable: boolean,
  fallbackCurrentAt: string,
): EarlierWordVersion | null {
  if (!currentReadable) return null;
  const earlier: VersionEntry[] = [];
  for (const [contentHash, at] of versions) {
    if (contentHash !== currentHash) earlier.push({ contentHash, at });
  }
  if (earlier.length === 0) return null;
  earlier.sort((a, b) => a.at.localeCompare(b.at) || a.contentHash.localeCompare(b.contentHash));
  const previous = earlier.at(-1);
  if (!previous) return null;
  return {
    contentHash: previous.contentHash,
    draftNumber: earlier.length,
    currentDraftNumber: earlier.length + 1,
    earlierAt: previous.at,
    currentAt: versions.get(currentHash) ?? fallbackCurrentAt,
  };
}

export interface DocxRowSummary {
  id: string;
  content_hash: string;
  file_status: string;
  file_mtime_ms: number | null;
  created_at: string;
}

const BULK_ALL_THRESHOLD = 500;

function readPackageSet(dataDir: string): ReadonlySet<string> | null {
  try {
    return new Set(readdirSync(join(dataDir, WORD_PACKAGES_FOLDER)));
  } catch {
    return new Set();
  }
}

/**
 * Computes `Document.earlierWordVersion` in bulk for a list of `.docx` Documents without changing
 * version retention: an earlier version is offered only when its Word package or stored text can
 * still be read.
 */
export function earlierWordVersionsOfDocuments(
  db: Database,
  dataDir: string,
  rows: readonly DocxRowSummary[],
): Map<string, EarlierWordVersion> {
  const result = new Map<string, EarlierWordVersion>();
  if (rows.length === 0) return result;
  const bulkAll = rows.length > BULK_ALL_THRESHOLD;
  const idsJson = bulkAll ? null : JSON.stringify(rows.map((row) => row.id));
  const wantedIds = bulkAll ? new Set(rows.map((row) => row.id)) : null;
  const byDoc = new Map<string, Map<string, string>>();
  const record = (docId: string, hash: string, at: string) => {
    if (wantedIds && !wantedIds.has(docId)) return;
    let map = byDoc.get(docId);
    if (!map) {
      map = new Map();
      byDoc.set(docId, map);
    }
    addEarliest(map, hash, at);
  };

  const pkgRows = bulkAll
    ? db.all<{ document_id: string; sha256: string; at: string }>(
        `SELECT document_id, sha256, MIN(created_at) AS at
         FROM word_packages
         WHERE document_id IS NOT NULL AND deleted_at IS NULL
         GROUP BY document_id, sha256`,
      )
    : db.all<{ document_id: string; sha256: string; at: string }>(
        `SELECT document_id, sha256, MIN(created_at) AS at
         FROM word_packages
         WHERE document_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
         GROUP BY document_id, sha256`,
        [idsJson],
      );
  if (pkgRows.length > 0) {
    // One directory read replaces per-row stat() calls when listing many Word Documents (#1259).
    const keptFiles = pkgRows.length > 1 ? readPackageSet(dataDir) : null;
    for (const row of pkgRows) {
      if (!SHA256_RE.test(row.sha256)) continue;
      const present = keptFiles
        ? keptFiles.has(`${row.sha256}.docx`)
        : existsSync(join(dataDir, WORD_PACKAGES_FOLDER, `${row.sha256}.docx`));
      if (present) record(row.document_id, row.sha256, row.at);
    }
  }

  const handedRows = bulkAll
    ? db.all<{ document_id: string; content_hash: string; file: string; at: string }>(
        `SELECT af.document_id, afv.content_hash, afv.file, MIN(afv.created_at) AS at
         FROM agent_files af
         JOIN agent_file_versions afv ON afv.file_id = af.id
         WHERE af.document_id IS NOT NULL AND af.deleted_at IS NULL AND afv.deleted_at IS NULL
         GROUP BY af.document_id, afv.content_hash`,
      )
    : db.all<{ document_id: string; content_hash: string; file: string; at: string }>(
        `SELECT af.document_id, afv.content_hash, afv.file, MIN(afv.created_at) AS at
         FROM agent_files af
         JOIN agent_file_versions afv ON afv.file_id = af.id
         WHERE af.document_id IN (SELECT value FROM json_each(?))
           AND af.deleted_at IS NULL AND afv.deleted_at IS NULL
         GROUP BY af.document_id, afv.content_hash`,
        [idsJson],
      );
  for (const row of handedRows) {
    if (existsSync(handedFile(dataDir, row.file))) {
      record(row.document_id, row.content_hash, row.at);
    }
  }

  const pageRows = bulkAll
    ? db.all<{ document_id: string; content_hash: string; at: string }>(
        `SELECT dp.document_id, dp.content_hash, MIN(COALESCE(dp.version_at, dp.created_at)) AS at
         FROM document_pages dp
         JOIN documents d ON d.id = dp.document_id
         WHERE d.kind = 'docx' AND d.deleted_at IS NULL AND d.processing_version != 0
           AND dp.deleted_at IS NULL AND dp.content_hash IS NOT NULL
         GROUP BY dp.document_id, dp.content_hash`,
      )
    : db.all<{ document_id: string; content_hash: string; at: string }>(
        `SELECT dp.document_id, dp.content_hash, MIN(COALESCE(dp.version_at, dp.created_at)) AS at
         FROM document_pages dp
         JOIN documents d ON d.id = dp.document_id
         WHERE dp.document_id IN (SELECT value FROM json_each(?))
           AND dp.deleted_at IS NULL AND dp.content_hash IS NOT NULL AND d.processing_version != 0
         GROUP BY dp.document_id, dp.content_hash`,
        [idsJson],
      );
  for (const row of pageRows) record(row.document_id, row.content_hash, row.at);

  for (const row of rows) {
    const versions = byDoc.get(row.id);
    if (!versions) continue;
    const currentReadable = versions.has(row.content_hash) || row.file_status === "available";
    const fallbackAt =
      row.file_mtime_ms !== null ? new Date(row.file_mtime_ms).toISOString() : row.created_at;
    const found = resolveEarlier(versions, row.content_hash, currentReadable, fallbackAt);
    if (found) result.set(row.id, found);
  }
  return result;
}

export function earlierWordVersionOf(
  db: Database,
  dataDir: string,
  row: DocxRowSummary,
): EarlierWordVersion | null {
  return earlierWordVersionsOfDocuments(db, dataDir, [row]).get(row.id) ?? null;
}

async function readPackageBytes(
  db: Database,
  dataDir: string,
  doc: Pick<Document, "id" | "contentHash" | "path" | "fileStatus">,
  contentHash: string,
): Promise<Uint8Array | null> {
  const pkgRow = db.get<{ sha256: string }>(
    `SELECT sha256 FROM word_packages
     WHERE document_id = ? AND sha256 = ? AND deleted_at IS NULL LIMIT 1`,
    [doc.id, contentHash],
  );
  if (pkgRow) {
    const file = packageFile(dataDir, pkgRow.sha256);
    if (file) {
      try {
        return await readFile(file);
      } catch {
        // Fall through to other sources.
      }
    }
  }
  const handedRow = db.get<{ file: string }>(
    `SELECT afv.file FROM agent_files af
     JOIN agent_file_versions afv ON afv.file_id = af.id
     WHERE af.document_id = ? AND afv.content_hash = ?
       AND af.deleted_at IS NULL AND afv.deleted_at IS NULL
     ORDER BY afv.number DESC LIMIT 1`,
    [doc.id, contentHash],
  );
  if (handedRow) {
    try {
      return await readFile(handedFile(dataDir, handedRow.file));
    } catch {
      // Fall through to current path / stored text.
    }
  }
  if (contentHash === doc.contentHash && doc.fileStatus === "available") {
    try {
      const bytes = await readFile(doc.path);
      if (hashBytes(bytes) === contentHash) return bytes;
    } catch {
      // Fall through to stored text.
    }
  }
  return null;
}

/**
 * Reads a version of a Word Document for redline comparison: kept `.docx` package first, then
 * stored `document_pages` text. Returns null if neither can be read.
 */
export async function readWordVersionSource(
  db: Database,
  dataDir: string,
  doc: Pick<Document, "id" | "contentHash" | "path" | "fileStatus">,
  contentHash: string,
  readVersionText: (documentId: string, hash: string) => DocumentVersionText | null,
): Promise<WordRedlineVersionSource | null> {
  const bytes = await readPackageBytes(db, dataDir, doc, contentHash);
  if (bytes) {
    try {
      const pkg = await openWordPackage(bytes);
      const review = await reviewOf(pkg);
      const structure = await readWordStructure(pkg, review);
      return { kind: "package", contentHash, bytes, part: pkg.part, structure };
    } catch {
      // Fall back to stored text when package can't be parsed.
    }
  }
  const text = readVersionText(doc.id, contentHash);
  if (!text || text.pages.length === 0) return null;
  return { kind: "text", contentHash, pages: text.pages };
}

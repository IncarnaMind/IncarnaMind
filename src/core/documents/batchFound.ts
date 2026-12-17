/**
 * Bounded-concurrency preparation and batched commit helpers for newly discovered files in
 * `library.ts` (#4407). Hashing and statting in small concurrent batches lets the caller commit
 * each batch in one SQLite transaction instead of issuing thousands of individual autocommit
 * flushes during a large Linked folder scan.
 */
import { basename, dirname, sep } from "node:path";
import type { DocumentKind } from "../api";
import type { Database } from "../storage";
import { markArrived } from "../tags/held";
import { type FileIdentity, isGone } from "./files";

export const FRESH_BATCH_SIZE = 25;
const PREPARE_CONCURRENCY = 8;

export interface PreparedFile<F> {
  file: F;
  hashed?: { contentHash: string; size: number };
  identity?: FileIdentity | null;
  error?: unknown;
}

/** The file names that more than one of these files has. */
export function repeatedNames(paths: Iterable<string>): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const path of paths) {
    const name = basename(path);
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  return repeated;
}

export const pathKey = (path: string): string => {
  let trimmed = sep === "\\" ? path.replaceAll("/", sep) : path;
  while (trimmed.length > 1 && trimmed.endsWith(sep) && dirname(trimmed) !== trimmed) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed;
};

/** The paths not inside another of them. */
export function topmost(paths: string[]): string[] {
  const sorted = [...new Set(paths)].sort((a, b) => pathKey(a).length - pathKey(b).length);
  const keptKeys = new Set<string>();
  const kept: string[] = [];
  for (const path of sorted) {
    const key = pathKey(path);
    if (keptKeys.has(key)) continue;
    let covered = false;
    let cur = key;
    for (;;) {
      const parent = dirname(cur);
      if (parent === cur) break;
      if (keptKeys.has(parent)) {
        covered = true;
        break;
      }
      cur = parent;
    }
    if (!covered) {
      keptKeys.add(key);
      kept.push(path);
    }
  }
  return kept;
}

/** Runs `work` across `items` with at most `limit` in flight, preserving input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) break;
      results[index] = await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Hashes and stats a batch of candidate files concurrently, preserving their order. */
export function prepareFreshBatch<F extends { path: string }>(
  batch: readonly F[],
  {
    shouldSkip,
    isClosed,
    hashFile,
    identify,
  }: {
    shouldSkip: (file: F) => boolean;
    isClosed: () => boolean;
    hashFile: (path: string) => Promise<{ contentHash: string; size: number }>;
    identify: (path: string) => Promise<FileIdentity | null>;
  },
): Promise<(PreparedFile<F> | null)[]> {
  return mapWithConcurrency(batch, PREPARE_CONCURRENCY, async (file) => {
    if (isClosed() || shouldSkip(file)) return null;
    try {
      const [hashed, identity] = await Promise.all([hashFile(file.path), identify(file.path)]);
      return { file, hashed, identity };
    } catch (error) {
      return { file, error };
    }
  });
}

export interface FreshDocumentRow {
  id: string;
  contentHash: string;
  name: string;
  kind: DocumentKind;
  size: number;
  path: string;
  place: readonly [string | null, string | null, string, string | null];
  mtimeMs: number;
  identity: readonly [string | null, string | null, string | null];
  at: string;
  arrival: { at: string; seq: number } | null;
}

/** Inserts one newly discovered Document row and its arrival marker (caller holds the transaction). */
export function insertDocumentRow(db: Database, row: FreshDocumentRow): void {
  db.run(
    `INSERT INTO documents (id, content_hash, name, kind, size, status, path, linked_folder_id,
       folder_id, source_kind, relative_path, file_status, file_mtime_ms, file_device,
       file_number, file_created_ns, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, 'available', ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.contentHash,
      row.name,
      row.kind,
      row.size,
      row.path,
      ...row.place,
      row.mtimeMs,
      ...row.identity,
      row.at,
      row.at,
    ],
  );
  if (row.arrival !== null) markArrived(db, row.id, row.arrival.at, row.arrival.seq);
}

/**
 * Processes `fresh` in batches of `FRESH_BATCH_SIZE`: concurrent hashing/statting, sequential
 * move/rename matching, then one SQLite transaction per batch for new Document inserts.
 */
export async function processFreshInBatches<F extends { path: string }>(
  fresh: readonly F[],
  ops: {
    db: Database;
    isClosed: () => boolean;
    shouldSkip: (file: F) => boolean;
    hashFile: (path: string) => Promise<{ contentHash: string; size: number }>;
    identify: (path: string) => Promise<FileIdentity | null>;
    markUnreadable: (path: string) => void;
    clearUnreadable: (path: string) => void;
    tryRelocate: (
      file: F,
      hashed: { contentHash: string; size: number },
      identity: FileIdentity | null,
    ) => Promise<"relocated" | "skip" | "insert">;
    insertInTransaction: (
      file: F,
      hashed: { contentHash: string; size: number },
      identity: FileIdentity | null,
    ) => { id: string; linkedFolderId: string | null } | null;
    onCommitted: (entry: { id: string; linkedFolderId: string | null }) => void;
    onBatchDone: (batch: readonly F[]) => void;
  },
): Promise<void> {
  for (let offset = 0; offset < fresh.length; offset += FRESH_BATCH_SIZE) {
    if (ops.isClosed()) return;
    const batch = fresh.slice(offset, offset + FRESH_BATCH_SIZE);
    const prepared = await prepareFreshBatch(batch, {
      shouldSkip: ops.shouldSkip,
      isClosed: ops.isClosed,
      hashFile: ops.hashFile,
      identify: ops.identify,
    });
    if (ops.isClosed()) return;
    const toInsert: {
      file: F;
      hashed: { contentHash: string; size: number };
      identity: FileIdentity | null;
    }[] = [];
    for (const item of prepared) {
      if (ops.isClosed()) return;
      if (!item) continue;
      if (item.error !== undefined) {
        if (!isGone(item.error)) ops.markUnreadable(item.file.path);
        continue;
      }
      if (!item.hashed) continue;
      ops.clearUnreadable(item.file.path);
      const action = await ops.tryRelocate(item.file, item.hashed, item.identity ?? null);
      if (action === "insert") {
        toInsert.push({ file: item.file, hashed: item.hashed, identity: item.identity ?? null });
      }
    }
    if (ops.isClosed()) return;
    const committed: { id: string; linkedFolderId: string | null }[] = [];
    if (toInsert.length > 0) {
      ops.db.transaction(() => {
        for (const item of toInsert) {
          if (ops.isClosed()) return;
          const made = ops.insertInTransaction(item.file, item.hashed, item.identity);
          if (made) committed.push(made);
        }
      });
    }
    ops.onBatchDone(batch);
    for (const each of committed) ops.onCommitted(each);
  }
}

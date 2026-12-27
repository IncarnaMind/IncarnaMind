/**
 * Shared append-and-fold storage for Yjs documents (`mind_updates`, `file_check_updates`):
 * each change appends one update row instead of rewriting the whole document, and rows fold
 * into one state row once enough have piled up (#4392).
 */
import * as Y from "yjs";
import type { Database } from "./database";

/**
 * Once a document has this many stored updates, they are merged into one. The same default as
 * y-leveldb's: compaction rewrites the whole document, so it shouldn't run every few edits.
 */
export const COMPACT_AFTER_UPDATES = 500;

export type YjsUpdateTable =
  | { readonly table: "mind_updates"; readonly ownerColumn: "mind_id" }
  | { readonly table: "file_check_updates"; readonly ownerColumn: "check_id" };

export interface YjsUpdateStoreOptions {
  db: Database;
  table: YjsUpdateTable;
  newId(): string;
}

export type YjsUpdateStore = ReturnType<typeof createYjsUpdateStore>;

/** Distinct Mind ids whose live stored updates contain `text`'s UTF-8 bytes (single SQL scan). */
export function mindUpdatesHolding(db: Database, text: string): Set<string> {
  const needle = new TextEncoder().encode(text);
  return new Set(
    db
      .all<{ owner_id: string }>(
        "SELECT DISTINCT mind_id AS owner_id FROM mind_updates WHERE deleted_at IS NULL AND instr(data, ?) > 0",
        [needle],
      )
      .map((row) => row.owner_id),
  );
}

/** Builds a `Y.Doc` from an optional baseline update followed by ordered stored update rows. */
export function docFromUpdates(
  rows: readonly { data: Uint8Array }[],
  baseline?: Uint8Array | null,
): Y.Doc {
  const doc = new Y.Doc();
  try {
    doc.transact(() => {
      if (baseline && baseline.byteLength > 0) Y.applyUpdate(doc, baseline);
      for (const row of rows) Y.applyUpdate(doc, row.data);
    });
  } catch (error) {
    doc.destroy();
    throw error;
  }
  return doc;
}

/** Builds a `Y.Doc` from ordered stored update rows, yielding between 15 ms slices. */
export async function docFromUpdatesAsync(
  rows: readonly { data: Uint8Array }[],
  yieldTurn: () => Promise<void>,
): Promise<Y.Doc> {
  const doc = new Y.Doc();
  let sliceStart = performance.now();
  try {
    for (const row of rows) {
      Y.applyUpdate(doc, row.data);
      if (performance.now() - sliceStart >= 15) {
        await yieldTurn();
        sliceStart = performance.now();
      }
    }
  } catch (error) {
    doc.destroy();
    throw error;
  }
  return doc;
}

/** Reads, appends, folds and soft-deletes rows of one Yjs update table. */
export function createYjsUpdateStore(options: YjsUpdateStoreOptions) {
  const { db, newId } = options;
  const { table, ownerColumn } = options.table;

  const insertSql = `INSERT INTO ${table} (id, ${ownerColumn}, data, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)`;
  const liveIdsSql = `SELECT id FROM ${table} WHERE ${ownerColumn} = ? AND deleted_at IS NULL ORDER BY rowid`;
  const liveRowsSql = `SELECT data FROM ${table} WHERE ${ownerColumn} = ? AND deleted_at IS NULL ORDER BY rowid`;
  const deletedRowsSql = `SELECT data FROM ${table} WHERE ${ownerColumn} = ? AND deleted_at IS NOT NULL ORDER BY rowid`;
  const deleteLiveSql = `DELETE FROM ${table} WHERE ${ownerColumn} = ? AND deleted_at IS NULL`;
  const softDeleteSql = `UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE ${ownerColumn} = ? AND deleted_at IS NULL`;
  const restoreSql = `UPDATE ${table} SET deleted_at = NULL, updated_at = ? WHERE ${ownerColumn} = ? AND deleted_at = ?`;

  const append = (
    ownerId: string,
    data: Uint8Array,
    at: string,
    deletedAt: string | null = null,
  ): string => {
    const id = newId();
    db.run(insertSql, [id, ownerId, data, at, at, deletedAt]);
    return id;
  };

  const replaceLive = (ownerId: string, state: Uint8Array, at: string): string => {
    db.run(deleteLiveSql, [ownerId]);
    return append(ownerId, state, at, null);
  };

  const readRows = (ownerId: string, deleted = false): { data: Uint8Array }[] =>
    db.all<{ data: Uint8Array }>(deleted ? deletedRowsSql : liveRowsSql, [ownerId]);

  return {
    append,
    readRows,
    replaceLive,

    liveIds(ownerId: string): string[] {
      return db.all<{ id: string }>(liveIdsSql, [ownerId]).map((row) => row.id);
    },

    /** Decodes an owner's stored rows (after an optional legacy baseline) into a fresh `Y.Doc`. */
    load(
      ownerId: string,
      opts: { deleted?: boolean; baseline?: Uint8Array | null } = {},
    ): { doc: Y.Doc; rows: number; singleRow: Uint8Array | null } {
      const rows = readRows(ownerId, opts.deleted ?? false);
      const hasBaseline = Boolean(opts.baseline && opts.baseline.byteLength > 0);
      return {
        doc: docFromUpdates(rows, opts.baseline),
        rows: rows.length,
        singleRow:
          !hasBaseline && rows.length === 1 && rows[0] ? Uint8Array.from(rows[0].data) : null,
      };
    },

    /** Replaces the owner's live rows with one row holding `doc`'s whole state in a transaction. */
    fold(
      ownerId: string,
      doc: Y.Doc,
      at: string,
      inTransaction?: (replace: () => string) => void,
    ): Uint8Array {
      const state = Y.encodeStateAsUpdate(doc);
      db.transaction(() => {
        const replace = () => replaceLive(ownerId, state, at);
        if (inTransaction) inTransaction(replace);
        else replace();
      });
      return state;
    },

    softDelete(ownerId: string, at: string): void {
      db.run(softDeleteSql, [at, at, ownerId]);
    },

    /** Drops the owner's live rows for good, as folding does, where nothing is left to restore. */
    dropLive(ownerId: string): void {
      db.run(deleteLiveSql, [ownerId]);
    },

    restore(ownerId: string, at: string, deletedAt: string): void {
      db.run(restoreSql, [at, ownerId, deletedAt]);
    },
  };
}

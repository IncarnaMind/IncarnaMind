/**
 * Cached Yjs documents and batched incremental persistence for `file_checks` (#4392):
 * each save appends one delta row to `file_check_updates` and folds rows once `COMPACT_AFTER_UPDATES`
 * accumulate, while pre-0198 whole-document `file_checks.doc` rows load as their initial baseline.
 */
import * as Y from "yjs";
import type { Database } from "../../storage/database";
import { COMPACT_AFTER_UPDATES, type YjsUpdateStore } from "../../storage/yjsUpdates";

export const EMPTY_CHECK_DOC = new Uint8Array(0);

/** How many check documents stay decoded in memory between reads. */
export const KEPT_CHECK_DOCS = 16;

interface LoadedCheck {
  doc: Y.Doc;
  storedRows: number;
  hasLegacyDoc: boolean;
  pending: Uint8Array[];
}

export interface FileCheckDocStoreOptions<Check extends { id: string }> {
  db: Database;
  updateStore: YjsUpdateStore;
  now(): string;
  required(targetId: string): Check;
  idOf(targetId: string): string | null;
  onSaved(check: Check, at: string): void;
  onGone(checkId: string): void;
}

export function createFileCheckDocs<Check extends { id: string }>(
  options: FileCheckDocStoreOptions<Check>,
) {
  const { db, updateStore } = options;
  const docs = new Map<string, LoadedCheck>();
  const batches = new Map<
    string,
    { depth: number; dirty: { check: Check; entry: LoadedCheck } | null }
  >();

  const drop = (id: string) => {
    const open = batches.get(id);
    if (open) open.dirty = null;
    docs.get(id)?.doc.destroy();
    docs.delete(id);
  };

  const evict = () => {
    for (const [id, old] of docs) {
      if (docs.size <= KEPT_CHECK_DOCS) break;
      if (batches.has(id)) continue;
      old.doc.destroy();
      docs.delete(id);
    }
  };

  const load = (check: Check): LoadedCheck => {
    const kept = docs.get(check.id);
    if (kept) {
      docs.delete(check.id);
      docs.set(check.id, kept);
      return kept;
    }
    const row = db.get<{ doc: Uint8Array }>("SELECT doc FROM file_checks WHERE id = ?", [check.id]);
    const legacy = row && row.doc.byteLength > 0 ? row.doc : null;
    const { doc, rows } = updateStore.load(check.id, { baseline: legacy });
    const entry: LoadedCheck = {
      doc,
      storedRows: rows,
      hasLegacyDoc: legacy !== null,
      pending: [],
    };
    doc.on("update", (update: Uint8Array) => {
      entry.pending.push(update);
    });
    docs.set(check.id, entry);
    evict();
    return entry;
  };

  const save = (check: Check, entry: LoadedCheck) => {
    if (entry.pending.length === 0) return;
    const pending = entry.pending.splice(0);
    const at = options.now();
    const willCompact =
      entry.storedRows + 1 + (entry.hasLegacyDoc ? 1 : 0) >= COMPACT_AFTER_UPDATES;
    let alive = false;
    const write = (persist: () => void) => {
      const row = db.get<{ id: string }>(
        "SELECT id FROM file_checks WHERE id = ? AND deleted_at IS NULL",
        [check.id],
      );
      if (!row) return;
      alive = true;
      persist();
      if (willCompact && entry.hasLegacyDoc) {
        db.run(
          "UPDATE file_checks SET doc = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
          [EMPTY_CHECK_DOC, at, check.id],
        );
      } else {
        db.run("UPDATE file_checks SET updated_at = ? WHERE id = ? AND deleted_at IS NULL", [
          at,
          check.id,
        ]);
      }
    };
    try {
      if (willCompact) {
        updateStore.fold(check.id, entry.doc, at, (replace) => write(replace));
      } else {
        const delta = pending.length === 1 && pending[0] ? pending[0] : Y.mergeUpdates(pending);
        db.transaction(() => write(() => updateStore.append(check.id, delta, at)));
      }
    } catch (error) {
      drop(check.id);
      throw error;
    }
    if (!alive) {
      options.onGone(check.id);
      drop(check.id);
      return;
    }
    if (willCompact) {
      entry.storedRows = 1;
      entry.hasLegacyDoc = false;
    } else {
      entry.storedRows += 1;
    }
    options.onSaved(check, at);
  };

  return {
    docOf: (targetId: string): Y.Doc => load(options.required(targetId)).doc,

    edit<T>(targetId: string, change: (doc: Y.Doc) => T): T {
      const check = options.required(targetId);
      const entry = load(check);
      const before = entry.pending.length;
      let result: T;
      try {
        result = entry.doc.transact(() => change(entry.doc));
      } catch (error) {
        if (entry.pending.length > before && !batches.has(check.id)) drop(check.id);
        throw error;
      }
      if (entry.pending.length > before) {
        const open = batches.get(check.id);
        if (open) open.dirty = { check, entry };
        else save(check, entry);
      }
      return result;
    },

    batch<T>(targetId: string, run: () => T): T {
      const id = options.idOf(targetId);
      if (id === null) return run();
      const existing = batches.get(id);
      const entry = existing ?? { depth: 0, dirty: null };
      entry.depth += 1;
      if (!existing) batches.set(id, entry);
      let out: { value: T } | undefined;
      let bodyError: unknown;
      try {
        out = { value: run() };
      } catch (error) {
        bodyError = error;
      }
      entry.depth -= 1;
      let saveError: unknown;
      let saveFailed = false;
      if (entry.depth === 0) {
        batches.delete(id);
        try {
          if (entry.dirty) save(entry.dirty.check, entry.dirty.entry);
        } catch (error) {
          saveFailed = true;
          saveError = error;
        } finally {
          evict();
        }
      }
      if (!out) throw bodyError;
      if (saveFailed) throw saveError;
      return out.value;
    },

    drop,

    close() {
      for (const entry of docs.values()) entry.doc.destroy();
      docs.clear();
      batches.clear();
    },
  };
}

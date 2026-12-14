/**
 * Where a file's or a Canvas's check is kept (#4170): with its Document or Canvas and the version
 * it read, as a Yjs document holding its lines with their check marks and the check's settings, as a Note's
 * document holds them, so the one check engine reads and writes it as it does a Note's. No Note is
 * made. A check is reached by its target id, `file:<id>`, which never collides with a Note's id.
 */
import * as Y from "yjs";
import { type CheckedItemVersion, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../api";
import { NotFoundError } from "../../errors";
import type { MindContent } from "../../mindContent";
import type { Database } from "../../storage/database";

export const FILE_CHECK_PREFIX = "file:";

export const fileTargetId = (checkId: string): string => `${FILE_CHECK_PREFIX}${checkId}`;

export const fileCheckIdOf = (targetId: string): string | null =>
  targetId.startsWith(FILE_CHECK_PREFIX) ? targetId.slice(FILE_CHECK_PREFIX.length) : null;

/** What a check is of: a Document's version, by its content hash, or a Canvas's version. */
export type CheckedItem = "document" | "canvas";

export interface FileCheck {
  id: string;
  targetId: string;
  kind: CheckedItem;
  /** The Document's or the Canvas's id. */
  itemId: string;
  /** A Document's content hash; a Canvas's version number, as text. */
  version: string;
  createdAt: string;
  updatedAt: string;
}

interface Row {
  id: string;
  item_kind: CheckedItem;
  item_id: string;
  version: string;
  created_at: string;
  updated_at: string;
}

const COLUMNS = "id, item_kind, item_id, version, created_at, updated_at";

const fileCheckOf = (row: Row): FileCheck => ({
  id: row.id,
  targetId: fileTargetId(row.id),
  kind: row.item_kind,
  itemId: row.item_id,
  version: row.version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** A check's version as the core's interface names it. */
export const checkedVersionOf = (check: FileCheck): CheckedItemVersion =>
  check.kind === "canvas"
    ? { kind: "canvas", canvasId: check.itemId, version: Number(check.version) }
    : { kind: "file", documentId: check.itemId, contentHash: check.version };

/** How many check documents stay decoded in memory between reads. */
const KEPT_DOCS = 16;

export interface FileChecksOptions {
  db: Database;
  now(): string;
  newId(): string;
  /** A check's document changed: its results, or the lines it holds. */
  changed?(check: FileCheck): void;
}

export type FileChecks = ReturnType<typeof createFileChecks>;

export function createFileChecks(options: FileChecksOptions) {
  const { db } = options;
  const docs = new Map<string, Y.Doc>();
  const meta = new Map<string, FileCheck>();

  const keepMeta = (check: FileCheck): FileCheck => {
    meta.delete(check.id);
    meta.set(check.id, check);
    while (meta.size > KEPT_DOCS * 4) {
      const oldest = meta.keys().next().value;
      if (oldest === undefined) break;
      meta.delete(oldest);
    }
    return check;
  };

  const byId = (id: string): FileCheck | null => {
    const kept = meta.get(id);
    if (kept) return kept;
    const row = db.get<Row>(
      `SELECT ${COLUMNS} FROM file_checks WHERE id = ? AND deleted_at IS NULL`,
      [id],
    );
    return row ? keepMeta(fileCheckOf(row)) : null;
  };

  const required = (targetId: string): FileCheck => {
    const id = fileCheckIdOf(targetId);
    const found = id === null ? null : byId(id);
    if (!found) throw new NotFoundError({ key: "error.check.notFound" });
    return found;
  };

  const batches = new Map<
    string,
    { depth: number; dirty: { check: FileCheck; doc: Y.Doc } | null }
  >();

  const evictDocs = () => {
    for (const [id, old] of docs) {
      if (docs.size <= KEPT_DOCS) break;
      if (batches.has(id)) continue;
      old.destroy();
      docs.delete(id);
    }
  };

  const loaded = (check: FileCheck): Y.Doc => {
    const kept = docs.get(check.id);
    if (kept) {
      docs.delete(check.id);
      docs.set(check.id, kept);
      return kept;
    }
    const row = db.get<{ doc: Uint8Array }>("SELECT doc FROM file_checks WHERE id = ?", [check.id]);
    const doc = new Y.Doc();
    if (row && row.doc.byteLength > 0) Y.applyUpdate(doc, row.doc);
    docs.set(check.id, doc);
    evictDocs();
    return doc;
  };

  const save = (check: FileCheck, doc: Y.Doc) => {
    const alive = db.get<{ id: string }>(
      "SELECT id FROM file_checks WHERE id = ? AND deleted_at IS NULL",
      [check.id],
    );
    if (!alive) {
      meta.delete(check.id);
      return;
    }
    const at = options.now();
    db.run("UPDATE file_checks SET doc = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL", [
      Y.encodeStateAsUpdate(doc),
      at,
      check.id,
    ]);
    const updated = keepMeta({ ...check, updatedAt: at });
    options.changed?.(updated);
  };

  /** Runs `change` on the check's document and keeps what it changed. */
  const edit = <T>(targetId: string, change: (doc: Y.Doc) => T): T => {
    const check = required(targetId);
    const doc = loaded(check);
    let changed = false;
    const mark = () => {
      changed = true;
    };
    doc.on("update", mark);
    try {
      const result = doc.transact(() => change(doc));
      if (changed) {
        const open = batches.get(check.id);
        if (open) open.dirty = { check, doc };
        else save(check, doc);
      }
      return result;
    } finally {
      doc.off("update", mark);
    }
  };

  /** Runs `run` and writes the check's document once at the end when any edit changed it (#4232). */
  const batch = <T>(targetId: string, run: () => T): T => {
    const id = fileCheckIdOf(targetId);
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
        if (entry.dirty) save(entry.dirty.check, entry.dirty.doc);
      } catch (error) {
        saveFailed = true;
        saveError = error;
      } finally {
        evictDocs();
      }
    }
    if (!out) throw bodyError;
    if (saveFailed) throw saveError;
    return out.value;
  };

  const content: CheckContent = {
    read: (targetId, look) => look(loaded(required(targetId)).getXmlFragment(MIND_CONTENT_FIELD)),
    edit: (targetId, change) =>
      edit(targetId, (doc) => change(doc.getXmlFragment(MIND_CONTENT_FIELD))),
    readSettings: (targetId, look) => look(loaded(required(targetId)).getMap(MIND_SETTINGS_FIELD)),
    editSettings: (targetId, change) =>
      edit(targetId, (doc) => change(doc.getMap(MIND_SETTINGS_FIELD))),
    batch,
  };

  return {
    content,

    /** The check of this version of the Document or Canvas; null when it has none. */
    find(itemId: string, version: string, kind: CheckedItem = "document"): FileCheck | null {
      const row = db.get<Row>(
        `SELECT ${COLUMNS} FROM file_checks
         WHERE item_kind = ? AND item_id = ? AND version = ? AND deleted_at IS NULL`,
        [kind, itemId, version],
      );
      return row ? fileCheckOf(row) : null;
    },

    /** Each Document's checks, newest version first. */
    ofDocuments(documentIds: readonly string[]): FileCheck[] {
      if (documentIds.length === 0) return [];
      const marks = documentIds.map(() => "?").join(", ");
      return db
        .all<Row>(
          `SELECT ${COLUMNS} FROM file_checks
           WHERE item_kind = 'document' AND item_id IN (${marks}) AND deleted_at IS NULL
           ORDER BY created_at DESC, rowid DESC`,
          [...documentIds],
        )
        .map(fileCheckOf);
    },

    ofTarget(targetId: string): FileCheck | null {
      const id = fileCheckIdOf(targetId);
      return id === null ? null : byId(id);
    },

    /** A new, empty check of this version, in place of one it had. */
    create(itemId: string, version: string, kind: CheckedItem = "document"): FileCheck {
      const at = options.now();
      const id = options.newId();
      db.transaction(() => {
        db.run(
          `UPDATE file_checks SET deleted_at = ?, updated_at = ?
           WHERE item_kind = ? AND item_id = ? AND version = ? AND deleted_at IS NULL`,
          [at, at, kind, itemId, version],
        );
        db.run(
          `INSERT INTO file_checks (id, item_kind, item_id, version, doc, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [id, kind, itemId, version, Y.encodeStateAsUpdate(new Y.Doc()), at, at],
        );
      });
      for (const [keptId, kept] of meta) {
        if (kept.kind === kind && kept.itemId === itemId && kept.version === version) {
          const open = batches.get(keptId);
          if (open) open.dirty = null;
          meta.delete(keptId);
          docs.get(keptId)?.destroy();
          docs.delete(keptId);
        }
      }
      return keepMeta(
        fileCheckOf({
          id,
          item_kind: kind,
          item_id: itemId,
          version,
          created_at: at,
          updated_at: at,
        }),
      );
    },

    /** The whole document of a check, encoded as one update. */
    state(targetId: string): Uint8Array {
      return Y.encodeStateAsUpdate(loaded(required(targetId)));
    },

    /** Takes back a check that never got its lines, so none stays half made. */
    discard(targetId: string): void {
      const check = this.ofTarget(targetId);
      if (!check) return;
      const at = options.now();
      db.run("UPDATE file_checks SET deleted_at = ?, updated_at = ? WHERE id = ?", [
        at,
        at,
        check.id,
      ]);
      const open = batches.get(check.id);
      if (open) open.dirty = null;
      meta.delete(check.id);
      docs.get(check.id)?.destroy();
      docs.delete(check.id);
    },

    close(): void {
      meta.clear();
      for (const doc of docs.values()) doc.destroy();
      docs.clear();
    },
  };
}

export type CheckContent = Pick<MindContent, "read" | "edit" | "readSettings" | "editSettings"> & {
  batch?: <T>(targetId: string, run: () => T) => T;
};

/** Routes check-content calls across targets (`reply:`, `file:`, or Note) while keeping `batch`. */
export function routeCheckContent(targetOf: (targetId: string) => CheckContent): CheckContent {
  return {
    read: (targetId, look) => targetOf(targetId).read(targetId, look),
    edit: (targetId, change) => targetOf(targetId).edit(targetId, change),
    readSettings: (targetId, look) => targetOf(targetId).readSettings(targetId, look),
    editSettings: (targetId, change) => targetOf(targetId).editSettings(targetId, change),
    batch: (targetId, run) => {
      const target = targetOf(targetId);
      return target.batch ? target.batch(targetId, run) : run();
    },
  };
}

/** The Notes' content with files' checks (`file:<id>`) read and written where they are kept. */
export function withFileChecks(
  notes: CheckContent & Partial<Pick<MindContent, "cachedStateHolds">>,
  files: CheckContent,
): CheckContent & Partial<Pick<MindContent, "cachedStateHolds">> {
  return {
    ...routeCheckContent((targetId) => (fileCheckIdOf(targetId) !== null ? files : notes)),
    ...(notes.cachedStateHolds && {
      cachedStateHolds: (targetId, state) =>
        fileCheckIdOf(targetId) !== null
          ? null
          : (notes.cachedStateHolds?.(targetId, state) ?? null),
    }),
  };
}

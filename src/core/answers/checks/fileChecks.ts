/**
 * Where a file's or a Canvas's check is kept (#4170): with its Document or Canvas and the version
 * it read, as a Yjs document holding its lines with their check marks and the check's settings, as a Note's
 * document holds them, so the one check engine reads and writes it as it does a Note's. No Note is
 * made. A check is reached by its target id, `file:<id>`, which never collides with a Note's id.
 */
import * as Y from "yjs";
import { FILE_CHECK_PREFIX, isFileCheckTarget } from "../../../shared/fileCheckTarget";
import { type CheckedItemVersion, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../api";
import { NotFoundError } from "../../errors";
import type { MindContent } from "../../mindContent";
import type { Database } from "../../storage/database";
import { createYjsUpdateStore } from "../../storage/yjsUpdates";
import { createFileCheckDocs, EMPTY_CHECK_DOC, KEPT_CHECK_DOCS } from "./fileCheckDocs";
import { dropCutOffReadings } from "./purgedChecks";
import { changing, isUntouched, setUntouched } from "./untouchedCheck";

export const fileTargetId = (checkId: string): string => `${FILE_CHECK_PREFIX}${checkId}`;

export const fileCheckIdOf = (targetId: string): string | null =>
  isFileCheckTarget(targetId) ? targetId.slice(FILE_CHECK_PREFIX.length) : null;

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

/**
 * What stands between a version and when an earlier reading of it was made: a file read again
 * better keeps the check of what it read as before beside the one shown (#5047).
 */
const READING = "@";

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
  const updateStore = createYjsUpdateStore({
    db,
    table: { table: "file_check_updates", ownerColumn: "check_id" },
    newId: options.newId,
  });
  dropCutOffReadings(db, READING, options.now());
  const meta = new Map<string, FileCheck>();
  /** The checks used since the app started, one of them perhaps before its results were kept. */
  const inUse = new Set<string>();

  const keepMeta = (check: FileCheck): FileCheck => {
    meta.delete(check.id);
    meta.set(check.id, check);
    while (meta.size > KEPT_CHECK_DOCS * 4) {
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

  const docs = createFileCheckDocs<FileCheck>({
    db,
    updateStore,
    now: options.now,
    required,
    idOf: fileCheckIdOf,
    itemOf: (check) => `${check.kind}:${check.itemId}`,
    onSaved(check, at) {
      const updated = keepMeta({ ...check, updatedAt: at });
      if (!check.version.includes(READING)) options.changed?.(updated);
    },
    onGone(checkId) {
      meta.delete(checkId);
    },
  });

  const content: CheckContent = {
    read: (targetId, look) => look(docs.docOf(targetId).getXmlFragment(MIND_CONTENT_FIELD)),
    edit: (targetId, change) =>
      docs.edit(
        targetId,
        changing((doc) => change(doc.getXmlFragment(MIND_CONTENT_FIELD))),
      ),
    readSettings: (targetId, look) => look(docs.docOf(targetId).getMap(MIND_SETTINGS_FIELD)),
    editSettings: (targetId, change) =>
      docs.edit(
        targetId,
        changing((doc) => change(doc.getMap(MIND_SETTINGS_FIELD))),
      ),
    batch: docs.batch,
  };

  const takeAway = (targetId: string, rowsOf: (checkId: string, at: string) => void): void => {
    const id = fileCheckIdOf(targetId);
    const check = id === null ? null : byId(id);
    if (!check) return;
    const at = options.now();
    db.transaction(() => {
      rowsOf(check.id, at);
      db.run("UPDATE file_checks SET deleted_at = ?, updated_at = ? WHERE id = ?", [
        at,
        at,
        check.id,
      ]);
    });
    meta.delete(check.id);
    docs.drop(check.id);
  };

  const create = (itemId: string, version: string, kind: CheckedItem): FileCheck => {
    const at = options.now();
    const id = options.newId();
    db.transaction(() => {
      const replaced = db.all<{ id: string }>(
        `SELECT id FROM file_checks
         WHERE item_kind = ? AND item_id = ? AND version = ? AND deleted_at IS NULL`,
        [kind, itemId, version],
      );
      for (const old of replaced) updateStore.softDelete(old.id, at);
      db.run(
        `UPDATE file_checks SET deleted_at = ?, updated_at = ?
         WHERE item_kind = ? AND item_id = ? AND version = ? AND deleted_at IS NULL`,
        [at, at, kind, itemId, version],
      );
      db.run(
        `INSERT INTO file_checks (id, item_kind, item_id, version, doc, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, kind, itemId, version, EMPTY_CHECK_DOC, at, at],
      );
    });
    for (const [keptId, kept] of meta) {
      if (kept.kind === kind && kept.itemId === itemId && kept.version === version) {
        meta.delete(keptId);
        docs.drop(keptId);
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

    /** Each Document's checks, newest version first, an earlier reading of a version left out. */
    ofDocuments(documentIds: readonly string[]): FileCheck[] {
      if (documentIds.length === 0) return [];
      return db
        .all<Row>(
          `SELECT ${COLUMNS} FROM file_checks
           WHERE item_kind = 'document' AND item_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
             AND instr(version, '${READING}') = 0
           ORDER BY created_at DESC, rowid DESC`,
          [JSON.stringify(documentIds)],
        )
        .map(fileCheckOf);
    },

    ofTarget(targetId: string): FileCheck | null {
      const id = fileCheckIdOf(targetId);
      return id === null ? null : byId(id);
    },

    /** A new, empty check of this version, in place of one it had. */
    create: (itemId: string, version: string, kind: CheckedItem = "document"): FileCheck =>
      create(itemId, version, kind),

    /** An empty check for a version read again, to be put in the place of the one it has. */
    createReading: (itemId: string, version: string): FileCheck =>
      create(itemId, `${version}${READING}`, "document"),

    /**
     * Puts what `readingId` holds in `targetId`'s place, whose id stays, at once or not at all.
     * What it held is kept as an earlier reading, or dropped where nothing of it is left out.
     */
    putReading(targetId: string, readingId: string, keepEarlier: boolean): void {
      const shown = required(targetId);
      const reading = required(readingId);
      const at = options.now();
      db.transaction(() => {
        db.run(
          `UPDATE file_check_updates SET check_id = CASE check_id WHEN ? THEN ? ELSE ? END
           WHERE check_id IN (?, ?) AND deleted_at IS NULL`,
          [shown.id, reading.id, shown.id, shown.id, reading.id],
        );
        const held = db.get<{ doc: Uint8Array }>("SELECT doc FROM file_checks WHERE id = ?", [
          shown.id,
        ]);
        db.run(
          `UPDATE file_checks SET doc = (SELECT doc FROM file_checks WHERE id = ?),
             created_at = ?, updated_at = ? WHERE id = ?`,
          [reading.id, at, at, shown.id],
        );
        db.run(
          `UPDATE file_checks SET doc = ?, version = ?, created_at = ?, updated_at = ?,
             deleted_at = ? WHERE id = ?`,
          [
            held?.doc ?? EMPTY_CHECK_DOC,
            `${shown.version}${READING}${shown.createdAt}`,
            shown.createdAt,
            shown.updatedAt,
            keepEarlier ? null : at,
            reading.id,
          ],
        );
        if (!keepEarlier) updateStore.dropLive(reading.id);
      });
      for (const { id } of [shown, reading]) {
        meta.delete(id);
        docs.drop(id);
      }
      options.changed?.(required(targetId));
    },

    /** The whole document of a check, encoded as one update. */
    state(targetId: string): Uint8Array {
      return Y.encodeStateAsUpdate(docs.docOf(targetId));
    },

    /** Takes back a check that never got its lines, so none stays half made. */
    discard(targetId: string): void {
      takeAway(targetId, (id, at) => updateStore.softDelete(id, at));
    },

    /** Whether nothing was done with this check since its results were kept from another (#4972). */
    isUntouched: (targetId: string): boolean => isUntouched(docs.docOf(targetId)),
    /** Marks a check as made only by keeping results, until its next change or `used`. */
    setUntouched(targetId: string): void {
      if (!inUse.has(targetId)) docs.edit(targetId, (doc) => setUntouched(doc));
    },
    /** Someone uses this check: it stays, as one the User ran does. */
    used(targetId: string): void {
      if (fileCheckIdOf(targetId) === null) return;
      inUse.add(targetId);
      if (!isUntouched(docs.docOf(targetId))) return;
      docs.edit(targetId, (doc) => setUntouched(doc, false));
    },
    /** Removes an untouched check, its stored results too: each is a copy of one that stays. */
    removeUntouched(targetId: string): void {
      takeAway(targetId, (id) => updateStore.dropLive(id));
    },
    hold: docs.hold,

    close(): void {
      meta.clear();
      docs.close();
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

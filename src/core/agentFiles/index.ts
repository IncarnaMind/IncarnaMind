/**
 * Files an outside agent hands over (#3412): a deck, workbook, Word file or PDF it made, named by
 * its path on this computer and read there alone, as a Canvas's files are (../canvases). Each
 * hand-over whose bytes differ is a version: its copy is kept in the data folder, the Library's one
 * Document for the item takes it as its new version, and the check makes a Note of it, as "Check
 * someone else's file" does. The same path handed over again by the same agent is the same item.
 */
import type { HandedFile, HandedFileVersion } from "../api";
import { NotFoundError } from "../errors";
import type { Database } from "../storage";

/** A handed-over file with the pairing that handed it, by which one in no Folder is reached. */
export interface StoredHandedFile extends HandedFile {
  pairingId: string;
  /**
   * The path it was handed over from: where the file is, links in its folders followed (#3499); an
   * item handed over before then keeps the path the agent named. It hands the same file over again
   * by it, and a Linked folder's scan knows the file by it.
   */
  path: string;
}

/** A version as kept: its copy in the data folder, relative to it, and how far it got. */
export interface StoredHandedVersion extends HandedFileVersion {
  id: string;
  file: string;
  /** Why no Note could be made of it; null while it is made, or once it is. */
  unread: string | null;
  /** When its own check ended; null until it has. */
  checkedAt: string | null;
}

interface FileRow {
  id: string;
  title: string;
  kind: string;
  path: string;
  folder_id: string | null;
  pairing_id: string;
  agent: string;
  document_id: string | null;
  created_at: string;
  updated_at: string;
  version: number | bigint | null;
}

interface VersionRow {
  id: string;
  number: number | bigint;
  content_hash: string;
  size: number | bigint;
  file: string;
  mind_id: string | null;
  unread: string | null;
  checked_at: string | null;
  agent: string;
  created_at: string;
}

const LIVE = `f.id, f.title, f.kind, f.path, f.folder_id, f.pairing_id, f.agent, f.document_id,
  f.created_at, f.updated_at,
  (SELECT max(v.number) FROM agent_file_versions v WHERE v.file_id = f.id AND v.deleted_at IS NULL)
    AS version
  FROM agent_files f WHERE f.deleted_at IS NULL`;

const KINDS: readonly HandedFile["kind"][] = ["pptx", "xlsx", "docx", "pdf"];

const toFile = (row: FileRow): StoredHandedFile => ({
  id: row.id,
  title: row.title,
  kind: KINDS.find((kind) => kind === row.kind) ?? "pdf",
  folderId: row.folder_id,
  agent: row.agent,
  documentId: row.document_id,
  version: Number(row.version ?? 0),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  pairingId: row.pairing_id,
  path: row.path,
});

const toVersion = (row: VersionRow): StoredHandedVersion => ({
  id: row.id,
  number: Number(row.number),
  contentHash: row.content_hash,
  size: Number(row.size),
  file: row.file,
  mindId: row.mind_id,
  unread: row.unread,
  checkedAt: row.checked_at,
  agent: row.agent,
  createdAt: row.created_at,
});

export function createAgentFiles(options: { db: Database; now(): string; newId(): string }) {
  const { db, now, newId } = options;

  const get = (fileId: string): StoredHandedFile | null => {
    const row = db.get<FileRow>(`SELECT ${LIVE} AND f.id = ?`, [fileId]);
    return row ? toFile(row) : null;
  };

  const requireFile = (fileId: string): StoredHandedFile => {
    const file = get(fileId);
    if (!file) throw new NotFoundError({ key: "error.handedFile.notFound" });
    return file;
  };

  const versions = (fileId: string): StoredHandedVersion[] =>
    db
      .all<VersionRow>(
        `SELECT id, number, content_hash, size, file, mind_id, unread, checked_at, agent, created_at
         FROM agent_file_versions WHERE file_id = ? AND deleted_at IS NULL ORDER BY number`,
        [fileId],
      )
      .map(toVersion);

  const holding = (documentId: string): StoredHandedFile[] =>
    db
      .all<FileRow>(`SELECT ${LIVE} AND f.document_id = ? ORDER BY f.created_at`, [documentId])
      .map(toFile);

  return {
    get,

    list: (): StoredHandedFile[] =>
      db.all<FileRow>(`SELECT ${LIVE} ORDER BY f.updated_at DESC, f.rowid DESC`).map(toFile),

    /** The item this pairing handed over from `path`, if there is one. */
    atPath: (pairingId: string, path: string): StoredHandedFile | null => {
      const row = db.get<FileRow>(
        `SELECT ${LIVE} AND f.pairing_id = ? AND f.path = ? ORDER BY f.created_at DESC LIMIT 1`,
        [pairingId, path],
      );
      return row ? toFile(row) : null;
    },

    /** The item this pairing handed over whose Document is `documentId`, wherever its file is. */
    ofDocument: (pairingId: string, documentId: string): StoredHandedFile | null => {
      const row = db.get<FileRow>(
        `SELECT ${LIVE} AND f.pairing_id = ? AND f.document_id = ?
         ORDER BY f.created_at DESC LIMIT 1`,
        [pairingId, documentId],
      );
      return row ? toFile(row) : null;
    },

    /** The live items whose Document is `documentId`. */
    holding,

    /** The live items handed over from `path`, by any agent, the oldest first. */
    handedFrom: (path: string): StoredHandedFile[] =>
      db.all<FileRow>(`SELECT ${LIVE} AND f.path = ? ORDER BY f.created_at`, [path]).map(toFile),

    versions,

    /** The newest version numbered `number` that a take-back took back, holding these bytes. */
    takenBack: (
      fileId: string,
      number: number,
      contentHash: string,
    ): StoredHandedVersion | null => {
      const row = db.get<VersionRow>(
        `SELECT id, number, content_hash, size, file, mind_id, unread, checked_at, agent, created_at
         FROM agent_file_versions
         WHERE file_id = ? AND number = ? AND content_hash = ? AND deleted_at IS NOT NULL
         ORDER BY deleted_at DESC LIMIT 1`,
        [fileId, BigInt(number), contentHash],
      );
      return row ? toVersion(row) : null;
    },

    /** Every version's check Note, each item's in order of its versions. */
    versionNotes: (): { fileId: string; mindId: string }[] =>
      db
        .all<{ file_id: string; mind_id: string }>(
          `SELECT v.file_id, v.mind_id FROM agent_file_versions v
           JOIN agent_files f ON f.id = v.file_id
           WHERE v.mind_id IS NOT NULL AND v.deleted_at IS NULL AND f.deleted_at IS NULL
           ORDER BY v.file_id, v.number`,
        )
        .map((row) => ({ fileId: row.file_id, mindId: row.mind_id })),

    /** The item, and which of its versions, a check's Note is of; null for a Note of none. */
    ofMind(mindId: string): { file: StoredHandedFile; version: StoredHandedVersion } | null {
      const row = db.get<{ file_id: string }>(
        `SELECT v.file_id FROM agent_file_versions v JOIN agent_files f ON f.id = v.file_id
         WHERE v.mind_id = ? AND v.deleted_at IS NULL AND f.deleted_at IS NULL LIMIT 1`,
        [mindId],
      );
      const file = row ? get(row.file_id) : null;
      const version = file ? versions(file.id).find((each) => each.mindId === mindId) : undefined;
      return file && version ? { file, version } : null;
    },

    create(input: {
      title: string;
      kind: HandedFile["kind"];
      path: string;
      folderId: string | null;
      pairingId: string;
      agent: string;
      /** When it was made, if not now: a file IncarnaMind wrote carries this date (#3751). */
      createdAt?: string;
    }): StoredHandedFile {
      const id = newId();
      const at = input.createdAt ?? now();
      db.run(
        `INSERT INTO agent_files (id, title, kind, path, folder_id, pairing_id, agent, created_at,
           updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.title,
          input.kind,
          input.path,
          input.folderId,
          input.pairingId,
          input.agent,
          at,
          at,
        ],
      );
      return requireFile(id);
    },

    /** A new version: its copy, kept already, as the next number. */
    addVersion(
      fileId: string,
      input: { contentHash: string; size: number; file: string; agent: string; title: string },
    ): StoredHandedVersion {
      const at = now();
      const id = newId();
      db.transaction(() => {
        const number = (requireFile(fileId).version ?? 0) + 1;
        db.run(
          `INSERT INTO agent_file_versions (id, file_id, number, content_hash, size, file, agent,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            fileId,
            BigInt(number),
            input.contentHash,
            BigInt(input.size),
            input.file,
            input.agent,
            at,
            at,
          ],
        );
        db.run("UPDATE agent_files SET title = ?, updated_at = ? WHERE id = ?", [
          input.title,
          at,
          fileId,
        ]);
      });
      const made = versions(fileId).find((each) => each.id === id);
      if (!made) throw new NotFoundError({ key: "error.handedFile.notFound" });
      return made;
    },

    /** A version the User made by editing the deck by hand, written again by the same sitting (#149). */
    rewriteVersion(versionId: string, input: { contentHash: string; size: number }): void {
      db.run(
        "UPDATE agent_file_versions SET content_hash = ?, size = ?, updated_at = ? WHERE id = ?",
        [input.contentHash, BigInt(input.size), now(), versionId],
      );
    },

    setDocument(fileId: string, documentId: string): void {
      db.run("UPDATE agent_files SET document_id = ?, updated_at = ? WHERE id = ?", [
        documentId,
        now(),
        fileId,
      ]);
    },

    /**
     * Points `fileId` at a Linked folder's `documentId`. When `markNotCited` is true and no live
     * item holds it yet, sets `documents.not_cited = 1` (only from 0, never claiming a User mark)
     * and records the unsettled mark in `agent_file_not_cited` in one transaction (#3860). Returns
     * true when `documents.not_cited` changed from 0 to 1.
     */
    linkDocument(fileId: string, documentId: string, markNotCited: boolean): boolean {
      const at = now();
      let flipped = false;
      db.transaction(() => {
        if (markNotCited && holding(documentId).length === 0) {
          const row = db.get<{ not_cited: number }>(
            "SELECT not_cited FROM documents WHERE id = ? AND deleted_at IS NULL",
            [documentId],
          );
          if (row && row.not_cited === 0) {
            db.run("UPDATE documents SET not_cited = 1, updated_at = ? WHERE id = ?", [
              at,
              documentId,
            ]);
            db.run(
              `INSERT INTO agent_file_not_cited (id, document_id, created_at, updated_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT (document_id) WHERE deleted_at IS NULL
               DO UPDATE SET updated_at = excluded.updated_at`,
              [newId(), documentId, at, at],
            );
            flipped = true;
          }
        }
        db.run("UPDATE agent_files SET document_id = ?, updated_at = ? WHERE id = ?", [
          documentId,
          at,
          fileId,
        ]);
      });
      return flipped;
    },

    /**
     * Takes back a Linked folder Document's Not cited mark when no live item holds it and a live
     * `agent_file_not_cited` row still stands (#3860). Returns true when `documents.not_cited`
     * changed from 1 to 0.
     */
    takeBackNotCited(documentId: string): boolean {
      const at = now();
      let restored = false;
      db.transaction(() => {
        if (holding(documentId).length > 0) return;
        const mark = db.get<{ id: string }>(
          "SELECT id FROM agent_file_not_cited WHERE document_id = ? AND deleted_at IS NULL",
          [documentId],
        );
        if (!mark) return;
        const doc = db.get<{ not_cited: number }>(
          "SELECT not_cited FROM documents WHERE id = ? AND purged_at IS NULL",
          [documentId],
        );
        if (doc && doc.not_cited === 1) {
          db.run("UPDATE documents SET not_cited = 0, updated_at = ? WHERE id = ?", [
            at,
            documentId,
          ]);
          restored = true;
        }
        db.run("UPDATE agent_file_not_cited SET deleted_at = ?, updated_at = ? WHERE id = ?", [
          at,
          at,
          mark.id,
        ]);
      });
      return restored;
    },

    /** Ends an unsettled hand-over Not cited mark once the hand-over settles or the User chooses (#3860). */
    settleNotCited(documentId: string, at: string = now()): void {
      db.run(
        `UPDATE agent_file_not_cited SET deleted_at = ?, updated_at = ?
         WHERE document_id = ? AND deleted_at IS NULL`,
        [at, at, documentId],
      );
    },

    /**
     * Cleans up unfinished Linked-folder hand-overs and unsettled Not cited marks at start (#3860),
     * in one transaction before any hand-over or clean-up:
     * - Ends every live Linked-folder item with no finished version (`mind_id` or `unread`), mark
     *   row or not, so an unfinished Linked-folder hand-over starts over after a restart.
     * - For each live `agent_file_not_cited` row: if a live holding item has a finished version,
     *   keeps the Document Not cited and ends the temporary mark; otherwise clears
     *   `documents.not_cited` back to 0 (only when a live mark row confirms a hand-over set it)
     *   and ends the mark.
     * Returns the restored Document ids and the number of unfinished items ended.
     */
    recoverNotCited(): { restored: string[]; ended: number } {
      const at = now();
      const restored: string[] = [];
      const ended = new Set<string>();
      const dropItem = (fileId: string) => {
        if (ended.has(fileId)) return;
        ended.add(fileId);
        db.run(
          `UPDATE agent_file_versions SET deleted_at = ?, updated_at = ?
           WHERE file_id = ? AND deleted_at IS NULL`,
          [at, at, fileId],
        );
        db.run(
          "UPDATE agent_files SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
          [at, at, fileId],
        );
      };
      db.transaction(() => {
        const unfinished = db.all<{ id: string }>(
          `SELECT f.id FROM agent_files f
           JOIN documents d ON d.id = f.document_id
           WHERE f.deleted_at IS NULL
             AND d.linked_folder_id IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM agent_file_versions v
               WHERE v.file_id = f.id AND v.deleted_at IS NULL
                 AND (v.mind_id IS NOT NULL OR v.unread IS NOT NULL)
             )`,
        );
        for (const item of unfinished) dropItem(item.id);
        const marks = db.all<{ id: string; document_id: string }>(
          "SELECT id, document_id FROM agent_file_not_cited WHERE deleted_at IS NULL",
        );
        if (marks.length === 0) return;
        for (const mark of marks) {
          const items = holding(mark.document_id);
          const hasCompleted = items.some((item) =>
            versions(item.id).some((version) => version.mindId !== null || version.unread !== null),
          );
          if (!hasCompleted) {
            for (const item of items) dropItem(item.id);
            const doc = db.get<{ not_cited: number }>(
              "SELECT not_cited FROM documents WHERE id = ? AND purged_at IS NULL",
              [mark.document_id],
            );
            if (doc && doc.not_cited === 1) {
              db.run("UPDATE documents SET not_cited = 0, updated_at = ? WHERE id = ?", [
                at,
                mark.document_id,
              ]);
              restored.push(mark.document_id);
            }
          }
          db.run("UPDATE agent_file_not_cited SET deleted_at = ?, updated_at = ? WHERE id = ?", [
            at,
            at,
            mark.id,
          ]);
        }
      });
      return { restored, ended: ended.size };
    },

    /**
     * What a refused hand-over recorded, taken back in one go (#3751): its version, whose number is
     * free again; the item's Document and title as they were before; and the item itself, ended,
     * when it made it or no version of it is left.
     */
    takeBack(
      fileId: string,
      input: {
        versionId: string | null;
        documentBefore?: string | null;
        title?: string;
        made: boolean;
      },
    ): void {
      const at = now();
      db.transaction(() => {
        if (input.documentBefore !== undefined) {
          db.run("UPDATE agent_files SET document_id = ?, updated_at = ? WHERE id = ?", [
            input.documentBefore,
            at,
            fileId,
          ]);
        }
        if (input.title !== undefined) {
          db.run("UPDATE agent_files SET title = ?, updated_at = ? WHERE id = ?", [
            input.title,
            at,
            fileId,
          ]);
        }
        if (input.versionId !== null) {
          db.run(
            `UPDATE agent_file_versions SET deleted_at = ?, updated_at = ?
             WHERE id = ? AND deleted_at IS NULL`,
            [at, at, input.versionId],
          );
        }
        if (input.made || versions(fileId).length === 0) {
          db.run(
            `UPDATE agent_file_versions SET deleted_at = ?, updated_at = ?
             WHERE file_id = ? AND deleted_at IS NULL`,
            [at, at, fileId],
          );
          db.run(
            "UPDATE agent_files SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
            [at, at, fileId],
          );
        }
      });
    },

    /**
     * A version `takeBack` took back from an item that goes on, standing again with the title it
     * gave the item: the bytes before it couldn't be written back into the item's Document (#3751).
     */
    putBack(fileId: string, input: { versionId: string; title: string }): void {
      const at = now();
      db.transaction(() => {
        db.run("UPDATE agent_file_versions SET deleted_at = NULL, updated_at = ? WHERE id = ?", [
          at,
          input.versionId,
        ]);
        db.run("UPDATE agent_files SET title = ?, updated_at = ? WHERE id = ?", [
          input.title,
          at,
          fileId,
        ]);
      });
    },

    /** The Note a version's check is in. */
    setMind(versionId: string, mindId: string): void {
      db.run(
        "UPDATE agent_file_versions SET mind_id = ?, unread = NULL, updated_at = ? WHERE id = ?",
        [mindId, now(), versionId],
      );
    },

    /** Clears a version's check Note link when its Note was discarded after an import failure (#3860). */
    clearMind(versionId: string): void {
      db.run("UPDATE agent_file_versions SET mind_id = NULL, updated_at = ? WHERE id = ?", [
        now(),
        versionId,
      ]);
    },

    /** Why no Note can be made of a version, in plain words. */
    setUnread(versionId: string, words: string): void {
      db.run(
        "UPDATE agent_file_versions SET mind_id = NULL, unread = ?, updated_at = ? WHERE id = ?",
        [words, now(), versionId],
      );
    },

    /** A version's own check ended, or (null) is to be made again. */
    setChecked(versionId: string, at: string | null): void {
      db.run("UPDATE agent_file_versions SET checked_at = ?, updated_at = ? WHERE id = ?", [
        at,
        now(),
        versionId,
      ]);
    },
  };
}

export type AgentFiles = ReturnType<typeof createAgentFiles>;

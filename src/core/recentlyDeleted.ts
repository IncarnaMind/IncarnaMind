/**
 * Recently deleted (CONTEXT.md), and putting back what was deleted, merged or untagged.
 *
 * Deleting marks rows deleted (ADR-0003), a Mind, conversation, Document, Folder, Tag or Canvas
 * together with the rows that go with it, all at the same moment: restoring one brings back the
 * rows whose `deleted_at` is its own. A Mind's Meeting goes with it, and its Transcript Document,
 * which isn't listed apart from the Mind and is deleted permanently with it (#1253). Deleting
 * permanently, by the User or `RECENTLY_DELETED_DAYS` after at start-up, drops that content and
 * keeps the row as a tombstone (`purged_at`), which can't be restored. Nothing here reads or writes
 * the User's files. A Document's text that a Citation still quotes stays (ADR-0010), as the text
 * kept of an unlinked Document does.
 */
import type { MessageKey, MessageParams } from "../shared/i18n";
import { endPurgedHanded } from "./agentFiles/kept";
import { dropPurgedChecks } from "./answers/checks/purgedChecks";
import {
  DELETED_KINDS,
  type DeletedItem,
  type DeletedKind,
  type DeletedRef,
  type DocumentKind,
  type ExpiredAudio,
  RECENTLY_DELETED_DAYS,
  type RestoreRef,
  type RestoreResult,
  type TagLinkState,
} from "./api";
import type { Canvases } from "./canvases";
import type { Conversations } from "./conversations";
import type { createDocuments } from "./documents";
import { WAITS_FOR_FILE } from "./documents/linkedAgain";
import { NOTE_FIGURE_CHECKPOINT_PREFIX } from "./documents/retention";
import { earliestRestorable } from "./earliestRestorable";
import { InvalidInputError, isRecord, NotFoundError } from "./errors";
import { forgetGonePlaces, forgetPurged } from "./forgetPurged";
import type { createLibrary } from "./library";
import type { RestoredMeeting } from "./meetings";
import type { createMindContent } from "./mindContent";
import { forgetMindBlocks } from "./mindIndex";
import type { createMinds } from "./minds";
import type { Database } from "./storage";
import { parseTagSources } from "./tagSources";
import { parseTagLinkStates, type TagsStore } from "./tags";

const TABLES: Readonly<Record<DeletedKind, string>> = {
  mind: "minds",
  conversation: "conversations",
  document: "documents",
  folder: "library_groups",
  tag: "tags",
  canvas: "canvases",
};

const KINDS: readonly DeletedKind[] = DELETED_KINDS;

/** A name as `mindName` and `conversationName` give it: the title typed, else the one it gave itself. */
const OWN_NAME = "CASE WHEN title <> '' THEN title ELSE auto_title END";

/** The column each kind's name is read from. */
const NAMES: Readonly<Record<DeletedKind, string>> = {
  mind: OWN_NAME,
  conversation: OWN_NAME,
  document: "name",
  folder: "name",
  tag: "name",
  canvas: "title",
};

/**
 * The Folder a deleted item was in, from the latest live record of a Folder's deletion that took
 * it out: the item's own row lost that Folder then. The record must not be older than the item's
 * own deletion; the same moment counts, since deleting several things takes the Documents before
 * their Folder (#2238). Exported so the migration test checks the query plan of this SQL, not a
 * copy of it, for the index on the item.
 */
export function wasIn(kind: DeletedKind, table: string): string {
  return `(SELECT f.folder_id FROM deleted_folder_items f
    WHERE f.item_kind = '${kind}' AND f.item_id = ${table}.id AND f.deleted_at IS NULL
      AND f.created_at >= ${table}.deleted_at
    ORDER BY f.rowid DESC LIMIT 1)`;
}

function parseRefs(input: unknown, what: string): RestoreRef[] {
  if (!Array.isArray(input)) throw new InvalidInputError(`${what} expects a list of { kind, id }.`);
  return input.map((each): RestoreRef => {
    if (!isRecord(each) || typeof each.id !== "string" || each.id === "")
      throw new InvalidInputError(`${what} expects a list of { kind, id }.`);
    const kind = KINDS.find((known) => known === each.kind);
    if (!kind) throw new InvalidInputError(`${what} can't take a ${String(each.kind)}.`);
    if (each.links === undefined) return { kind, id: each.id };
    return { kind, id: each.id, links: parseTagLinkStates(each.links) };
  });
}

/** Drops the text of Documents deleted permanently, keeping the Units Citations point to (ADR-0010). */
export type DocumentText = (documentIds: readonly string[]) => void;

/** Drops deleted rows' content and marks them deleted permanently. Run in a transaction. */
function purge(
  db: Database,
  kind: DeletedKind,
  ids: readonly string[],
  at: string,
  documentText: DocumentText,
): void {
  if (ids.length === 0) return;
  const list = JSON.stringify(ids);
  const IN = "IN (SELECT value FROM json_each(?))";
  if (kind === "document" || kind === "canvas") dropPurgedChecks(db, ids, at);
  if (kind === "mind") {
    for (const table of ["ai_use", "mind_updates", "word_export_citations", "word_export_files"])
      db.run(`DELETE FROM ${table} WHERE mind_id ${IN}`, [list]);
    // Its Checkpoints hold its content too, and no longer keep the Document versions they quote.
    db.run(
      `UPDATE retained_versions SET deleted_at = ?, updated_at = ?
       WHERE kind = 'checkpoint' AND deleted_at IS NULL
         AND owner_id IN (SELECT id FROM mind_checkpoints WHERE mind_id ${IN})`,
      [at, at, list],
    );
    db.run(`DELETE FROM mind_checkpoints WHERE mind_id ${IN}`, [list]);
    db.run(
      `UPDATE ai_outputs SET snapshot = NULL, updated_at = ?
       WHERE kind = 'note' AND target_id ${IN} AND snapshot IS NOT NULL`,
      [at, list],
    );
    // The calendar event it was made for (#190): its title, times, people and call link.
    db.run(
      `UPDATE calendar_event_notes SET event = '{}', deleted_at = coalesce(deleted_at, ?),
         updated_at = ? WHERE mind_id ${IN}`,
      [at, at, list],
    );
    // The Word package it was imported from goes once no other Mind keeps it (`sweepWordPackages`).
    db.run(
      `UPDATE word_packages SET deleted_at = ?, updated_at = ? WHERE mind_id ${IN} AND deleted_at IS NULL`,
      [at, at, list],
    );
    forgetMindBlocks(db, ids, at);
    db.run(
      `UPDATE mind_reframed_results SET deleted_at = ?, updated_at = ? WHERE mind_id ${IN} AND deleted_at IS NULL`,
      [at, at, list],
    );
    // Its checks' evidence and figure inputs are retained under the Mind (ADR-0021).
    db.run(
      `UPDATE retained_versions SET deleted_at = ?, updated_at = ?
       WHERE deleted_at IS NULL AND
         ((kind IN ('check-result', 'note-figure') AND owner_id ${IN})
          OR (kind = 'checkpoint' AND owner_id IN
            (SELECT ? || value FROM json_each(?))))`,
      [at, at, list, NOTE_FIGURE_CHECKPOINT_PREFIX, list],
    );
  }
  if (kind === "conversation") {
    // Its messages, their index and its titles: everything the User asked or was answered.
    const purged = `(SELECT id FROM conversations WHERE id ${IN} AND deleted_at IS NOT NULL)`;
    db.run(
      `DELETE FROM conversation_messages_fts WHERE rowid IN (
         SELECT seq FROM conversation_messages WHERE conversation_id IN ${purged})`,
      [list],
    );
    db.run(`DELETE FROM conversation_messages WHERE conversation_id IN ${purged}`, [list]);
    db.run(
      `DELETE FROM conversations_fts WHERE rowid IN (
         SELECT seq FROM conversations WHERE id ${IN} AND deleted_at IS NOT NULL)`,
      [list],
    );
    db.run(
      `UPDATE conversations SET title = '', auto_title = ''
       WHERE id ${IN} AND deleted_at IS NOT NULL AND purged_at IS NULL`,
      [list],
    );
  }
  if (kind === "document") {
    const byDoc = `document_id ${IN}`;
    db.run(`DELETE FROM passages WHERE ${byDoc} AND deleted_at IS NOT NULL`, [list]);
    documentText(ids);
    // The trigger on the table clears the keyword index as these rows go.
    db.run(`DELETE FROM document_annotations WHERE ${byDoc}`, [list]);
    db.run(`DELETE FROM document_tags WHERE ${byDoc}`, [list]);
    db.run(`DELETE FROM web_pages WHERE ${byDoc} AND deleted_at IS NOT NULL`, [list]);
    db.run(`DELETE FROM web_page_pictures WHERE ${byDoc} AND deleted_at IS NOT NULL`, [list]);
    db.run(`DELETE FROM deck_version_actors WHERE ${byDoc}`, [list]);
    db.run(`DELETE FROM deck_proposals WHERE ${byDoc}`, [list]);
  }
  if (kind === "tag") db.run(`DELETE FROM document_tags WHERE tag_id ${IN}`, [list]);
  if (kind === "folder") db.run(`DELETE FROM deleted_folder_items WHERE folder_id ${IN}`, [list]);
  if (kind === "canvas") {
    // Each version keeps only its files' hashes, until `Canvases.dropPurged` removes the files.
    db.run(
      `UPDATE canvas_versions SET title = '', citations = '[]', updated_at = ?
       WHERE canvas_id IN (SELECT id FROM canvases
         WHERE id ${IN} AND deleted_at IS NOT NULL AND purged_at IS NULL)`,
      [at, list],
    );
  }
  db.run(
    `UPDATE ${TABLES[kind]} SET purged_at = ?, updated_at = ?
     WHERE id ${IN} AND deleted_at IS NOT NULL AND purged_at IS NULL`,
    [at, at, list],
  );
  // A file an outside agent handed over ends with its Document: `Documents.dropPurged` removes its copies (#3505).
  if (kind === "document") endPurgedHanded(db, at);
}

/** Items deleted permanently by `purgeExpired`, grouped by kind. */
export type PurgedByKind = Record<DeletedKind, string[]>;

export function purgeExpired(db: Database, now: string, documentText: DocumentText): PurgedByKind {
  const before = earliestRestorable(now);
  const purged = Object.fromEntries(KINDS.map((kind) => [kind, [] as string[]])) as PurgedByKind;
  db.transaction(() => {
    dropPurgedChecks(db, [], now);
    for (const kind of KINDS) {
      const ids = db.all<{ id: string }>(
        `SELECT id FROM ${TABLES[kind]} WHERE deleted_at < ? AND purged_at IS NULL`,
        [before],
      );
      const list = ids.map((row) => row.id);
      purged[kind] = list;
      purge(db, kind, list, now, documentText);
    }
    forgetPurged(db, now);
  });
  forgetGonePlaces(db, now);
  return purged;
}

interface DeletedRow {
  name: string;
  /** A Tag's kind; null for anything else. */
  kind: string | null;
  deleted_at: string | null;
  purged_at: string | null;
}

export function createRecentlyDeleted(options: {
  db: Database;
  now(): string;
  documentText: DocumentText;
  /** A message in the interface language. */
  say(key: MessageKey, params?: MessageParams): string;
  minds: ReturnType<typeof createMinds>;
  content: ReturnType<typeof createMindContent>;
  conversations: Conversations;
  documents: ReturnType<typeof createDocuments>;
  tags: TagsStore;
  library: ReturnType<typeof createLibrary>;
  mindsChanged(): void;
  /** A Mind's Meetings, deleted and restored with it (#1253): see `Meetings`. */
  meetings: {
    transcriptsDeletedWith(mindId: string, deletedAt: string): string[];
    recordingDeletedWith(mindId: string, deletedAt: string): boolean;
    restoreWith(mindId: string, deletedAt: string): RestoredMeeting[];
    /** After the restore and its events: the Minds whose Meeting came back without its audio. */
    restored(meetings: readonly RestoredMeeting[]): { lost: string[]; expired: ExpiredAudio[] };
  };
  /** The Minds a restore brought back, and whether their tabs come back with them (Undo). */
  mindsRestored(mindIds: readonly string[], reopen: boolean): void;
  /** Canvases (#3406): deleted, restored and put back in a restored Folder as Minds are. */
  canvases: Pick<Canvases, "restore" | "returnToFolder" | "announce">;
  /** The Canvases a restore brought back, and whether their tabs come back with them (Undo). */
  canvasesRestored(canvasIds: readonly string[], reopen: boolean): void;
  /** Minds and Canvases gone for good: what the layout kept for their tabs goes. */
  forgotten(ids: readonly string[]): void;
  /** The Folders a restore brought back, in its transaction, once the Documents it restores are back. */
  foldersRestored(folderIds: readonly string[]): void;
  conversationsChanged(): void;
  tagsChanged(): void;
  tagged(documentIds: string[]): void;
}) {
  const { db, now, say, minds, content, conversations, documents, tags, library, documentText } =
    options;
  let restoring = 0;
  let deferredExpire: (() => void) | null = null;

  const rowOf = (kind: DeletedKind, id: string) =>
    db.get<DeletedRow>(
      `SELECT ${NAMES[kind]} AS name,
         ${kind === "tag" ? "kind" : "NULL"} AS kind, deleted_at, purged_at
       FROM ${TABLES[kind]} WHERE id = ?`,
      [id],
    );

  const nameOf = (kind: DeletedKind, row: DeletedRow) =>
    kind === "tag"
      ? tags.nameShown(row)
      : row.name !== ""
        ? row.name
        : kind === "mind"
          ? say("mind.untitled")
          : kind === "conversation"
            ? say("conversation.untitled")
            : kind === "canvas"
              ? say("canvas.untitled")
              : "";

  /** The Transcript Documents deleted with a Mind, at its time. */
  function documentsWith(mindId: string, deletedAt: string): string[] {
    const ids = options.meetings.transcriptsDeletedWith(mindId, deletedAt);
    if (ids.length === 0) return [];
    return db
      .all<{ id: string }>(
        `SELECT id FROM documents
         WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at = ? AND purged_at IS NULL`,
        [JSON.stringify(ids), deletedAt],
      )
      .map((row) => row.id);
  }

  function checkDocument(id: string, name: string, coming: Set<string>): void {
    const row = db.get<{ path: string; linked_folder_id: string | null }>(
      "SELECT path, linked_folder_id FROM documents WHERE id = ?",
      [id],
    );
    if (!row) return;
    if (
      row.linked_folder_id !== null &&
      !db.get("SELECT 1 FROM linked_folders WHERE id = ? AND deleted_at IS NULL", [
        row.linked_folder_id,
      ])
    )
      throw new NotFoundError({ key: "error.restore.unlinked", values: { name } });
    if (
      coming.has(row.path) ||
      db.get("SELECT 1 FROM documents WHERE path = ? AND deleted_at IS NULL", [row.path])
    )
      throw new InvalidInputError({ key: "error.restore.documentBack", values: { name } });
    coming.add(row.path);
  }

  function checkLinks(links: readonly TagLinkState[]): void {
    for (const { documentId, tagId } of links) {
      if (!db.get("SELECT 1 FROM documents WHERE id = ? AND deleted_at IS NULL", [documentId]))
        throw new NotFoundError({ key: "error.restore.documentGone" });
      const tag = rowOf("tag", tagId);
      if (!tag || tag.purged_at !== null) throw new NotFoundError({ key: "error.restore.unknown" });
      if (tag.deleted_at !== null)
        throw new NotFoundError({
          key: "error.restore.tagGone",
          values: { name: nameOf("tag", tag) },
        });
    }
  }

  return {
    list(): DeletedItem[] {
      const since = earliestRestorable(now());
      const item = (
        kind: DeletedKind,
        row: { id: string; name: string; deleted_at: string; group_id?: string | null },
        document?: { kind: DocumentKind; linkedFolderId: string | null },
      ): DeletedItem => ({
        kind,
        id: row.id,
        name: row.name,
        deletedAt: row.deleted_at,
        documentKind: document?.kind ?? null,
        groupId: row.group_id ?? null,
        linkedFolderId: document?.linkedFolderId ?? null,
      });
      const items = [
        ...(["mind", "conversation", "canvas"] as const).flatMap((kind) =>
          db
            .all<{ id: string; name: string; deleted_at: string; group_id: string | null }>(
              `SELECT id, ${NAMES[kind]} AS name, deleted_at,
                 COALESCE(folder_id, ${wasIn(kind, TABLES[kind])}) AS group_id
               FROM ${TABLES[kind]}
               WHERE deleted_at >= ? AND purged_at IS NULL
                 ${kind === "mind" ? "AND discarded_at IS NULL" : ""}`,
              [since],
            )
            .map((row) => item(kind, row)),
        ),
        ...db
          .all<{
            id: string;
            name: string;
            kind: DocumentKind;
            deleted_at: string;
            group_id: string | null;
            linked_folder_id: string | null;
          }>(
            // Not those unlinked with their Linked folder, waiting for their file or not, nor those whose file is in the Library again.
            `SELECT d.id, d.name, d.kind, d.deleted_at,
               COALESCE(g.group_id, ${wasIn("document", "d")}) AS group_id, d.linked_folder_id
             FROM documents d
             LEFT JOIN document_groups g ON g.document_id = d.id AND g.deleted_at IS NULL
             WHERE d.deleted_at >= ? AND d.purged_at IS NULL
               AND d.file_status <> '${WAITS_FOR_FILE}' AND (d.linked_folder_id IS NULL OR EXISTS (
                 SELECT 1 FROM linked_folders l WHERE l.id = d.linked_folder_id AND l.deleted_at IS NULL))
               AND NOT EXISTS (SELECT 1 FROM documents o WHERE o.path = d.path AND o.deleted_at IS NULL)`,
            [since],
          )
          .map((row) =>
            item("document", row, { kind: row.kind, linkedFolderId: row.linked_folder_id }),
          ),
        ...db
          .all<{ id: string; name: string; deleted_at: string }>(
            // A Folder deleted with the Folder it is in waits as part of that one item; one its
            // filing as one Folder took away quietly is no item at all (#3613).
            `SELECT g.id, g.name, g.deleted_at FROM library_groups g
             WHERE g.deleted_at >= ? AND g.purged_at IS NULL AND g.deleted_quietly = 0
               AND NOT EXISTS (SELECT 1 FROM library_groups p
                 WHERE p.id = g.parent_id AND p.deleted_at = g.deleted_at)`,
            [since],
          )
          .map((row) => item("folder", row)),
        ...db
          .all<{ id: string; name: string; kind: string | null; deleted_at: string }>(
            "SELECT id, name, kind, deleted_at FROM tags WHERE deleted_at >= ? AND purged_at IS NULL",
            [since],
          )
          .map((row) => item("tag", { ...row, name: tags.nameShown(row) })),
      ];
      // A Transcript waits with its Meeting's Mind, not beside it.
      const withMinds = new Set<string>();
      for (const each of items) {
        if (each.kind !== "mind") continue;
        const transcripts = documentsWith(each.id, each.deletedAt);
        const recording = options.meetings.recordingDeletedWith(each.id, each.deletedAt);
        for (const id of transcripts) withMinds.add(id);
        if (recording || transcripts.length > 0) {
          each.meeting = { recording, transcript: transcripts.length > 0 };
        }
      }
      return items
        .filter((each) => !(each.kind === "document" && withMinds.has(each.id)))
        .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    },

    /** See `CoreApi.restore`. */
    restore(input: unknown, restoreOptions?: unknown): RestoreResult {
      restoring += 1;
      try {
        // Over the bridge the call isn't type-checked: anything but a true `reopen` restores quietly.
        const reopen = isRecord(restoreOptions) && restoreOptions.reopen === true;
        const tagSources = parseTagSources(restoreOptions);
        const refs = parseRefs(input, "restore");
        const since = earliestRestorable(now());
        const outcome = db.transaction(() => {
          const restored = {
            minds: false,
            mindIds: [] as string[],
            mindsDeletedAt: [] as { id: string; deletedAt: string }[],
            meetings: [] as RestoredMeeting[],
            conversations: false,
            documents: [] as string[],
            folderIds: [] as string[],
            toTopLevel: [] as string[],
            tags: false,
            tagged: new Set<string>(),
            canvasIds: [] as string[],
            canvases: false,
          };
          const coming = new Set<string>();
          // Documents go back together, in one statement a table (#1349), before whatever comes
          // after them in `refs`, so the order stays the order asked.
          let waiting: string[] = [];
          const bringBack = () => {
            documents.restore(waiting);
            waiting = [];
          };
          for (const ref of refs) {
            const { kind } = ref;
            if (kind !== "document") bringBack();
            const row = rowOf(kind, ref.id);
            if (!row) throw new NotFoundError({ key: "error.restore.unknown" });
            const name = nameOf(kind, row);
            if (row.deleted_at !== null) {
              if (row.purged_at !== null)
                throw new NotFoundError({ key: "error.restore.deletedPermanently" });
              if (row.deleted_at < since)
                throw new NotFoundError({
                  key: "error.restore.expired",
                  values: { name, days: RECENTLY_DELETED_DAYS },
                });
              if (kind === "mind") {
                minds.restore(ref.id);
                content.restore(ref.id, row.deleted_at);
                restored.minds = true;
                restored.mindIds.push(ref.id);
                restored.mindsDeletedAt.push({ id: ref.id, deletedAt: row.deleted_at });
                // Its Transcripts are found from its Meetings while those are still deleted with it.
                for (const documentId of documentsWith(ref.id, row.deleted_at)) {
                  checkDocument(documentId, rowOf("document", documentId)?.name ?? name, coming);
                  waiting.push(documentId);
                  restored.documents.push(documentId);
                }
                restored.meetings.push(...options.meetings.restoreWith(ref.id, row.deleted_at));
              } else if (kind === "conversation") {
                conversations.restore(ref.id);
                restored.conversations = true;
              } else if (kind === "document") {
                // Asked for with its Mind, which brings it back already.
                if (restored.documents.includes(ref.id)) continue;
                checkDocument(ref.id, name, coming);
                waiting.push(ref.id);
                restored.documents.push(ref.id);
              } else if (kind === "folder") {
                const taken = library.restore(ref.id);
                restored.toTopLevel.push(...taken.toTopLevel);
                for (const group of taken.minds) {
                  if (minds.returnToFolder(group.ids, group.folderId)) restored.minds = true;
                }
                for (const group of taken.conversations) {
                  if (conversations.returnToFolder(group.ids, group.folderId)) {
                    restored.conversations = true;
                  }
                }
                for (const group of taken.canvases) {
                  if (options.canvases.returnToFolder(group.ids, group.folderId)) {
                    restored.canvases = true;
                  }
                }
                restored.folderIds.push(...taken.folders);
              } else if (kind === "canvas") {
                options.canvases.restore(ref.id);
                restored.canvasIds.push(ref.id);
                restored.canvases = true;
              } else {
                if (tags.holderOnRestore(row))
                  throw new InvalidInputError({
                    key: "error.restore.tagNameTaken",
                    values: { name },
                  });
                for (const id of tags.restore(ref.id, row.deleted_at)) restored.tagged.add(id);
                restored.tags = true;
              }
            }
          }
          bringBack();
          if (restored.folderIds.length > 0) options.foldersRestored(restored.folderIds);
          // Once every ref is back, so a Document restored in the same call counts.
          const links = refs.flatMap((ref) => ref.links ?? []);
          checkLinks(links);
          for (const id of tags.revert(links)) restored.tagged.add(id);
          let sourcesChanged = false;
          for (const { tagId, madeByUser, expected } of tagSources) {
            if (tags.setSource(tagId, madeByUser, expected)) sourcesChanged = true;
          }
          return { restored, sourcesChanged };
        });
        const done = outcome.restored;
        const sourcesChanged = outcome.sourcesChanged;
        for (const { id, deletedAt } of done.mindsDeletedAt) content.restored(id, deletedAt);
        if (done.minds) options.mindsChanged();
        if (done.mindIds.length > 0) options.mindsRestored(done.mindIds, reopen);
        if (done.conversations) options.conversationsChanged();
        if (done.documents.length > 0) {
          documents.restored(done.documents);
          // Their assignments are as they were: said again for a client that read the Library while
          // they waited. Never claimed anew (#1433).
          library.announce(done.documents);
        }
        if (done.folderIds.length > 0) library.restored();
        if (done.canvases) options.canvases.announce();
        if (done.canvasIds.length > 0) options.canvasesRestored(done.canvasIds, reopen);
        if (done.tags || sourcesChanged) options.tagsChanged();
        if (done.tagged.size > 0) options.tagged([...done.tagged]);
        const audio = options.meetings.restored(done.meetings);
        return {
          audioLost: audio.lost,
          audioExpired: audio.expired,
          // Only when a Folder went somewhere: the result keeps its shape for every other restore.
          ...(done.toTopLevel.length > 0 && { toTopLevel: done.toTopLevel }),
        };
      } finally {
        restoring -= 1;
        if (restoring === 0 && deferredExpire) {
          const run = deferredExpire;
          deferredExpire = null;
          run();
        }
      }
    },

    /**
     * Deletes permanently what has waited `RECENTLY_DELETED_DAYS`. Run at start-up and once a day
     * while open. Defers and returns null while a restore is in progress so the restore wins.
     */
    expire(onDeferred?: () => void): PurgedByKind | null {
      if (restoring > 0) {
        if (onDeferred) deferredExpire = onDeferred;
        return null;
      }
      const purged = purgeExpired(db, now(), documentText);
      for (const mindId of purged.mind) content.forget(mindId);
      return purged;
    },

    /** See `CoreApi.deletePermanently`. Returns the Minds it deleted permanently. */
    deletePermanently(input: unknown): string[] {
      const refs: DeletedRef[] = parseRefs(input, "deletePermanently");
      const at = now();
      db.transaction(() => {
        for (const { kind, id } of refs) {
          const row = rowOf(kind, id);
          if (!row) throw new NotFoundError({ key: "error.restore.unknown" });
          if (row.deleted_at === null)
            throw new InvalidInputError({
              key: "error.restore.notDeleted",
              values: { name: nameOf(kind, row) },
            });
          purge(
            db,
            kind,
            kind === "folder" && row.deleted_at !== null
              ? library.deletedWith(id, row.deleted_at)
              : [id],
            at,
            documentText,
          );
          // After the Mind, so its Citations no longer keep its Transcript's text.
          if (kind === "mind" && row.deleted_at !== null) {
            purge(db, "document", documentsWith(id, row.deleted_at), at, documentText);
          }
        }
        forgetPurged(db, at);
      });
      // Only once purged for good: a rollback keeps the Minds, and what still waits in them.
      const minds = refs.flatMap(({ kind, id }) => (kind === "mind" ? [id] : []));
      for (const mindId of minds) content.forget(mindId);
      // A handed file's earlier versions' Notes were hidden under its newest's; without the file they are listed (#3505).
      if (refs.some(({ kind }) => kind === "document")) options.mindsChanged();
      const withTabs = refs.flatMap(({ kind, id }) =>
        kind === "mind" || kind === "canvas" ? [id] : [],
      );
      if (withTabs.length > 0) options.forgotten(withTabs);
      return minds;
    },
  };
}

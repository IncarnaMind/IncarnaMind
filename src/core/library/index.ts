import { randomUUID } from "node:crypto";
import { type CitationStyleId, isCitationStyleId } from "../../shared/citationStyles";
import { wordingOf } from "../../shared/errorWording";
import { translate } from "../../shared/i18n";
import { libraryPresetKeys } from "../../shared/libraryPresets";
import { sameName } from "../../shared/names";
import type { DocumentKind, FolderDeletion, MovedDocument, ProviderError } from "../api";
import { InvalidInputError, isRecord, NotFoundError } from "../errors";
import type { SettingsStore } from "../settings";
import type { Database } from "../storage";
import { filedDocuments } from "./filedIn";
import type {
  AssignmentChange,
  AssignmentState,
  ClassificationModel,
  ClassificationStatus,
  DocumentGroupAssignment,
  DocumentWall,
  LibraryGroup,
  LibrarySnapshot,
} from "./types";

interface AssignmentRow {
  document_id: string;
  group_id: string | null;
  created_at: string;
  filed_at: string | null;
  source: "automatic" | "user";
  status: ClassificationStatus;
  content_hash: string | null;
  request_id: string;
  error_kind: ProviderError["kind"] | null;
  error_message: string | null;
  error_wording: string | null;
  classification_model: string | null;
}
interface DocumentRow {
  id: string;
  name: string;
  kind: DocumentKind;
  page_count: number | null;
  content_hash: string | null;
  status: string;
}
const GROUP_COLUMNS =
  "id, name, description, parent_id AS parentId, counts_own_files, keep_inside, bound_folder_id AS boundFolderId, created_at AS createdAt, updated_at AS updatedAt";

/** A live Folder and every live Folder inside it, at any depth; none for a deleted one. */
const SUBTREE = `
  WITH RECURSIVE subtree (id) AS (
    SELECT id FROM library_groups WHERE id = ? AND deleted_at IS NULL
    UNION
    SELECT g.id FROM library_groups g JOIN subtree ON g.parent_id = subtree.id
    WHERE g.deleted_at IS NULL
  )
  SELECT id FROM subtree`;

/** A Folder and the Folders deleted with it: those inside it whose deleted_at is its own. */
const DELETED_SUBTREE = `
  WITH RECURSIVE subtree (id) AS (
    SELECT id FROM library_groups WHERE id = ? AND deleted_at = ?
    UNION
    SELECT g.id FROM library_groups g JOIN subtree ON g.parent_id = subtree.id
    WHERE g.deleted_at = ?
  )
  SELECT id FROM subtree`;

/**
 * A Folder and the Folders inside it, stopping at a Folder that keeps its work inside it: that
 * Folder's work is behind its own wall, never the wall around it (#1934, #246).
 */
const TREE = `
  WITH RECURSIVE tree (id, wall) AS (
    SELECT id, 0 FROM library_groups WHERE id = ? AND deleted_at IS NULL
    UNION
    SELECT g.id, g.keep_inside FROM library_groups g JOIN tree ON g.parent_id = tree.id
    WHERE g.deleted_at IS NULL AND tree.wall = 0
  )
  SELECT id FROM tree WHERE wall = 0`;

/** A stored Folder: its switches are 0 or 1. */
type GroupRow = Omit<LibraryGroup, "countsOwnFiles" | "keepInside"> & {
  counts_own_files: number;
  keep_inside: number;
};

const toGroup = ({ counts_own_files, keep_inside, ...row }: GroupRow): LibraryGroup => ({
  ...row,
  countsOwnFiles: counts_own_files === 1,
  keepInside: keep_inside === 1,
});

const errorOf = (row: AssignmentRow): ProviderError => {
  const wording = row.error_wording === null ? null : wordingOf(row.error_wording);
  return {
    kind: row.error_kind ?? "unknown",
    message: row.error_message ?? "",
    ...(wording && { wording }),
  };
};

/** An assignment's own fields as the API gives them, without its Document id. */
const assignmentFields = (row: AssignmentRow): Omit<DocumentGroupAssignment, "documentId"> => ({
  groupId: row.group_id,
  filedAt: row.filed_at ?? row.created_at,
  source: row.source,
  status: row.status,
  error: row.error_kind ? errorOf(row) : null,
  model: row.classification_model
    ? (JSON.parse(row.classification_model) as ClassificationModel)
    : null,
});

/** A stored assignment as the API gives it. */
const assignmentOf = (row: AssignmentRow): DocumentGroupAssignment => ({
  documentId: row.document_id,
  ...assignmentFields(row),
});

const CLASSIFICATION_STATUSES: readonly ClassificationStatus[] = [
  "pending",
  "classifying",
  "classified",
  "waiting",
  "failed",
];

/** What Undo compares: the assignment's own fields. */
const assignmentKey = (item: Omit<DocumentGroupAssignment, "documentId">): string =>
  JSON.stringify([
    item.groupId,
    item.source,
    item.status,
    item.error,
    item.model,
    item.filedAt ?? null,
  ]);

const sameAssignment = (
  current: Omit<DocumentGroupAssignment, "documentId"> | null,
  expected: Omit<DocumentGroupAssignment, "documentId"> | null,
): boolean =>
  expected === null
    ? current === null
    : current !== null && assignmentKey(current) === assignmentKey(expected);

function parseAssignmentFields(
  input: unknown,
  invalid: InvalidInputError,
): Omit<DocumentGroupAssignment, "documentId"> | null {
  if (input === null) return null;
  if (!isRecord(input)) throw invalid;
  const { groupId, filedAt, source, status, error, model } = input;
  if (groupId !== null && (typeof groupId !== "string" || groupId === "")) throw invalid;
  if (
    filedAt !== undefined &&
    (typeof filedAt !== "string" ||
      !Number.isFinite(Date.parse(filedAt)) ||
      new Date(filedAt).toISOString() !== filedAt)
  )
    throw invalid;
  if (source !== "automatic" && source !== "user") throw invalid;
  const known = CLASSIFICATION_STATUSES.find((each) => each === status);
  if (!known) throw invalid;
  if (
    error !== null &&
    !(isRecord(error) && typeof error.kind === "string" && typeof error.message === "string")
  )
    throw invalid;
  if (model !== null && !(isRecord(model) && typeof model.id === "string")) throw invalid;
  return {
    groupId,
    ...(filedAt !== undefined && { filedAt }),
    source,
    status: known,
    error: error as ProviderError | null,
    model: model as ClassificationModel | null,
  };
}

function parseAssignmentState(input: unknown): AssignmentState {
  const invalid = new InvalidInputError("A change says the Document's assignment.");
  if (!isRecord(input)) throw invalid;
  return { assignment: parseAssignmentFields(input.assignment, invalid) };
}

/** Each Document's place before, from the changes that filed it. */
function parseFiled(
  input: unknown,
): { documentId: string; before: AssignmentState; after: AssignmentState | null }[] {
  const invalid = new InvalidInputError({ key: "error.library.projectUndo" });
  if (!Array.isArray(input)) throw invalid;
  return input.map((each: unknown) => {
    if (!isRecord(each) || typeof each.documentId !== "string") throw invalid;
    return {
      documentId: each.documentId,
      before: parseAssignmentState(each.before),
      after: each.after === undefined ? null : parseAssignmentState(each.after),
    };
  });
}

/** One Folder per Document, as the User files it; Not in a Folder is a choice too. */
export function createLibrary(options: {
  db: Database;
  now(): string;
  settings: SettingsStore;
  /** The Folders changed, or many assignments at once: the snapshot is to be read again. */
  changed(): void;
  /** These Documents' assignments changed, each whole. */
  assigned(assignments: DocumentGroupAssignment[]): void;
  /** Each walled Document's wall, as the core's search reads it (#3131). */
  documentWalls(): Record<string, DocumentWall>;
}) {
  const { db, now, settings, changed } = options;
  let revision = 0;
  const groups = () =>
    db
      .all<GroupRow>(
        `SELECT ${GROUP_COLUMNS} FROM library_groups WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE, id`,
      )
      .map(toGroup);
  const group = (id: unknown) => {
    if (typeof id !== "string") throw new InvalidInputError("A group id must be text.");
    const value = groups().find((item) => item.id === id);
    if (!value) throw new NotFoundError({ key: "error.folder.notFound" });
    return value;
  };
  /** A live Folder and every live Folder inside it, at any depth. */
  const subtree = (folderId: string): string[] =>
    db.all<{ id: string }>(SUBTREE, [folderId]).map((row) => row.id);
  /** A live Folder and the live Folders inside it up to the next wall, that Folder's own excluded. */
  const tree = (folderId: string): string[] =>
    db.all<{ id: string }>(TREE, [folderId]).map((row) => row.id);
  /** A deleted Folder and the Folders deleted with it, at any depth. */
  const deletedWith = (folderId: string, at: string): string[] =>
    db.all<{ id: string }>(DELETED_SUBTREE, [folderId, at, at]).map((row) => row.id);
  /**
   * Every live Folder's nearest walled Folder, or null, in one pass: kept until the Library
   * changes, so a search or a move over many Folders reads them once, not once per Folder.
   */
  let wallsCache: { revision: number; walls: Map<string, string | null> } | null = null;
  const wallsOf = (): ReadonlyMap<string, string | null> => {
    if (wallsCache?.revision === revision) return wallsCache.walls;
    const folders = groups();
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const walls = new Map<string, string | null>();
    const nearest = (id: string): string | null => {
      const known = walls.get(id);
      if (known !== undefined) return known;
      const chain: string[] = [];
      const seen = new Set<string>();
      let at: string | null = id;
      let wall: string | null = null;
      while (at !== null && !seen.has(at)) {
        const cached = walls.get(at);
        if (cached !== undefined) {
          wall = cached;
          break;
        }
        seen.add(at);
        const folder = byId.get(at);
        if (!folder) break;
        if (folder.keepInside) {
          wall = folder.id;
          break;
        }
        chain.push(at);
        at = folder.parentId;
      }
      for (const each of chain) walls.set(each, wall);
      walls.set(id, wall);
      return wall;
    };
    for (const folder of folders) nearest(folder.id);
    wallsCache = { revision, walls };
    return walls;
  };
  /**
   * The id of the Folder keeping its work inside it that a Folder is in, or is; null outside
   * every wall. `deleted`: a Folder in Recently deleted reads the walls around it as they were,
   * deleted Folders included.
   */
  const wallOf = (folderId: string, deleted = false): string | null => {
    if (!deleted) return wallsOf().get(folderId) ?? null;
    const byId = new Map(
      db
        .all<GroupRow>(`SELECT ${GROUP_COLUMNS} FROM library_groups`)
        .map((row) => [row.id, toGroup(row)]),
    );
    const seen = new Set<string>();
    let at: string | null = folderId;
    while (at !== null && !seen.has(at)) {
      seen.add(at);
      const folder = byId.get(at);
      if (!folder) return null;
      if (folder.keepInside) return folder.id;
      at = folder.parentId;
    }
    return null;
  };
  const { transcriptIdsIn, filedDocumentIdsOf, documentIdsIn } = filedDocuments(db, wallOf);
  const everyFiledDocumentIdsOf = (folderId: string): string[] => [
    ...db
      .all<{ document_id: string }>(
        "SELECT a.document_id FROM document_groups a JOIN library_groups g ON g.id = a.group_id JOIN documents d ON d.id = a.document_id WHERE g.id = ? AND g.deleted_at IS NULL AND a.deleted_at IS NULL AND d.deleted_at IS NULL",
        [folderId],
      )
      .map((row) => row.document_id),
    ...transcriptIdsIn(folderId),
  ];
  const document = (id: unknown) => {
    if (typeof id !== "string") throw new InvalidInputError("A Document id must be text.");
    const value = db.get<DocumentRow>(
      "SELECT id, name, kind, page_count, content_hash, status FROM documents WHERE id = ? AND deleted_at IS NULL",
      [id],
    );
    if (!value) throw new NotFoundError({ key: "error.document.gone" });
    return value;
  };
  const isTranscriptOfNote = (id: string): boolean =>
    db.get("SELECT 1 FROM documents WHERE id = ? AND meeting_mind_id IS NOT NULL", [id]) !==
    undefined;
  /** A Document the User may file; a Meeting's Transcript is never filed alone (#2528). */
  const fileable = (id: unknown) => {
    const doc = document(id);
    if (isTranscriptOfNote(doc.id)) {
      throw new InvalidInputError({ key: "error.transcript.withNote" });
    }
    return doc;
  };
  const assignment = (id: string) =>
    db.get<AssignmentRow>(
      "SELECT * FROM document_groups WHERE document_id = ? AND deleted_at IS NULL",
      [id],
    );
  /** The live Folder an assignment files its Document in, or null. */
  const liveFolderOf = (row: AssignmentRow | undefined): string | null => {
    const groupId = row?.group_id ?? null;
    const live =
      groupId !== null &&
      db.get("SELECT 1 FROM library_groups WHERE id = ? AND deleted_at IS NULL", [groupId]);
    return live ? groupId : null;
  };
  let wallsDirty = false;
  const noteWallFiling = (
    documentId: string,
    fromGroupId: string | null,
    toGroupId: string | null,
    fromSource?: "automatic" | "user",
    toSource?: "automatic" | "user",
  ) => {
    if (fromGroupId === toGroupId && fromSource === toSource) return;
    if (
      (fromGroupId !== null && wallOf(fromGroupId) !== null) ||
      (toGroupId !== null && wallOf(toGroupId) !== null) ||
      options.documentWalls()[documentId] !== undefined
    ) {
      wallsDirty = true;
    }
  };
  /**
   * Announces these Documents' assignments, as the snapshot lists them (those
   * of Documents still there), so a client changes only these.
   */
  const announce = (ids: readonly string[]) => {
    const changed = db
      .all<AssignmentRow>(
        "SELECT g.* FROM document_groups g JOIN documents d ON d.id = g.document_id WHERE g.deleted_at IS NULL AND d.deleted_at IS NULL AND g.document_id IN (SELECT value FROM json_each(?))",
        [JSON.stringify(ids)],
      )
      .map(assignmentOf);
    if (changed.length > 0) options.assigned(changed);
    if (wallsDirty) {
      wallsDirty = false;
      options.changed();
    }
  };
  const write = (
    doc: DocumentRow,
    groupId: string | null,
    source: "automatic" | "user",
    status: ClassificationStatus,
    model: ClassificationModel | null = null,
  ) => {
    const at = now();
    const existing = assignment(doc.id);
    noteWallFiling(doc.id, existing?.group_id ?? null, groupId, existing?.source, source);
    if (existing) {
      db.run(
        "UPDATE document_groups SET filed_at = CASE WHEN group_id IS ? THEN filed_at ELSE ? END, group_id = ?, source = ?, status = ?, content_hash = ?, request_id = ?, error_kind = NULL, error_message = NULL, error_wording = NULL, updated_at = ?, classification_model = ? WHERE document_id = ? AND deleted_at IS NULL",
        [
          groupId,
          at,
          groupId,
          source,
          status,
          doc.content_hash,
          randomUUID(),
          at,
          model ? JSON.stringify(model) : null,
          doc.id,
        ],
      );
    } else {
      db.run(
        "INSERT INTO document_groups (id, document_id, group_id, source, status, content_hash, request_id, created_at, updated_at, filed_at, classification_model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          randomUUID(),
          doc.id,
          groupId,
          source,
          status,
          doc.content_hash,
          randomUUID(),
          at,
          at,
          at,
          model ? JSON.stringify(model) : null,
        ],
      );
    }
  };

  /** A Document's change since its row was `before`, for Undo. */
  const changeSince = (id: string, before: AssignmentRow | undefined): AssignmentChange => {
    const after = assignment(id);
    return {
      documentId: id,
      before: { assignment: before ? assignmentFields(before) : null },
      after: { assignment: after ? assignmentFields(after) : null },
    };
  };

  /** Puts a Document's assignment back as a change found it, or removes it when it had none. */
  const restoreAssignmentRow = (
    doc: DocumentRow,
    target: Omit<DocumentGroupAssignment, "documentId"> | null,
  ) => {
    if (!target) {
      const existing = assignment(doc.id);
      noteWallFiling(doc.id, existing?.group_id ?? null, null, existing?.source, undefined);
      const at = now();
      db.run(
        "UPDATE document_groups SET deleted_at = ?, updated_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [at, at, doc.id],
      );
      return;
    }
    write(doc, target.groupId, target.source, target.status, target.model);
    if (target.filedAt !== undefined)
      db.run(
        "UPDATE document_groups SET filed_at = ? WHERE document_id = ? AND deleted_at IS NULL",
        [target.filedAt, doc.id],
      );
    if (target.error)
      db.run(
        "UPDATE document_groups SET error_kind = ?, error_message = ?, error_wording = ? WHERE document_id = ? AND deleted_at IS NULL",
        [
          target.error.kind,
          target.error.message,
          target.error.wording ? JSON.stringify(target.error.wording) : null,
          doc.id,
        ],
      );
  };
  /** A Folder's stored citation style; one this version doesn't know reads as none. */
  function citationStyleOf(id: string): CitationStyleId | null {
    const value = db.get<{ citation_style: string | null }>(
      "SELECT citation_style FROM library_groups WHERE id = ?",
      [id],
    )?.citation_style;
    return isCitationStyleId(value) ? value : null;
  }

  /**
   * Makes a Folder. `linking`: one a folder linked on disk makes (#3613), which the limit on
   * Folders never refuses, since the User asked for it by linking the folder.
   */
  function create(input: unknown, linking = false): LibraryGroup {
    const value = parseGroup(input, undefined, linking);
    const at = now();
    const id = randomUUID();
    db.run(
      `INSERT INTO library_groups (id, name, description, parent_id, counts_own_files, keep_inside, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        value.name,
        value.description,
        value.parentId ?? null,
        value.countsOwnFiles ? 1 : 0,
        value.keepInside ? 1 : 0,
        at,
        at,
      ],
    );
    revision++;
    changed();
    return group(id);
  }

  /** Binds a Folder to no folder on disk any more: it stays a Folder, with what is in it. */
  function unbind(groupId: string): void {
    db.run("UPDATE library_groups SET bound_folder_id = NULL, updated_at = ? WHERE id = ?", [
      now(),
      group(groupId).id,
    ]);
    revision++;
    changed();
  }

  function parseGroup(
    input: unknown,
    existing?: { id: string; parentId: string | null },
    overLimit = false,
  ) {
    if (!isRecord(input) || typeof input.name !== "string" || typeof input.description !== "string")
      throw new InvalidInputError({ key: "error.folder.nameAndDescription" });
    const name = input.name.trim();
    const description = input.description.trim();
    if (!name || name.length > 100 || description.length > 500)
      throw new InvalidInputError({ key: "error.folder.lengths" });
    if (existing === undefined && !overLimit && groups().length >= 100)
      throw new InvalidInputError({ key: "error.folder.limit" });
    const { countsOwnFiles, keepInside, parentId } = input;
    if (countsOwnFiles !== undefined && typeof countsOwnFiles !== "boolean")
      throw new InvalidInputError("countsOwnFiles must be true or false.");
    if (keepInside !== undefined && typeof keepInside !== "boolean")
      throw new InvalidInputError({ key: "error.folder.keepInside" });
    if (parentId !== undefined && parentId !== null && typeof parentId !== "string")
      throw new InvalidInputError({ key: "error.folder.parentId" });
    const inside = parentId === undefined ? (existing?.parentId ?? null) : parentId;
    if (inside !== null) {
      group(inside);
      if (
        existing !== undefined &&
        (inside === existing.id || subtree(existing.id).includes(inside))
      )
        throw new InvalidInputError({ key: "error.folder.insideItself" });
    }
    // A name is one a Folder in the same place has, not one any Folder has (#2425).
    const taken = groups().some(
      (item) => item.id !== existing?.id && item.parentId === inside && sameName(item.name, name),
    );
    if (taken) throw new InvalidInputError({ key: "error.folder.nameTaken" });
    return { name, description, countsOwnFiles, keepInside, parentId: inside };
  }

  return {
    documentIds: filedDocumentIdsOf,
    documentIdsIn,
    allDocumentIds: everyFiledDocumentIdsOf,
    subtree,
    deletedWith,
    wallOf,
    wallsOf,
    /** A live Folder and the live Folders inside it up to the next wall, that Folder's own excluded. */
    treeFolderIds: tree,
    treeDocumentIds(folderId: string): string[] {
      return [...new Set(tree(folderId).flatMap((id) => filedDocumentIdsOf(id)))];
    },
    allTreeDocumentIds(folderId: string): string[] {
      return [...new Set(tree(folderId).flatMap((id) => everyFiledDocumentIdsOf(id)))];
    },
    /** The live Folder a Document is filed in, or null for one in none, "Not in a Folder". */
    folderOfDocument: (documentId: string): string | null => liveFolderOf(assignment(documentId)),
    /**
     * Whether a Document has a filing of its own: a live Folder, or Not in a Folder as the User
     * chose it. A Document with none is filed in a bound Folder as it arrives (ADR-0030).
     */
    hasFiling(documentId: string): boolean {
      const row = assignment(documentId);
      return row !== undefined && (row.source === "user" || liveFolderOf(row) !== null);
    },
    /** The live Folder bound to the first of these folders on disk that has one (ADR-0030), or null. */
    boundTo(folderIds: readonly string[]): string | null {
      for (const folderId of folderIds) {
        const row = db.get<{ id: string }>(
          `SELECT id FROM library_groups WHERE bound_folder_id = ? AND deleted_at IS NULL
           ORDER BY created_at LIMIT 1`,
          [folderId],
        );
        if (row) return row.id;
      }
      return null;
    },
    /** Binds a Folder to a folder on disk, a Linked folder's own Folder or one inside it (ADR-0030). */
    bind(groupId: string, folderId: string): LibraryGroup {
      db.run("UPDATE library_groups SET bound_folder_id = ?, updated_at = ? WHERE id = ?", [
        folderId,
        now(),
        group(groupId).id,
      ]);
      revision++;
      changed();
      return group(groupId);
    },
    /**
     * Unbinds the Folders bound to a Linked folder's folders, its own (`ownFolderId`) included
     * though a scan may not have made its row, as it is unlinked (ADR-0030). Returns the live ones.
     */
    unbindLinkedFolder(linkedFolderId: string, ownFolderId: string): string[] {
      const bound = `(bound_folder_id = ? OR bound_folder_id IN
        (SELECT id FROM folders WHERE linked_folder_id = ?))`;
      const params = [ownFolderId, linkedFolderId];
      const live = db
        .all<{ id: string }>(
          `SELECT id FROM library_groups WHERE ${bound} AND deleted_at IS NULL`,
          params,
        )
        .map((row) => row.id);
      if (!db.get(`SELECT 1 FROM library_groups WHERE ${bound}`, params)) return live;
      // One in Recently deleted too: restored, it is bound to no folder that is gone.
      db.run(`UPDATE library_groups SET bound_folder_id = NULL, updated_at = ? WHERE ${bound}`, [
        now(),
        ...params,
      ]);
      revision++;
      changed();
      return live;
    },
    unbind,
    /**
     * The live Folders bound to a Linked folder's own folder (`ownFolderId`) or to a folder inside
     * it, each with that folder's path inside it ('' for its own).
     */
    boundToLinkedFolder(
      linkedFolderId: string,
      ownFolderId: string,
    ): { id: string; relativePath: string }[] {
      return db.all<{ id: string; relativePath: string }>(
        `SELECT g.id, CASE WHEN g.bound_folder_id = ? THEN '' ELSE f.relative_path END
           AS relativePath
         FROM library_groups g LEFT JOIN folders f ON f.id = g.bound_folder_id
         WHERE g.deleted_at IS NULL AND (g.bound_folder_id = ? OR f.linked_folder_id = ?)`,
        [ownFolderId, ownFolderId, linkedFolderId],
      );
    },
    /** Whether a live Folder holds nothing: no Folder, Note, Canvas, conversation or Document. */
    isEmpty(groupId: string): boolean {
      const id = group(groupId).id;
      return !db.get(
        `SELECT 1 FROM library_groups WHERE parent_id = ? AND deleted_at IS NULL
         UNION ALL SELECT 1 FROM minds WHERE folder_id = ? AND deleted_at IS NULL
         UNION ALL SELECT 1 FROM canvases WHERE folder_id = ? AND deleted_at IS NULL
         UNION ALL SELECT 1 FROM conversations WHERE folder_id = ? AND deleted_at IS NULL
         UNION ALL SELECT 1 FROM document_groups a JOIN documents d ON d.id = a.document_id
           WHERE a.group_id = ? AND a.deleted_at IS NULL AND d.deleted_at IS NULL
         LIMIT 1`,
        [id, id, id, id, id],
      );
    },
    /**
     * Takes an empty Folder away without passing through Recently deleted (#3613): it is deleted,
     * marked as taken away quietly so Recently deleted doesn't list it, and purged with the rest
     * after 30 days; only Undo (`restoreQuietly`) brings it back before then.
     */
    removeQuietly(groupId: string): void {
      const at = now();
      db.run(
        "UPDATE library_groups SET deleted_at = ?, deleted_quietly = 1, updated_at = ? WHERE id = ?",
        [at, at, group(groupId).id],
      );
      revision++;
      changed();
    },
    /** Brings back a Folder `removeQuietly` took away, unless it was purged since. Says whether. */
    restoreQuietly(groupId: string): boolean {
      const taken = `id = ? AND deleted_at IS NOT NULL AND deleted_quietly = 1 AND purged_at IS NULL`;
      if (!db.get(`SELECT 1 FROM library_groups WHERE ${taken}`, [groupId])) return false;
      db.run(
        `UPDATE library_groups SET deleted_at = NULL, deleted_quietly = 0, updated_at = ? WHERE ${taken}`,
        [now(), groupId],
      );
      revision++;
      changed();
      return true;
    },
    /**
     * The live Documents in no live Folder now, the Library's "Not in a Folder": a Linked
     * folder's Documents are in none until they are filed, and a Meeting's Transcript is where
     * its Note is (#2528).
     */
    unfiledDocumentIds(): string[] {
      return db
        .all<{ id: string }>(
          `SELECT d.id FROM documents d WHERE d.deleted_at IS NULL AND NOT EXISTS (
             SELECT 1 FROM document_groups a JOIN library_groups g ON g.id = a.group_id
             WHERE a.document_id = d.id AND a.deleted_at IS NULL AND g.deleted_at IS NULL)
           AND (d.meeting_mind_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM minds n JOIN library_groups g ON g.id = n.folder_id
             WHERE n.id = d.meeting_mind_id AND g.deleted_at IS NULL))`,
        )
        .map((row) => row.id);
    },
    snapshot(): LibrarySnapshot {
      const assignments = db
        .all<AssignmentRow>(
          "SELECT g.* FROM document_groups g JOIN documents d ON d.id = g.document_id WHERE g.deleted_at IS NULL AND d.deleted_at IS NULL",
        )
        .map(assignmentOf);
      const deletedGroups = db
        .all<GroupRow>(
          `SELECT ${GROUP_COLUMNS} FROM library_groups WHERE deleted_at IS NOT NULL ORDER BY name COLLATE NOCASE, id`,
        )
        .map(toGroup);
      return {
        groups: groups(),
        deletedGroups,
        assignments,
        documentWalls: options.documentWalls(),
      };
    },
    /** A live Folder, or NotFoundError. */
    folder: group,
    /** The live Folders, by name. */
    folders: groups,
    /**
     * Puts these Documents in a Folder (or in none) as the User's choice, as
     * `assign` does for one, all or none, and returns where each was. It says
     * nothing yet: the caller calls `moved` once what it is part of is saved.
     */
    move(ids: readonly string[], groupId: string | null): MovedDocument[] {
      if (groupId !== null) group(groupId);
      const docs = ids.map(fileable);
      return db.transaction(() =>
        docs.map((doc) => {
          const before = assignment(doc.id);
          write(doc, groupId, "user", "classified");
          return {
            id: doc.id,
            from: before?.group_id ?? null,
            change: changeSince(doc.id, before),
          };
        }),
      );
    },
    /** Says that these Documents moved (`move`): one "library.assignments". */
    moved(ids: readonly string[]) {
      if (ids.length > 0) announce(ids);
    },
    create,
    update(id: unknown, input: unknown) {
      const existing = group(id);
      const value = parseGroup(input, existing);
      const counts = value.countsOwnFiles ?? existing.countsOwnFiles;
      const keepInside = value.keepInside ?? existing.keepInside;
      const parentId = value.parentId === undefined ? existing.parentId : value.parentId;
      db.run(
        `UPDATE library_groups SET name = ?, description = ?, parent_id = ?, counts_own_files = ?, keep_inside = ?, updated_at = ?
         WHERE id = ?`,
        [
          value.name,
          value.description,
          parentId,
          counts ? 1 : 0,
          keepInside ? 1 : 0,
          now(),
          existing.id,
        ],
      );
      revision++;
      changed();
      return group(existing.id);
    },
    /**
     * Moves Folders in one step: each to its new parent (null: the top level). A Folder moved
     * with one of its own Folders stays where it is, so the tree keeps its shape; one already
     * there, or gone since, is left. Nothing changes when any move is refused.
     */
    moveGroups(moves: readonly { id: string; parentId: string | null }[]): string[] {
      const wanted = [...new Map(moves.map((move) => [move.id, move])).values()];
      if (wanted.length === 0) return [];
      const live = new Map(groups().map((folder) => [folder.id, folder]));
      const changing = wanted.filter((move) => {
        const folder = live.get(move.id);
        return folder !== undefined && folder.parentId !== move.parentId;
      });
      // A Folder moving with one of its own Folders goes with it; one listed beside a Folder that
      // stays where it is moves as it asks.
      const moving = changing.filter(
        (move) =>
          !changing.some((other) => other.id !== move.id && subtree(other.id).includes(move.id)),
      );
      for (const move of moving) if (move.parentId !== null) group(move.parentId);
      // The Folders as they will be, to catch a loop formed by the moves together: X into Y while
      // Y comes into X leaves both in no tree at all.
      const parentAfter = new Map([...live].map(([id, folder]) => [id, folder.parentId]));
      for (const move of moving) parentAfter.set(move.id, move.parentId);
      for (const id of parentAfter.keys()) {
        const seen = new Set<string>();
        let at: string | null | undefined = id;
        while (at !== null && at !== undefined && !seen.has(at)) {
          seen.add(at);
          at = parentAfter.get(at) ?? null;
        }
        if (at !== null && at !== undefined)
          throw new InvalidInputError({ key: "error.folder.insideItself" });
      }
      const changes = moving;
      if (changes.length === 0) return [];
      // Two Folders with one name may not become siblings by a move (#2425).
      const named = new Map<string, string>();
      for (const folder of live.values()) {
        const parent = parentAfter.get(folder.id) ?? null;
        const key = `${parent ?? ""}\u0000${folder.name.toLowerCase()}`;
        if (named.has(key)) throw new InvalidInputError({ key: "error.folder.nameTaken" });
        named.set(key, folder.id);
      }
      db.transaction(() => {
        const at = now();
        for (const change of changes)
          db.run(
            "UPDATE library_groups SET parent_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
            [change.parentId, at, change.id],
          );
      });
      revision++;
      changed();
      return changes.map((change) => change.id);
    },
    /** The citation style new Minds in a live Folder start in (#289); null if none was chosen. */
    citationStyle(id: string): CitationStyleId | null {
      return citationStyleOf(group(id).id);
    },
    /** Sets the style new Minds in a live Folder start in; null: none, so they are Numbered. */
    setCitationStyle(id: string, style: CitationStyleId | null): void {
      const existing = group(id);
      if (citationStyleOf(existing.id) === style) return;
      db.run("UPDATE library_groups SET citation_style = ?, updated_at = ? WHERE id = ?", [
        style,
        now(),
        existing.id,
      ]);
      revision++;
      changed();
    },
    /**
     * Deletes a Folder and the Folders inside it: their Documents go to Not in a Folder, as the
     * Minds, conversations and Canvases the caller took out of them did, and all are recorded
     * folder by folder so that restoring it puts them back. `at`: when Undo of a Restore deletes it
     * again.
     */
    delete(
      id: unknown,
      taken: {
        minds?: Readonly<Record<string, readonly string[]>>;
        conversations?: Readonly<Record<string, readonly string[]>>;
        canvases?: Readonly<Record<string, readonly string[]>>;
      } = {},
      at: string = now(),
    ): Pick<FolderDeletion, "assignments"> {
      const existing = group(id);
      const folders = subtree(existing.id);
      // The record is dated when it is written, not at `at`: Undo of a Restore deletes a Folder
      // at its old time after an item was deleted at the Undo's own, and the item still reads the
      // Folder it was in (#2274).
      const written = now();
      const record = (
        folderId: string,
        kind: "document" | "mind" | "conversation" | "canvas",
        itemId: string,
      ) =>
        db.run(
          `INSERT INTO deleted_folder_items
             (id, folder_id, item_kind, item_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [randomUUID(), folderId, kind, itemId, written, written],
        );
      const assignments = db.transaction(() => {
        const rows = db.all<AssignmentRow & { live: number }>(
          `SELECT g.*, d.deleted_at IS NULL AS live FROM document_groups g
           JOIN documents d ON d.id = g.document_id
           WHERE g.group_id IN (SELECT value FROM json_each(?)) AND g.deleted_at IS NULL
           ORDER BY g.rowid`,
          [JSON.stringify(folders)],
        );
        db.run(
          "UPDATE library_groups SET deleted_at = ?, updated_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL",
          [at, at, JSON.stringify(folders)],
        );
        for (const row of rows) {
          if (row.group_id !== null) record(row.group_id, "document", row.document_id);
        }
        for (const [folderId, ids] of Object.entries(taken.minds ?? {})) {
          for (const mindId of ids) record(folderId, "mind", mindId);
        }
        for (const [folderId, ids] of Object.entries(taken.conversations ?? {})) {
          for (const conversationId of ids) record(folderId, "conversation", conversationId);
        }
        for (const [folderId, ids] of Object.entries(taken.canvases ?? {})) {
          for (const canvasId of ids) record(folderId, "canvas", canvasId);
        }
        db.run(
          "UPDATE document_groups SET group_id = NULL, updated_at = ? WHERE group_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL",
          [at, JSON.stringify(folders)],
        );
        return rows.filter((row) => row.live).map((row) => assignmentOf(row));
      });
      revision++;
      changed();
      return { assignments };
    },
    /**
     * Brings back a deleted Folder, the Folders deleted with it and the Documents its deletion
     * took out that are in no Folder now. Returns each restored Folder's Minds, conversations and
     * Canvases, for the caller to put back. Throws if a name is taken or the Library is full. Run
     * in the caller's transaction, then `restored`.
     */
    restore(id: string): {
      folders: string[];
      minds: { folderId: string; ids: string[] }[];
      conversations: { folderId: string; ids: string[] }[];
      canvases: { folderId: string; ids: string[] }[];
      /** Folders put at the top level, the Folder they were in still deleted. */
      toTopLevel: string[];
    } {
      const row = db.get<{ name: string; deleted_at: string | null }>(
        "SELECT name, deleted_at FROM library_groups WHERE id = ?",
        [id],
      );
      if (!row) throw new NotFoundError({ key: "error.folder.notFound" });
      const folders = row.deleted_at === null ? [id] : deletedWith(id, row.deleted_at);
      const live = groups();
      const liveIds = new Set(live.map((folder) => folder.id));
      const returning = db.all<{ id: string; name: string; parent_id: string | null }>(
        "SELECT id, name, parent_id FROM library_groups WHERE id IN (SELECT value FROM json_each(?))",
        [JSON.stringify(folders)],
      );
      const returningIds = new Set(returning.map((folder) => folder.id));
      // The place each comes back to: its parent's, unless that Folder stays deleted and it goes
      // to the top level; a name is free when no Folder in that place has it (#2425).
      const placeOf = (parentId: string | null) =>
        parentId !== null && (liveIds.has(parentId) || returningIds.has(parentId))
          ? parentId
          : null;
      const named = new Map<string, string>();
      for (const folder of live)
        named.set(`${folder.parentId ?? ""}\u0000${folder.name.toLowerCase()}`, folder.id);
      for (const folder of returning) {
        const key = `${placeOf(folder.parent_id) ?? ""}\u0000${folder.name.toLowerCase()}`;
        if (named.has(key))
          throw new InvalidInputError({
            key: "error.restore.folderNameTaken",
            values: { name: folder.name },
          });
        named.set(key, folder.id);
      }
      if (live.length + folders.length > 100)
        throw new InvalidInputError({ key: "error.restore.folderLimit" });
      const at = now();
      const list = JSON.stringify(folders);
      db.run(
        "UPDATE library_groups SET deleted_at = NULL, updated_at = ? WHERE id IN (SELECT value FROM json_each(?))",
        [at, list],
      );
      // A Folder restored without the Folder it was in (still deleted) goes to the top level,
      // rather than point at a Folder that isn't there and come back inside it later.
      const orphaned = `id IN (SELECT value FROM json_each(?))
           AND parent_id IS NOT NULL
           AND parent_id NOT IN (SELECT id FROM library_groups WHERE deleted_at IS NULL)`;
      const toTopLevel = db
        .all<{ id: string }>(`SELECT id FROM library_groups WHERE ${orphaned}`, [list])
        .map((folder) => folder.id);
      db.run(`UPDATE library_groups SET parent_id = NULL, updated_at = ? WHERE ${orphaned}`, [
        at,
        list,
      ]);
      db.run(
        `UPDATE document_groups SET group_id = item.folder_id, updated_at = ?
         FROM deleted_folder_items item
         WHERE item.folder_id IN (SELECT value FROM json_each(?))
           AND item.item_kind = 'document' AND item.deleted_at IS NULL AND item.suggested = 0
           AND item.item_id = document_groups.document_id
           AND document_groups.deleted_at IS NULL AND document_groups.group_id IS NULL`,
        [at, list],
      );
      const taken = (kind: "mind" | "conversation" | "canvas") => {
        const byFolder = new Map<string, string[]>();
        for (const row of db.all<{ folder_id: string; item_id: string }>(
          "SELECT folder_id, item_id FROM deleted_folder_items WHERE folder_id IN (SELECT value FROM json_each(?)) AND item_kind = ? AND deleted_at IS NULL",
          [list, kind],
        )) {
          byFolder.set(row.folder_id, [...(byFolder.get(row.folder_id) ?? []), row.item_id]);
        }
        return [...byFolder].map(([folderId, ids]) => ({ folderId, ids }));
      };
      const items = {
        folders,
        minds: taken("mind"),
        conversations: taken("conversation"),
        canvases: taken("canvas"),
        toTopLevel,
      };
      db.run(
        "UPDATE deleted_folder_items SET deleted_at = ?, updated_at = ? WHERE folder_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL",
        [at, at, list],
      );
      return items;
    },
    /** Folders came back (`restore`): the Library is read again. */
    restored() {
      revision++;
      changed();
    },
    /** Says these Documents' assignments changed, e.g. once they are restored. */
    announce,
    addStarters(input: unknown) {
      if (!Array.isArray(input) || !input.every((key) => libraryPresetKeys.includes(key)))
        throw new InvalidInputError("Choose valid starter groups.");
      const language = settings.get().language;
      // Validate the complete input before changing anything; repeated selections are harmless.
      db.transaction(() => {
        for (const key of new Set(input as (typeof libraryPresetKeys)[number][])) {
          const name = translate(language, `library.preset.${key}`);
          if (!groups().some((item) => sameName(item.name, name)))
            create({ name, description: translate(language, `library.preset.${key}.description`) });
        }
      });
    },
    assign(id: unknown, groupId: unknown): AssignmentChange {
      const doc = fileable(id);
      if (groupId !== null) group(groupId);
      const before = assignment(doc.id);
      write(doc, groupId as string | null, "user", "classified");
      announce([doc.id]);
      return changeSince(doc.id, before);
    },
    /** See `CoreApi.restoreAssignment`. */
    restoreAssignment(id: unknown, beforeInput: unknown, afterInput: unknown) {
      const target = parseAssignmentState(beforeInput);
      const after = parseAssignmentState(afterInput);
      let doc: DocumentRow;
      try {
        doc = fileable(id);
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
        throw new NotFoundError({ key: "error.restore.documentGone" });
      }
      if (target.assignment?.groupId) {
        const name = db.get<{ name: string }>(
          "SELECT name FROM library_groups WHERE id = ? AND deleted_at IS NOT NULL",
          [target.assignment.groupId],
        )?.name;
        if (name !== undefined)
          throw new NotFoundError({ key: "error.restore.folderGone", values: { name } });
        group(target.assignment.groupId);
      }
      const current = assignment(doc.id);
      const currentAssignment = current ? assignmentFields(current) : null;
      // It goes back only while it is still as the change left it: a move since is later work,
      // and it wins (#1928).
      if (!sameAssignment(currentAssignment, after.assignment)) return null;
      restoreAssignmentRow(doc, target.assignment);
      const restored = assignment(doc.id);
      const restoredAssignment = restored ? assignmentFields(restored) : null;
      if (sameAssignment(currentAssignment, restoredAssignment)) return null;
      // A Document that had no assignment goes back to none: no event can say so, the snapshot does.
      if (!restoredAssignment) {
        revision++;
        options.changed();
      }
      announce([doc.id]);
      return {
        documentId: doc.id,
        before: { assignment: currentAssignment },
        after: { assignment: restoredAssignment },
      };
    },
    target(input: unknown): string | null {
      if (input === undefined || input === null) return null;
      if (!isRecord(input)) throw new InvalidInputError("Choose where to add the Documents.");
      return input.groupId === undefined || input.groupId === null ? null : group(input.groupId).id;
    },
    /**
     * Files a Document in a live Folder as the User's choice. Returns the change, null for a
     * Folder that isn't live.
     */
    file(id: string, groupId: string): AssignmentChange | null {
      if (!groups().some((item) => item.id === groupId)) return null;
      const doc = fileable(id);
      const before = assignment(doc.id);
      write(doc, groupId, "user", "classified");
      announce([id]);
      return changeSince(doc.id, before);
    },
    /**
     * Takes back what a bound Folder filed as it is taken back itself (ADR-0030): each Document
     * filed in it as the User's that `ofItsFolder` says is in its folder on disk goes back as
     * `filed` (the changes that filed it) found it, or to no filing, as one filed as it arrived.
     * Returns those it put back.
     */
    unfileBound(
      groupId: string,
      filed: unknown,
      ofItsFolder: (documentId: string) => boolean,
    ): string[] {
      const changes = new Map(parseFiled(filed).map((each) => [each.documentId, each]));
      const back = db.transaction(() =>
        everyFiledDocumentIdsOf(group(groupId).id).filter((id) => {
          const row = assignment(id);
          if (row?.group_id !== groupId || row.source !== "user" || !ofItsFolder(id)) return false;
          const change = changes.get(id);
          // A filing the User made since, even back into this Folder, is later work, and it wins
          // (#1928): only where and when it was filed are compared.
          const made = change?.after?.assignment;
          if (made && (assignmentFields(row).filedAt ?? null) !== (made.filedAt ?? null))
            return false;
          restoreAssignmentRow(document(id), change?.before.assignment ?? null);
          return true;
        }),
      );
      if (back.length === 0) return back;
      // One put back to no filing has no row to announce: the snapshot says so.
      revision++;
      changed();
      announce(back);
      return back;
    },
  };
}

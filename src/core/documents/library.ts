/**
 * The User's library on disk (ADR-0010): Linked folders, and the files of
 * every Document, indexed where they are. This module keeps the index in step
 * with the disk, and only ever reads the User's files: it never writes,
 * renames or deletes anything in a Linked folder or next to a single file.
 *
 * It works in passes, one at a time. A pass looks at some paths (a whole
 * Linked folder at start-up, after a watcher error, or when linked; the paths
 * a watcher reported; a single file being opened) and compares what is on
 * disk with the Documents indexed there:
 * - a known file is read again only when its size or modified time changed,
 *   and then hashed with SHA-256: the same hash only updates what was seen; a
 *   new one is a new version, processed again;
 * - a new file is hashed: if a Document with that hash lost its file (missing
 *   since, gone in this pass, or a copy left in the data folder by the old
 *   layout), it is that Document, moved, keeping its id, Tags and Citations.
 *   Failing that, it may be one whose file went, moved and edited
 *   (`editedDocument`): a new version of it. Otherwise it is a new Document.
 *   New files are indexed newest first, and those modified at the same moment
 *   in the order of their paths;
 * - a known file that is gone makes its Document missing, or unavailable if
 *   what it was in can't be reached (an unplugged drive).
 *
 * Cloud placeholders (online-only files) are counted, never read, unless the
 * User asks to download them: reading one would download it.
 *
 * Files added on their own are watched too, by the folder they are in
 * (without its subfolders): a change is read as a new version, a deleted
 * file goes missing, and a file moved or renamed into a folder watched so is
 * followed by its content. Nothing else in such a folder is added.
 *
 * A Document is known by where its file belongs, the same on every computer
 * (ADR-0020): its Linked folder and its path inside it, its path inside the
 * data folder, or, for a file added on its own, nothing but its id. Its `path`
 * is where that is on this computer: a Linked folder found somewhere else
 * (`locate`) takes its Documents with it.
 */
import { randomUUID } from "node:crypto";
import { realpathSync, type Stats } from "node:fs";
import { realpath, rm } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { nameOnOneLine } from "../../shared/documentNames";
import type {
  DocumentKind,
  LinkedFolder,
  LinkedFolderPreview,
  LinkedFolderStatus,
  SkippedFile,
  UnsupportedFile,
} from "../api";
import { InvalidInputError, NotFoundError } from "../errors";
import { folderIdFor } from "../folders";
import { isRefusedWrite } from "../refusedWrites";
import { insertDocumentRow, processFreshInBatches, repeatedNames, topmost } from "./batchFound";
import { type BlockedWhy, blockedWhy, createBlockedFiles, openRefusal } from "./blockedFiles";
import { createFilePlaces, onlyVaultDiffers, type VaultChange } from "./filePlaces";
import {
  createIgnore,
  type FileIdentity,
  type FoundFile,
  fileIdentity,
  hashFile,
  isFolder,
  isGone,
  isInside,
  isLegacyCopy,
  isOnlineOnly,
  kindOf,
  nameAt,
  nameFromPath,
  parentOf,
  pathIn,
  relativePath,
  statFile,
  unknownKindReason,
} from "./files";
import { createFolderAccess } from "./folderAccess";
import { createFolderReach, holdsAny } from "./folderReach";
import { vaultRootAbove, walk } from "./folderWalk";
import {
  entryAt,
  FORGET_FILE_IDENTITY,
  fileMetadataChanged,
  fileTimeMoved,
  goneWithName,
  IDENTITY_COLUMNS,
  identityValues,
  isRacilyClean,
  isRecoveredFromFailure,
  type PassRequest,
  PLACE_COLUMNS,
  placeDiffers,
  placeValues,
  queryDocumentsUnder,
  savedAgain,
  suggestLayout,
} from "./libraryHelpers";
import { FILE_COLUMNS, type FileExchange, type FileRow, type LibraryOptions } from "./libraryTypes";
import { createLibraryWatchers, createUnreadableLogger } from "./libraryWatchers";
import { createLinkedAgain } from "./linkedAgain";
import { walkLinkedFolderParts } from "./linkedFolderWalk";
import { createPassQueue } from "./passQueue";
import { createProgressThrottle, hasPendingInLinkedFolder } from "./progressThrottle";

export { FORGET_FILE_IDENTITY, IDENTITY_COLUMNS, identityValues };

interface LinkedFolderRow {
  id: string;
  path: string;
  layout: string | null;
  paused: number;
  ignore_patterns: string;
  created_at: string;
  updated_at: string;
}

const FOLDER_COLUMNS = "id, path, layout, paused, ignore_patterns, created_at, updated_at";

/** Statuses of a Document once processing has finished with it. */
const PROCESSED = "('ready', 'no-text', 'failed')";

export { suggestLayout };

/** How often Linked folders' progress reaches the UI, at most. */
const PROGRESS_INTERVAL_MS = 250;

/** A file found on disk, with the Linked folder it is in. */
interface Found extends FoundFile {
  owner: LinkedFolderRow | null;
}

/** A Linked folder's id, as the API takes it. */
function parseLinkedFolderId(idInput: unknown): string {
  if (typeof idInput !== "string" || idInput === "") {
    throw new InvalidInputError("A Linked folder id is required.");
  }
  return idInput;
}

export function createLibrary(options: LibraryOptions) {
  const { db, now, folders, hooks } = options;
  /** The data folder as given, then with links resolved, as the files added from it are. */
  // `.native`, as `realpath` on an added file: on Windows only it gives a short 8.3 name its long one.
  const dataFolders = [...new Set([options.dataDir, realpathSync.native(options.dataDir)])];
  const realDataFolder = dataFolders.at(-1) ?? options.dataDir;

  /** The app's own folders: the data folder, and those outside it where its own AI works (#3959). */
  let appsFolders: readonly string[] = dataFolders;
  /** Asked again at each scan and link: the folder its own AI works in may be found after the start (#3985). */
  const readAppsFolders = () => {
    appsFolders = [...dataFolders, ...options.ownFolders()];
  };
  readAppsFolders();
  /** Whether `path` is one of the app's own folders or somewhere inside one (#3505, #3566). */
  const inAppsFolder = (path: string): boolean =>
    appsFolders.some((folder) => isInside(folder, path));

  /** A path's place inside the data folder ("/" between names), or null if it isn't in it. */
  const insideDataFolder = (path: string): string | null => {
    const folder = dataFolders.find((each) => path !== each && isInside(each, path));
    return folder === undefined ? null : relativePath(folder, path);
  };

  // The files IncarnaMind keeps are wherever the data folder is now, also when it moved
  // or was copied to another computer. Files added on their own from inside it (the old
  // layout's copies, saved text) are such files. Derived on each computer, like `path`,
  // so updated_at is left alone.
  db.transaction(() => {
    for (const row of db.all<{
      id: string;
      path: string | null;
      source_kind: string;
      relative_path: string | null;
    }>(
      `SELECT id, path, source_kind, relative_path FROM documents
       WHERE linked_folder_id IS NULL AND source_kind IN ('data-folder', 'file')`,
    )) {
      if (row.source_kind === "data-folder" && row.relative_path !== null) {
        const relative = row.relative_path;
        if (!dataFolders.some((folder) => pathIn(folder, relative) === row.path)) {
          db.run(`UPDATE documents SET path = ?, ${FORGET_FILE_IDENTITY} WHERE id = ?`, [
            pathIn(realDataFolder, relative),
            row.id,
          ]);
        }
        continue;
      }
      const relative = row.path === null ? null : insideDataFolder(row.path);
      if (row.source_kind === "file" && relative !== null) {
        db.run("UPDATE documents SET source_kind = 'data-folder', relative_path = ? WHERE id = ?", [
          relative,
          row.id,
        ]);
      }
    }
  });

  const statuses = new Map<string, Exclude<LinkedFolderStatus, "paused">>();
  /** Each Linked folder's cloud placeholders: path to size. */
  const onlineOnly = new Map<string, Map<string, number>>();
  /** Each Linked folder's files in a format not read (#740): their absolute paths. */
  const unsupported = new Map<string, Set<string>>();
  /** Linked folders whose placeholders the User asked to download: read in their next whole pass. */
  const downloading = new Set<string>();
  /** Files found but not yet added in the pass under way, per Linked folder: counted in its progress. */
  const pendingNew = new Map<string, number>();
  /** New files that couldn't be read: tried again later. */
  const unreadable = new Set<string>();
  const blocked = createBlockedFiles((path) => request({ paths: [path] }));
  /** Paths reported changed that the pass under way hasn't compared yet. */
  let looking = new Set<string>();
  /** Documents found missing in the pass under way, and in the one before: see `editedDocument`. */
  let missingNow = new Set<string>();
  let missingBefore = new Set<string>();
  let closed = false;

  // --- Linked folder rows -------------------------------------------------

  const baselineScanned = (id: string) =>
    db.get<{ id: string }>(
      "SELECT id FROM linked_folder_baselines WHERE linked_folder_id = ? AND deleted_at IS NULL",
      [id],
    ) !== undefined;
  const liveFolders = () =>
    db.all<LinkedFolderRow>(
      `SELECT ${FOLDER_COLUMNS} FROM linked_folders WHERE deleted_at IS NULL ORDER BY path`,
    );

  const folderRow = (id: string) =>
    db.get<LinkedFolderRow>(
      `SELECT ${FOLDER_COLUMNS} FROM linked_folders WHERE id = ? AND deleted_at IS NULL`,
      [id],
    );

  const ignoreOf = (row: LinkedFolderRow) => {
    let patterns: unknown;
    try {
      patterns = JSON.parse(row.ignore_patterns);
    } catch {
      patterns = [];
    }
    return createIgnore(
      Array.isArray(patterns) ? patterns.filter((each) => typeof each === "string") : [],
    );
  };

  /** Whether `row` covers `path`: a User Linked folder outside the data folder skips it (#3566). */
  const ownsPath = (row: LinkedFolderRow, path: string): boolean =>
    isInside(row.path, path) && (inAppsFolder(row.path) || !inAppsFolder(path));

  /** The live Linked folder a path is in (the innermost, though they never nest), or undefined. */
  const ownerOf = (path: string, rows = liveFolders()) =>
    rows.filter((row) => ownsPath(row, path)).sort((a, b) => b.path.length - a.path.length)[0];

  const statusOf = (row: LinkedFolderRow): LinkedFolderStatus =>
    row.paused ? "paused" : (statuses.get(row.id) ?? "scanning");

  function toLinkedFolder(row: LinkedFolderRow): LinkedFolder {
    const counts = db.get<{ files: number; indexed: number | null }>(
      `SELECT count(*) AS files, sum(status IN ${PROCESSED}) AS indexed FROM documents
       WHERE linked_folder_id = ? AND deleted_at IS NULL AND file_status <> 'missing'`,
      [row.id],
    );
    const placeholders = onlineOnly.get(row.id) ?? new Map<string, number>();
    let bytes = 0;
    for (const size of placeholders.values()) bytes += size;
    return {
      id: row.id,
      path: row.path,
      folderId: folderIdFor(row.id, ""),
      status: statusOf(row),
      ...access.of(row.id, row.path),
      ...reach.of(row.id),
      layout: row.layout === "flat" ? "flat" : "tree",
      progress: {
        files: (counts?.files ?? 0) + (pendingNew.get(row.id) ?? 0),
        indexed: counts?.indexed ?? 0,
      },
      onlineOnly: { files: placeholders.size, bytes, downloading: downloading.has(row.id) },
      unsupportedFiles: unsupported.get(row.id)?.size ?? 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  const list = (): LinkedFolder[] => liveFolders().map(toLinkedFolder);

  const announceFolders = () => {
    if (!closed) hooks.linkedFoldersChanged(list());
  };

  /** Progress reaches the UI at most every PROGRESS_INTERVAL_MS, flushing immediately on completion. */
  const progress = createProgressThrottle(announceFolders, PROGRESS_INTERVAL_MS);

  const setStatus = (id: string, status: Exclude<LinkedFolderStatus, "paused">) => {
    if (statuses.get(id) === status) return;
    statuses.set(id, status);
    announceFolders();
  };

  // --- Passes, one at a time ------------------------------------------------

  let chain: Promise<unknown> = Promise.resolve();
  /** Runs `task` after every task queued before it. */
  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  }

  /** Work queued or under way; `idle()` waits for none. */
  let outstanding = 0;
  let idleWaiters: (() => void)[] = [];
  const begin = () => {
    outstanding++;
  };
  const end = () => {
    outstanding--;
    if (outstanding > 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };
  const idle = () =>
    outstanding === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => idleWaiters.push(resolve));

  /** Whether a pass is under way: a long one (a big folder linked) shouldn't hold up opening a file. */
  let passRunning = false;
  async function runTracked(taken: PassRequest): Promise<void> {
    passRunning = true;
    looking = new Set(taken.paths);
    try {
      await runPass(taken);
    } finally {
      passRunning = false;
      looking = new Set();
    }
  }

  const passes = createPassQueue({
    run: (taken) => exclusive(() => runTracked(taken)),
    begin,
    end,
    reportError: hooks.reportError,
    retryMs: options.retryMs,
  });
  const { request } = passes;

  /** A new file that couldn't be read, and one that could after all. */
  const notRead = (path: string, error: unknown) => {
    unreadable.add(path);
    blocked.note(path, blockedWhy(error), false);
  };
  const nowRead = (path: string) => {
    unreadable.delete(path);
    blocked.clear(path);
  };

  /** The file at a path, from its metadata only. */
  const foundAt = async (
    path: string,
    kind: DocumentKind,
    info: Stats,
    owner: LinkedFolderRow | null,
    vaultRoot: string | null = null,
  ): Promise<Found> => {
    const onlineOnly = await isOnlineOnly(options, path, info);
    return { path, kind, size: info.size, mtimeMs: info.mtimeMs, onlineOnly, owner, vaultRoot };
  };

  // --- Watching -------------------------------------------------------------

  const unreadableLog = createUnreadableLogger();
  const access = createFolderAccess();
  const reach = createFolderReach({ db, now });
  const folderWatchers = createLibraryWatchers({
    db,
    dataDir: options.dataDir,
    watch: options.watch,
    readsTimedByWriter: options.readsTimedByWriter,
    isClosed: () => closed,
    folderRow,
    liveFolders,
    unavailableFolderIds: () =>
      liveFolders()
        .filter((row) => !row.paused && statuses.get(row.id) === "unavailable")
        .map((row) => row.id),
    ignoreOf,
    ownsPath,
    ownerOf,
    inAppsFolder,
    onUnreadable: unreadableLog.log,
    onReadable: unreadableLog.clear,
    request,
  });
  const startWatcher = folderWatchers.start;
  const stopWatcher = folderWatchers.stop;
  const watchSingles = folderWatchers.watchSingles;

  // --- Documents --------------------------------------------------------------

  const documentAt = (path: string) =>
    db.get<FileRow>(`SELECT ${FILE_COLUMNS} FROM documents WHERE path = ? AND deleted_at IS NULL`, [
      path,
    ]);

  const documentById = (id: string) =>
    db.get<FileRow>(`SELECT ${FILE_COLUMNS} FROM documents WHERE id = ? AND deleted_at IS NULL`, [
      id,
    ]);

  /** The live copy in the data folder of the file an outside agent handed over from `path`. */
  const handedCopyAt = (path: string): FileRow | undefined => {
    const id = hooks.handedCopyAt(path);
    const row = id === null ? undefined : documentById(id);
    return row?.linked_folder_id === null && insideDataFolder(row.path) !== null ? row : undefined;
  };

  /** Which file is at a path on this computer's disks now, or null if it can't be told. */
  const identify = (path: string): Promise<FileIdentity | null> =>
    options.stat(path).then(fileIdentity, () => null);

  /** The live Documents at `path` or inside it. */
  const documentsUnder = (path: string) => queryDocumentsUnder<FileRow>(db, FILE_COLUMNS, path);

  const { placeOf, writePlace, movePlace, writeVaults } = createFilePlaces({
    db,
    insideDataFolder,
    vaultsChanged: hooks.vaultsChanged,
    isClosed: () => closed,
  });

  const linkedAgain = createLinkedAgain({ db, now });

  /** The User removed the Document at this path from this Linked folder: its file stays out, wherever the folder is. */
  const removedByUser = (path: string, owner: LinkedFolderRow) => linkedAgain.keepsOut(owner, path);

  /** The owner may have been removed, paused or relocated since the pass began: then its files are left alone. */
  const ownerStillActive = (owner: LinkedFolderRow | null) => {
    if (!owner) return true;
    const current = folderRow(owner.id);
    return current !== undefined && !current.paused && current.path === owner.path;
  };

  type StoredFile = { id: string; linkedFolderId: string | null };

  /** Records what changed about a Document; the pass pushes it once at the end. */
  interface Changes {
    announced: Set<string>;
    moved: Set<string>;
    folders: Set<string>;
    vaults: VaultChange[];
    added?: (documentId: string) => void;
    /** Documents back with their Linked folder, not announced yet. */
    back: string[];
    /** Runs a write. A pass is made again when one is refused: only the User's own wait for long. */
    write: <T>(run: () => T) => T;
    /** Told of a file that couldn't be queued again, instead of ending the look at it. */
    notQueued?: (path: string) => void;
  }

  const noChanges = (added?: Changes["added"]): Changes => ({
    announced: new Set(),
    moved: new Set(),
    folders: new Set(),
    vaults: [],
    back: [],
    write: (run) => run(),
    ...(added && { added }),
  });

  /** Never waited for, in a pass or beside one: the file can be opened though it isn't read yet. */
  function stillQueued(row: FileRow, changes: Changes, contentHash?: string): void {
    try {
      db.background(() => hooks.stillQueued(row.id, contentHash));
    } catch (error) {
      if (!changes.notQueued || !isRefusedWrite(error)) throw error;
      hooks.reportError(error);
      changes.notQueued(row.path);
    }
  }

  function setFileStatus(row: FileRow, status: string, changes: Changes): void {
    if (row.file_status === status) return;
    changes.write(() =>
      db.run("UPDATE documents SET file_status = ?, updated_at = ? WHERE id = ?", [
        status,
        now(),
        row.id,
      ]),
    );
    changes.announced.add(row.id);
  }

  /** Last OS-clock timestamp at which each Document's file was hashed, for Git's racily-clean rule (#462). */
  const hashedAtMs = new Map<string, number>();

  /**
   * A known Document whose file is still at its path: reads it again only if
   * its size or modified time changed, or an explicit notice names a racily-clean
   * or in-flight file (#462). Returns false if it turned out to be gone after all.
   */
  async function checkKnown(
    row: FileRow,
    file: Found,
    changes: Changes,
    explicitPath = false,
  ): Promise<boolean> {
    const place = placeOf(row.path, file.owner, file.vaultRoot);
    const placeChanged = placeDiffers(row, place);
    const unchanged = row.size === file.size && row.file_mtime_ms === file.mtimeMs;
    const hashedAt = hashedAtMs.get(row.id) ?? Date.parse(row.updated_at);
    const mustHash = !unchanged || (explicitPath && isRacilyClean(file.mtimeMs, hashedAt));
    const cantRead = (why: BlockedWhy) => {
      looking.delete(row.path);
      if (blocked.note(row.path, why, !unchanged)) changes.announced.add(row.id);
      if (why !== "online-only") setFileStatus(row, "unavailable", changes);
      return true;
    };
    // A placeholder isn't read: what was indexed of it stands.
    if (file.onlineOnly || !mustHash) {
      // Back after being out of reach, or unreadable: it can be opened again, or still waits.
      const refused =
        !file.onlineOnly && (explicitPath || row.file_status !== "available")
          ? await openRefusal(row.path)
          : null;
      if (closed) return true;
      if (refused) return cantRead(refused);
      if (file.onlineOnly && row.size === file.size && (unchanged || row.file_mtime_ms === null)) {
        blocked.clear(row.path);
      } else if (file.onlineOnly) cantRead("online-only");
      else blocked.clear(row.path);
      looking.delete(row.path);
      if (placeChanged && row.file_status === "available" && onlyVaultDiffers(row, place)) {
        changes.vaults.push({ row, vaultRoot: place.vaultRoot });
      } else if (placeChanged || row.file_status !== "available") {
        changes.write(() =>
          writePlace(row, place, () =>
            db.run(
              `UPDATE documents SET ${PLACE_COLUMNS}, file_status = 'available', updated_at = ?
               WHERE id = ?`,
              [...placeValues(place), now(), row.id],
            ),
          ),
        );
        changes.announced.add(row.id);
      }
      if (placeChanged) noteMoved(row, place, changes);
      if (row.file_device === null) await noteIdentity(row, changes);
      if (row.status === "queued") stillQueued(row, changes);
      return true;
    }
    const hashStartMs = Date.now();
    let hashed: Awaited<ReturnType<typeof hashFile>>;
    try {
      hashed = await hashFile(row.path);
    } catch (error) {
      if (closed) return true;
      if (isGone(error)) return false;
      return cantRead(blockedWhy(error));
    }
    if (closed) return true;
    blocked.clear(row.path);
    hashedAtMs.set(row.id, hashStartMs);
    const identity = await identify(row.path);
    if (closed) return true;
    const current = documentById(row.id);
    if (!current || current.path !== row.path) return true; // removed or moved meanwhile
    const newVersion = hashed.contentHash !== current.content_hash;
    const recovered = isRecoveredFromFailure(newVersion, current);
    const seenAnew =
      newVersion || fileMetadataChanged(current, hashed.size, file.mtimeMs, placeChanged, identity);
    // One write: stopped between noting the file as seen and queueing its reading, the app would
    // never compare it again (#4952).
    const seen = () => {
      if (seenAnew) {
        writePlace(current, place, () =>
          db.run(
            `UPDATE documents SET size = ?, file_mtime_ms = ?, file_status = 'available',
             ${PLACE_COLUMNS}, ${IDENTITY_COLUMNS}, updated_at = ?
           WHERE id = ?`,
            [
              hashed.size,
              file.mtimeMs,
              ...placeValues(place),
              ...identityValues(identity),
              now(),
              row.id,
            ],
          ),
        );
      }
      if (recovered) {
        db.run(
          `UPDATE documents SET failure_reason = NULL, failure_message = NULL
           WHERE id = ? AND status <> 'failed'`,
          [row.id],
        );
      }
      // Its text replaces the old one's in search once indexed.
      return newVersion ? hooks.toProcess(row.id, true, hashed.contentHash) : undefined;
    };
    if (seenAnew || recovered) changes.write(() => db.transaction(seen))?.();
    looking.delete(row.path);
    // A new version is announced as it is queued; a modified time that moved alone, as it was.
    const shown = placeChanged || recovered || current.file_status !== "available";
    if (shown) changes.announced.add(row.id);
    else if (!newVersion && fileTimeMoved(current, file)) hooks.announce(row.id, true);
    if (placeChanged) noteMoved(row, place, changes);
    if (!newVersion && (current.status === "queued" || current.status === "extracting")) {
      stillQueued(row, changes, hashed.contentHash);
    }
    return true;
  }

  /** Records which file a Document's is on this computer's disks, unless it moved meanwhile. */
  async function noteIdentity(row: FileRow, changes: Changes): Promise<void> {
    const identity = await identify(row.path);
    if (!identity || closed) return;
    changes.write(() =>
      db.run(`UPDATE documents SET ${IDENTITY_COLUMNS} WHERE id = ? AND path = ?`, [
        ...identityValues(identity),
        row.id,
        row.path,
      ]),
    );
  }

  function noteMoved(
    row: Pick<FileRow, "id" | "linked_folder_id" | "folder_id">,
    place: { linkedFolderId: string | null; folderId: string | null },
    changes: Changes,
  ): void {
    if (row.folder_id !== place.folderId || row.linked_folder_id !== place.linkedFolderId) {
      changes.moved.add(row.id);
    }
    if (row.linked_folder_id) changes.folders.add(row.linked_folder_id);
    if (place.linkedFolderId) changes.folders.add(place.linkedFolderId);
  }

  function consumeMatchedSource(row: FileRow, removed: FileRow[]): void {
    const at = removed.findIndex((each) => each.id === row.id);
    if (at !== -1) removed.splice(at, 1);
  }

  /** Its file may be gone, though it isn't known to be: moved before its old path was looked at. */
  const maybeGone = (row: FileRow) =>
    row.file_status === "available" || reach.isEmptied(row.linked_folder_id);

  /**
   * The Document a new file is, moved: one with the same content whose file
   * went, in this pass (`removed`) or before (missing, or added on its own from
   * a folder that isn't here, as on another computer), or whose copy in the
   * data folder the old layout made. With `single`, only a file added on its
   * own, and not such a copy.
   */
  async function movedDocument(
    contentHash: string,
    path: string,
    removed: FileRow[],
    single = false,
  ): Promise<FileRow | undefined> {
    const name = basename(path);
    const byNameAndAge = (a: FileRow, b: FileRow) =>
      Number(nameAt(b.path) === name) - Number(nameAt(a.path) === name) ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id);
    const inPass = removed
      .filter((row) => row.content_hash === contentHash && (!single || !row.linked_folder_id))
      .sort(byNameAndAge)[0];
    if (inPass) return inPass;
    const candidates = db
      .all<FileRow>(
        `SELECT ${FILE_COLUMNS} FROM documents
       WHERE content_hash = ? AND path <> ? AND deleted_at IS NULL
         ${single ? "AND linked_folder_id IS NULL" : ""}`,
        [contentHash, path],
      )
      .sort(byNameAndAge);
    for (const row of candidates) {
      if (single && isLegacyCopy(options.dataDir, row.path)) continue;
      if (row.file_status === "missing" || isLegacyCopy(options.dataDir, row.path)) return row;
      if (!maybeGone(row) && (single || row.linked_folder_id !== null)) continue;
      if (!(await statFile(row.path).catch(() => true))) return row;
    }
    return undefined;
  }

  /**
   * The Document a new file is, moved and edited where IncarnaMind didn't see
   * it (#389), once its content matched none: the one whose file went that was
   * this file on its disk. Or one whose file went in this pass or was found
   * missing in the last, with the file's name: on the same disk, saved by an
   * editor that replaces the file (#604), the one with its creation time, or
   * else one with an older modified time; from another disk, which gives the
   * file a new number, one with an older modified time and a size close to
   * its. Those without the creation time only if no other new file in the
   * pass has that name (`twins`). Never one of two that fit. With `single`,
   * only a file added on its own.
   */
  async function editedDocument(
    file: Found,
    identity: FileIdentity | null,
    removed: FileRow[],
    twins: ReadonlySet<string>,
    single = false,
  ): Promise<FileRow | undefined> {
    if (!identity) return undefined;
    const fits = (row: FileRow) =>
      row.kind === file.kind &&
      !isLegacyCopy(options.dataDir, row.path) &&
      (!single || !row.linked_folder_id);
    let candidates = (await sameFileGone(file.path, identity, removed)).filter(fits);
    const named =
      candidates.length === 0
        ? goneWithName(db, file.path, removed, missingBefore).filter(fits)
        : [];
    if (named.length > 0) candidates = savedAgain(file, identity, named, twins);
    const [match] = candidates;
    if (!match || candidates.length > 1) return undefined;
    return match;
  }

  /** The Documents whose file went that had this identity: the same device, file number and creation time. */
  async function sameFileGone(
    path: string,
    identity: FileIdentity,
    removed: readonly FileRow[],
  ): Promise<FileRow[]> {
    const { device, number, createdNs } = identity;
    if (number === null || createdNs === null) return [];
    const found = new Map<string, FileRow>();
    for (const row of removed) {
      if (
        row.file_device === device &&
        row.file_number === number &&
        row.file_created_ns === createdNs
      ) {
        found.set(row.id, row);
      }
    }
    for (const row of db.all<FileRow>(
      `SELECT ${FILE_COLUMNS} FROM documents
       WHERE file_number = ? AND file_device = ? AND file_created_ns = ? AND path <> ?
         AND deleted_at IS NULL`,
      [number, device, createdNs, path],
    )) {
      if (found.has(row.id)) continue;
      // Gone, though no event has said so yet; one still there is a second link to the file.
      if (
        row.file_status === "missing" ||
        (maybeGone(row) && !(await statFile(row.path).catch(() => true)))
      ) {
        found.set(row.id, row);
      }
    }
    return [...found.values()];
  }

  /**
   * Points a Document at its file's new path, keeping its id, Tags and
   * Citations; a new version of it is processed. Returns false if that can't
   * be done any more: the Document changed meanwhile, or another one is at
   * the path.
   */
  async function relocate(
    row: FileRow,
    file: Found,
    seen: { size: number; identity: FileIdentity | null; newVersion: boolean },
    changes: Changes,
    handedCopy = false,
    exchange?: FileExchange,
  ): Promise<boolean> {
    const current = documentById(row.id);
    const there = documentAt(file.path);
    if (!current || current.path !== row.path) return false;
    if (there && there.id !== row.id && there.id !== exchange?.replacing) return false;
    const place = placeOf(file.path, file.owner, file.vaultRoot);
    // A name that was the file's name follows the file; one the User chose stays.
    const chosen = nameOnOneLine(row.name) !== nameFromPath(row.path);
    const name = chosen ? row.name : nameFromPath(file.path);
    // One write, as in `checkKnown` (#4952).
    const write = () => {
      exchange?.before?.();
      db.run(
        `UPDATE documents SET path = ?, ${PLACE_COLUMNS}, file_status = 'available',
           size = ?, file_mtime_ms = ?, name = ?, ${IDENTITY_COLUMNS}, updated_at = ?
         WHERE id = ? AND deleted_at IS NULL`,
        [
          file.path,
          ...placeValues(place),
          seen.size,
          file.mtimeMs,
          name,
          ...identityValues(seen.identity),
          now(),
          row.id,
        ],
      );
      changes.announced.add(row.id);
      noteMoved(row, place, changes);
      if (name !== row.name) hooks.renamed(row.id);
      exchange?.after?.();
      return seen.newVersion || current.status === "queued"
        ? hooks.toProcess(row.id, seen.newVersion)
        : undefined;
    };
    changes.write(() => writePlace(current, place, write))?.();
    // A copy in the data folder isn't needed once the original is linked: the old layout's, or a
    // handed file's, whose versions keep what was handed over (#3499).
    if (isLegacyCopy(options.dataDir, row.path) || handedCopy) {
      await rm(row.path, { force: true }).catch((error: unknown) => hooks.reportError(error));
    }
    return true;
  }

  /** Whether a file is a Document that left when its Linked folder was unlinked: it is back, as it was. */
  async function cameBack(
    file: Found,
    hashed: { contentHash: string; size: number },
    identity: FileIdentity | null,
    changes: Changes,
  ): Promise<string | undefined> {
    const row = file.owner && (await linkedAgain.documentOf(file.owner, file, hashed.contentHash));
    if (!row || closed || !ownerStillActive(file.owner) || documentAt(file.path)) return undefined;
    changes.write(() => db.transaction(() => hooks.restore([row.id])));
    const newVersion = row.content_hash !== hashed.contentHash;
    await relocate(row, file, { size: hashed.size, identity, newVersion }, changes);
    (changes.added ?? hooks.added)(row.id);
    changes.back.push(row.id);
    return row.id;
  }

  function announceBack(changes: Changes): void {
    if (changes.back.length > 0) hooks.restored(changes.back.splice(0));
  }

  /**
   * A file not indexed at its path: the Document it is, moved, or a new one.
   * Returns its Document's id, or undefined if it wasn't added.
   */
  async function addFound(
    file: Found,
    removed: FileRow[],
    changes: Changes,
    explicit: boolean,
    twins: ReadonlySet<string>,
  ): Promise<string | undefined> {
    if (!explicit && file.owner && removedByUser(file.path, file.owner)) return undefined;
    const hashStartMs = Date.now();
    let hashed: Awaited<ReturnType<typeof hashFile>>;
    try {
      hashed = await hashFile(file.path);
    } catch (error) {
      if (!isGone(error)) notRead(file.path, error);
      return undefined;
    }
    nowRead(file.path);
    // A paused (or removed) Linked folder's files are left alone, unless the User adds one.
    if (closed || (!explicit && !ownerStillActive(file.owner))) return undefined;
    const identity = await identify(file.path);
    const back = await cameBack(file, hashed, identity, changes);
    if (back) {
      hashedAtMs.set(back, hashStartMs);
      announceBack(changes);
      return back;
    }
    // Known by its path alone: whatever the file holds now is that Document's newest version.
    const copy = file.owner ? handedCopyAt(file.path) : undefined;
    const moved =
      copy ??
      (await movedDocument(hashed.contentHash, file.path, removed)) ??
      (await editedDocument(file, identity, removed, twins));
    if (closed || (!explicit && !ownerStillActive(file.owner))) return undefined;
    const seen = {
      size: hashed.size,
      identity,
      newVersion: moved?.content_hash !== hashed.contentHash,
    };
    if (moved && (await relocate(moved, file, seen, changes, moved === copy))) {
      hashedAtMs.set(moved.id, hashStartMs);
      consumeMatchedSource(moved, removed);
      return moved.id;
    }
    // Checked just before writing, with nothing awaited in between: another task may have added it.
    const there = documentAt(file.path);
    if (there) return there.id;
    if (closed || (!explicit && !ownerStillActive(file.owner))) return undefined;
    const made = changes.write(() =>
      db.transaction(() => insertFound(file, hashed, identity, hashStartMs, changes)),
    );
    stored(made, changes);
    return made.id;
  }

  /**
   * Stores a new file's Document, in the caller's transaction. Filed in the same write, so a stop
   * can't leave it outside its Folder (#5195), and before it is announced: the window hears of its
   * Folder first, so a Document added into one never shows under Not in a Folder on the way (#1741).
   */
  function insertFound(
    file: Found,
    hashed: { contentHash: string; size: number },
    identity: FileIdentity | null,
    hashStartMs: number,
    changes: Changes,
  ): StoredFile {
    const place = placeOf(file.path, file.owner, file.vaultRoot);
    const id = insertDocumentRow(db, file, hashed, identity, place, now());
    hashedAtMs.set(id, hashStartMs);
    (changes.added ?? hooks.added)(id);
    return { id, linkedFolderId: place.linkedFolderId };
  }

  function stored({ id, linkedFolderId }: StoredFile, changes: Changes): void {
    hooks.announce(id);
    changes.write(() => hooks.toProcess(id))();
    if (linkedFolderId) changes.folders.add(linkedFolderId);
  }

  /**
   * A file at a path where files added on their own are watched, with no
   * Document there: one of them, moved or renamed, if one whose file went
   * has its content, or was this file before it was edited. Nothing else
   * there is added.
   */
  async function arrived(
    file: Found,
    removed: FileRow[],
    changes: Changes,
    twins: ReadonlySet<string>,
  ): Promise<void> {
    // Read only if a file added on its own, of this size, can have its content.
    const sameSize = (row: Pick<FileRow, "size" | "linked_folder_id">) =>
      !row.linked_folder_id && row.size === file.size;
    const possible =
      removed.some(sameSize) ||
      db.get(
        `SELECT 1 FROM documents
         WHERE deleted_at IS NULL AND linked_folder_id IS NULL AND size = ? AND path <> ?
           AND file_status IN ('available', 'missing')`,
        [file.size, file.path],
      ) !== undefined;
    let hashed: Awaited<ReturnType<typeof hashFile>> | undefined;
    if (possible) {
      try {
        hashed = await hashFile(file.path);
      } catch {
        return; // gone again, or not readable: not one to follow now
      }
    }
    const identity = await identify(file.path);
    if (closed || documentAt(file.path)) return;
    const moved =
      (hashed && (await movedDocument(hashed.contentHash, file.path, removed, true))) ??
      (await editedDocument(file, identity, removed, twins, true));
    if (!moved || closed) return;
    const seen = {
      size: hashed?.size ?? file.size,
      identity,
      newVersion: moved.content_hash !== hashed?.contentHash,
    };
    if (await relocate(moved, file, seen, changes)) consumeMatchedSource(moved, removed);
  }

  /**
   * A known Document whose file is gone: missing, or unavailable when what it
   * was in can't be reached (for a single file, its folder is gone too).
   */
  async function gone(row: FileRow, owner: LinkedFolderRow | null, changes: Changes) {
    const current = documentById(row.id);
    if (!current || current.path !== row.path) return;
    const status = owner || (await isFolder(dirname(row.path))) ? "missing" : "unavailable";
    if (status === "missing" && current.file_status !== "missing") missingNow.add(row.id);
    blocked.clear(row.path);
    setFileStatus(current, status, changes);
  }

  /** A Linked folder's root can't be reached: its Documents stay searchable, but can't be opened. */
  function unreachable(row: LinkedFolderRow, changes: Changes): void {
    stopWatcher(row.id);
    blocked.clearInside(row.path);
    for (const id of reach.outOfReach(row.id)) changes.announced.add(id);
    if (statuses.get(row.id) !== "unavailable") folderWatchers.lookSoon(row.id);
    setStatus(row.id, "unavailable");
  }

  /** Makes a Linked folder's Folders those its Documents are in. Returns whether any changed. */
  function syncFolders(id: string): boolean {
    const row = folderRow(id);
    if (!row) return false;
    const relatives = db
      .all<{ path: string }>(
        "SELECT path FROM documents WHERE linked_folder_id = ? AND deleted_at IS NULL",
        [id],
      )
      .map((each) => parentOf(relativePath(row.path, each.path)));
    return folders.sync(id, row.path, relatives);
  }

  /** The Folders, events and statuses at the end of a pass. */
  function finish(changes: Changes, scanned: Set<string>): void {
    let foldersChanged = false;
    for (const id of changes.folders) if (syncFolders(id)) foldersChanged = true;
    for (const id of scanned) {
      const row = folderRow(id);
      if (!row) continue;
      if (!baselineScanned(id)) {
        const at = now();
        db.run(
          `INSERT INTO linked_folder_baselines (id, linked_folder_id, scanned_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          [randomUUID(), id, at, at, at],
        );
      }
      if (row.layout === null) {
        const relatives = db
          .all<{ path: string }>(
            "SELECT path FROM documents WHERE linked_folder_id = ? AND deleted_at IS NULL",
            [id],
          )
          .map((each) => relativePath(row.path, each.path));
        db.run("UPDATE linked_folders SET layout = ?, updated_at = ? WHERE id = ?", [
          suggestLayout(relatives),
          now(),
          id,
        ]);
      }
      downloading.delete(id);
      if (!row.paused) {
        statuses.set(id, "watching");
        startWatcher(id);
      }
    }
    watchSingles();
    if (foldersChanged) hooks.foldersChanged();
    for (const id of changes.announced) hooks.announce(id);
    if (changes.moved.size > 0) hooks.moved([...changes.moved]);
    announceFolders();
  }

  async function runPass(request: PassRequest): Promise<void> {
    if (closed) return;
    readAppsFolders();
    missingBefore = missingNow;
    missingNow = new Set();
    const changes: Changes = { ...noChanges(), write: (run) => db.background(run) };
    const linked = liveFolders();
    /** Documents looked at, by path, and files found there, by path. */
    const known = new Map<string, FileRow>();
    const found = new Map<string, Found>();
    /** Linked folders scanned whole and reachable. */
    const scanned = new Set<string>();
    /** Online-only files seen before this pass: downloaded now, they were there before. */
    const wasPlaceholder = new Set<string>();

    for (const row of linked) {
      if (row.paused) continue;
      const whole = request.all || request.folders.has(row.id);
      const parts = whole
        ? [row.path]
        : topmost(
            [...request.paths].filter(
              (path) => isInside(row.path, path) && ownerOf(path, linked)?.id === row.id,
            ),
          );
      if (parts.length === 0) continue;
      const probed = await reach.probe(row);
      if (closed) return;
      const refused = typeof probed === "string" ? null : probed.unreadable;
      access.root(row.id, refused);
      if (probed !== "ok") {
        if (refused !== null) unreadableLog.log(row.id, refused);
        unreachable(row, changes);
        continue;
      }
      if (whole) {
        statuses.set(row.id, "scanning");
        announceFolders();
      } else if (statuses.get(row.id) === "unavailable") {
        // Back after being out of reach: look at all of it.
        request.folders.add(row.id);
        parts.splice(0, parts.length, row.path);
        statuses.set(row.id, "scanning");
      }
      startWatcher(row.id); // before reading, so nothing that changes meanwhile is missed
      changes.folders.add(row.id);
      if (parts[0] === row.path) scanned.add(row.id);
      const ignore = ignoreOf(row);
      const placeholders = onlineOnly.get(row.id) ?? new Map<string, number>();
      onlineOnly.set(row.id, placeholders);
      const notRead = unsupported.get(row.id) ?? new Set<string>();
      unsupported.set(row.id, notRead);
      const skip = inAppsFolder(row.path) ? undefined : inAppsFolder;
      await walkLinkedFolderParts(row, parts, {
        ignore,
        ...(skip && { skip }),
        onlineOnly: options,
        downloading: downloading.has(row.id),
        isClosed: () => closed,
        documentsUnder,
        known,
        found,
        placeholders,
        wasPlaceholder,
        notRead,
        scanned,
        onUnreadable: unreadableLog.log,
        onReadable: unreadableLog.clear,
        onRootUnreachable: (code) => {
          access.root(row.id, code);
          unreachable(row, changes);
        },
        onWalked: (part, unreadable) => access.walked(row.id, part, unreadable),
        settling: (path) => folderWatchers.settling(row.id, path),
      });
      if (closed) return;
    }

    if (closed) return;
    // Files added on their own: each looked at by itself.
    const singles = request.all
      ? db.all<FileRow>(
          `SELECT ${FILE_COLUMNS} FROM documents WHERE deleted_at IS NULL AND linked_folder_id IS NULL`,
        )
      : topmost([...request.paths]).flatMap((path) =>
          documentsUnder(path).filter((row) => row.linked_folder_id === null),
        );
    const singlePaths = new Set(singles.map((row) => row.path));
    // Paths reported in a folder of files added on their own, with no Document there.
    const came: Promise<Found>[] = [];
    for (const path of request.all ? [] : request.paths) {
      const kind = kindOf(path);
      if (!kind || ownerOf(path, linked) || singlePaths.has(path) || documentAt(path)) continue;
      const info = await statFile(path).catch(() => undefined);
      if (info) came.push(foundAt(path, kind, info, null));
    }
    const arrivals = (await Promise.all(came)).filter((file) => !file.onlineOnly);
    const there: Promise<Found>[] = [];
    for (const row of singles) {
      if (known.has(row.path) || ownerOf(row.path, linked)) continue;
      known.set(row.path, row);
      let info: Awaited<ReturnType<typeof statFile>>;
      try {
        info = await statFile(row.path);
      } catch {
        if (closed) return;
        known.delete(row.path);
        setFileStatus(row, "unavailable", changes);
        continue;
      }
      if (closed) return;
      if (info) {
        there.push(foundAt(row.path, row.kind as DocumentKind, info, null));
      }
    }
    for (const file of await Promise.all(there)) found.set(file.path, file);
    if (closed) return;

    // Known files first: what is gone is known before new files are matched against it.
    const removed: FileRow[] = [];
    for (const row of known.values()) {
      const file = found.get(row.path);
      found.delete(row.path);
      if (closed) return;
      if (!file || !(await checkKnown(row, file, changes, request.paths.has(row.path)))) {
        removed.push(row);
      }
    }

    // New files, newest first. Files modified at the same moment (a file system
    // that keeps times coarsely, or files copied in together) go in the order of
    // their paths, not in the order the file system happens to list them.
    const fresh = [...found.values()].sort(
      (a, b) => b.mtimeMs - a.mtimeMs || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );
    for (const file of fresh) {
      if (file.owner) pendingNew.set(file.owner.id, (pendingNew.get(file.owner.id) ?? 0) + 1);
    }
    const twins = repeatedNames([...fresh, ...arrivals].map((file) => file.path));
    announceFolders();
    const batchHashStartMs = new Map<string, number>();
    try {
      await processFreshInBatches(fresh, {
        write: (insert) => changes.write(() => db.transaction(insert)),
        isClosed: () => closed,
        shouldSkip: (file) => Boolean(file.owner && removedByUser(file.path, file.owner)),
        hashFile: (path) => {
          batchHashStartMs.set(path, Date.now());
          return hashFile(path);
        },
        identify,
        markUnreadable: notRead,
        clearUnreadable: nowRead,
        tryRelocate: async (file, hashed, identity) => {
          if (!ownerStillActive(file.owner)) return "skip";
          const back = await cameBack(file, hashed, identity, changes);
          if (back) {
            hashedAtMs.set(back, batchHashStartMs.get(file.path) ?? Date.now());
            return "relocated";
          }
          const copy = file.owner ? handedCopyAt(file.path) : undefined;
          const moved =
            copy ??
            (await movedDocument(hashed.contentHash, file.path, removed)) ??
            (await editedDocument(file, identity, removed, twins));
          if (closed || !ownerStillActive(file.owner)) return "skip";
          const seen = {
            size: hashed.size,
            identity,
            newVersion: moved?.content_hash !== hashed.contentHash,
          };
          if (moved && (await relocate(moved, file, seen, changes, moved === copy))) {
            hashedAtMs.set(moved.id, batchHashStartMs.get(file.path) ?? Date.now());
            consumeMatchedSource(moved, removed);
            return "relocated";
          }
          return "insert";
        },
        insertInTransaction: (file, hashed, identity) => {
          if (!ownerStillActive(file.owner) || documentAt(file.path)) return null;
          const hashStartMs = batchHashStartMs.get(file.path) ?? Date.now();
          return insertFound(file, hashed, identity, hashStartMs, changes);
        },
        onCommitted: (made) => stored(made, changes),
        onBatchDone: (batch) => {
          announceBack(changes);
          const owners = new Set<string>();
          for (const file of batch) {
            if (!file.owner) continue;
            owners.add(file.owner.id);
            pendingNew.set(file.owner.id, Math.max(0, (pendingNew.get(file.owner.id) ?? 1) - 1));
          }
          let done = false;
          for (const id of owners) {
            if (!hasPendingInLinkedFolder(db, id, pendingNew.get(id) ?? 0, PROCESSED)) {
              done = true;
              break;
            }
          }
          if (done) progress.flush();
          else if (owners.size > 0) progress.schedule();
        },
      });
    } finally {
      for (const file of fresh) if (file.owner) pendingNew.delete(file.owner.id);
    }
    if (closed) return;
    // A file added on its own, moved or renamed, perhaps.
    for (const file of arrivals) {
      if (closed) return;
      await arrived(file, removed, changes, twins);
    }

    // What is still unmatched has gone.
    for (const row of removed) {
      if (closed) return;
      const owner = row.linked_folder_id ? (ownerOf(row.path, linked) ?? null) : null;
      await gone(row, owner, changes);
    }
    await writeVaults(changes);
    if (closed) return;
    changes.write(() => finish(changes, scanned));
  }

  // --- Trying again -----------------------------------------------------------

  const retry = () => {
    if (closed) return;
    const linked = liveFolders();
    const folderIds = linked
      .filter((row) => !row.paused && statuses.get(row.id) === "unavailable")
      .map((row) => row.id);
    const unreachableIds = new Set(folderIds);
    // Folders of files added on their own whose watcher failed: watched again once looked at.
    const unwatched = folderWatchers.takeFailedSinglePaths();
    const paths = [
      ...unreadable,
      ...unwatched,
      ...db
        .all<{ path: string; linked_folder_id: string | null }>(
          `SELECT path, linked_folder_id FROM documents
           WHERE deleted_at IS NULL AND file_status = 'unavailable'`,
        )
        .filter((row) => row.linked_folder_id === null || !unreachableIds.has(row.linked_folder_id))
        .map((row) => row.path),
    ];
    if (folderIds.length > 0 || paths.length > 0) request({ folders: folderIds, paths });
    // A watched folder can vanish without an event (a drive unplugged): look for it.
    for (const row of linked) {
      if (row.paused || statuses.get(row.id) !== "watching") continue;
      void reach.wentAway(row).then((away) => away && request({ folders: [row.id] }));
    }
  };
  const retryTimer = setInterval(retry, options.retryMs);
  retryTimer.unref?.();

  // --- The interface ----------------------------------------------------------

  async function resolveFolder(input: unknown, appsOwn = false): Promise<string> {
    if (typeof input !== "string" || !isAbsolute(input)) {
      throw new InvalidInputError("A Linked folder must be given as an absolute folder path.");
    }
    let real: string;
    try {
      real = await realpath(input);
    } catch {
      throw new NotFoundError({ key: "error.path.noFolder" });
    }
    if (!(await isFolder(real))) throw new InvalidInputError({ key: "error.path.notFolder" });
    readAppsFolders();
    // The data folder and the folder its own AI works in are the app's: what it keeps there it
    // rewrites and removes. The User links no folder in them (#3505, #3959); the app links its
    // own examples in the data folder.
    if (!appsOwn && inAppsFolder(real)) {
      throw new InvalidInputError({ key: "error.linkedFolder.inData" });
    }
    return real;
  }

  const getRow = (idInput: unknown): LinkedFolderRow => {
    const row = folderRow(parseLinkedFolderId(idInput));
    if (!row) throw new NotFoundError({ key: "error.linkedFolder.notFound" });
    return row;
  };

  /** The files in a format not read (#740), in the Linked folders still there, with where each is. */
  const unsupportedFiles = (): UnsupportedFile[] =>
    liveFolders().flatMap((row) =>
      [...(unsupported.get(row.id) ?? [])].sort().map((path) => ({
        path,
        name: basename(path),
        extension: extname(path).toLowerCase(),
        linkedFolderId: row.id,
        relativeFolder: parentOf(relativePath(row.path, path)),
      })),
    );

  return {
    list,
    /** Whether a Linked folder is still there: `list` would also count every folder's files. */
    has: (id: string): boolean => folderRow(id) !== undefined,
    unsupportedFiles,

    /** Starts watching every Linked folder, and reconciles everything with the disk. */
    start(): void {
      for (const row of liveFolders()) statuses.set(row.id, "scanning");
      request({ all: true });
    },

    /** Resolves when no pass is queued or under way. */
    idle,

    /** Reconciles everything with the disk now. Resolves when done. */
    async sync(): Promise<void> {
      request({ all: true });
      await idle();
    },

    /** Asks each active folder watcher to check disk now (window focus / wake safety net, #4407). */
    checkWatchedFolders: folderWatchers.checkNow,

    /**
     * The live Linked folder `path` is inside and whether it is paused, and the live Document at
     * `path`; null for each there isn't.
     */
    placeOf(path: string): {
      linkedFolderId: string | null;
      paused: boolean;
      documentId: string | null;
    } {
      const owner = ownerOf(path);
      return {
        linkedFolderId: owner?.id ?? null,
        paused: Boolean(owner?.paused),
        documentId: documentAt(path)?.id ?? null,
      };
    },

    /**
     * The Folders a file at `path` is inside, in its live Linked folder: its folder's first, up to
     * the Linked folder's own; none outside one. By their ids, whether or not a scan has made them.
     */
    foldersAbove(path: string): string[] {
      const owner = ownerOf(path);
      if (!owner) return [];
      const above: string[] = [];
      let relative = parentOf(relativePath(owner.path, path));
      for (;;) {
        above.push(folderIdFor(owner.id, relative));
        if (relative === "") return above;
        relative = parentOf(relative);
      }
    },

    /**
     * Reconciles these paths (e.g. a file about to be opened) now, and
     * resolves when done. While a pass is under way, which may take long, they
     * are queued for the next one instead, and it resolves at once, unless
     * `wait`: then it resolves after the pass that reads them, for a caller
     * that reads what it just wrote (a Meeting's finished Transcript, #763).
     */
    async check(paths: readonly string[], wait = false): Promise<void> {
      if (passRunning) {
        request({ paths });
        if (wait) await idle();
        return;
      }
      begin();
      try {
        await exclusive(() =>
          runTracked({ all: false, folders: new Set(), paths: new Set(paths) }),
        );
      } finally {
        end();
      }
    },

    async preview(input: unknown): Promise<LinkedFolderPreview> {
      const path = await resolveFolder(input);
      const linked = liveFolders();
      const outer = ownerOf(path, linked);
      const walked = await walk(path, {
        root: path,
        ignore: createIgnore(),
        skip: inAppsFolder,
        onlineOnly: options,
      });
      const files = walked.files.filter((file) => !file.besidePage);
      const local = files.filter((file) => !file.onlineOnly);
      const placeholders = files.filter((file) => file.onlineOnly);
      const seconds = options.readingSeconds(local);
      const contains = linked
        .filter((row) => row.path !== path && isInside(path, row.path) && !inAppsFolder(row.path))
        .map((row) => row.id);
      return {
        path,
        files: local.length,
        bytes: local.reduce((sum, file) => sum + file.size, 0),
        onlineOnly: {
          files: placeholders.length,
          bytes: placeholders.reduce((sum, file) => sum + file.size, 0),
        },
        estimatedSeconds: seconds === null ? null : Math.ceil(seconds),
        layout: suggestLayout(local.map((file) => relativePath(path, file.path))),
        insideLinkedFolderId: outer?.id ?? null,
        containsLinkedFolderIds: contains,
        movedLinkedFolderId:
          outer || contains.length > 0
            ? null
            : await reach.movedTo(
                path,
                linked.filter((row) => statusOf(row) === "unavailable"),
              ),
      };
    },

    /**
     * Links a folder (see `CoreApi.addLinkedFolder`). Nested Linked folders
     * are merged into the outer one: a folder inside one adds nothing, and
     * one around others takes their place. The Documents already inside it,
     * theirs and files added on their own, are its at once, keeping their ids. `appsOwn`: a folder
     * the app made in the data folder and links itself (the examples'), which the User can't link.
     * `written` runs in the same transaction, for what must be there with the link or not at all,
     * as the Folder bound to it (#5195).
     */
    async add(
      input: unknown,
      appsOwn = false,
      written?: (linked: LinkedFolder) => void,
    ): Promise<LinkedFolder> {
      const path = await resolveFolder(input, appsOwn);
      const linked = liveFolders();
      const outer = ownerOf(path, linked);
      if (outer) return toLinkedFolder(outer);
      const at = now();
      const unlinked = linkedAgain.folderAt(path);
      const id = unlinked ?? randomUUID();
      const isIts = (at: string) => appsOwn || !inAppsFolder(at);
      const merged = linked.filter((row) => isInside(path, row.path) && isIts(row.path));
      const taken: string[] = [];
      let foldersChanged = false;
      db.transaction(() => {
        if (unlinked) linkedAgain.link(unlinked, at);
        else
          db.run(
            `INSERT INTO linked_folders (id, path, created_at, updated_at) VALUES (?, ?, ?, ?)`,
            [id, path, at, at],
          );
        for (const inner of merged) {
          db.run("UPDATE linked_folders SET deleted_at = ?, updated_at = ? WHERE id = ?", [
            at,
            at,
            inner.id,
          ]);
          folders.removeAll(inner.id, at);
        }
        const owner = folderRow(id);
        if (!owner) return;
        // Taken now rather than at its first scan, so unlinking it straight away takes them too.
        for (const document of documentsUnder(path)) {
          if (!isIts(document.path)) continue;
          movePlace(document, owner, at);
          taken.push(document.id);
        }
        foldersChanged = taken.length > 0 && syncFolders(id);
        written?.(toLinkedFolder(owner));
      });
      for (const inner of merged) {
        stopWatcher(inner.id);
        statuses.delete(inner.id);
        onlineOnly.delete(inner.id);
        unsupported.delete(inner.id);
      }
      if (taken.length > 0) hooks.moved(taken);
      if (foldersChanged) hooks.foldersChanged();
      statuses.set(id, "scanning");
      request({ folders: [id] });
      announceFolders();
      const row = folderRow(id);
      if (!row) throw new Error("The Linked folder wasn't saved.");
      return toLinkedFolder(row);
    },

    /**
     * Unlinks a folder: its Documents and Folders leave the index, but for
     * the text their Citations quote, and for the Documents in `keep`, which
     * stay as files added on their own. Nothing on disk changes. `written` as in `add`.
     */
    remove(idInput: unknown, keepInput: unknown = [], written?: () => void): void {
      const row = getRow(idInput);
      if (!Array.isArray(keepInput) || !keepInput.every((id) => typeof id === "string")) {
        throw new InvalidInputError({ key: "error.linkedFolder.keep" });
      }
      const keep = new Set<string>(keepInput);
      const at = now();
      const live = db.all<Pick<FileRow, "id" | "path" | "vault_root">>(
        "SELECT id, path, vault_root FROM documents WHERE linked_folder_id = ? AND deleted_at IS NULL",
        [row.id],
      );
      const ids = live.filter((each) => !keep.has(each.id)).map((each) => each.id);
      const kept = live.filter((each) => keep.has(each.id));
      let foldersChanged = false;
      db.transaction(() => {
        hooks.remove(ids, at);
        db.run("UPDATE linked_folders SET deleted_at = ?, updated_at = ? WHERE id = ?", [
          at,
          at,
          row.id,
        ]);
        for (const document of kept) {
          movePlace(document, null, at);
        }
        foldersChanged = folders.removeAll(row.id, at);
        written?.();
      });
      stopWatcher(row.id);
      if (kept.length > 0) hooks.moved(kept.map((each) => each.id));
      for (const known of [statuses, onlineOnly, unsupported, downloading]) known.delete(row.id);
      access.forget(row.id);
      reach.forget(row.id);
      for (const path of unreadable) if (ownsPath(row, path)) unreadable.delete(path);
      watchSingles(); // a file added on its own inside it is watched by itself now
      if (foldersChanged) hooks.foldersChanged();
      announceFolders();
    },

    /**
     * Brings back a Linked folder the User unlinked, as Undo after Remove the examples
     * does (#1292), and reads its files again: the Documents that left the index with
     * it, which the caller restores, and the folder. Refused when there is no such folder.
     */
    restore(idInput: unknown): { folder: LinkedFolder; went: string[] } {
      const row = db.get<LinkedFolderRow & { deleted_at: string | null }>(
        `SELECT ${FOLDER_COLUMNS}, deleted_at FROM linked_folders WHERE id = ?`,
        [parseLinkedFolderId(idInput)],
      );
      if (!row) throw new NotFoundError({ key: "error.linkedFolder.notFound" });
      if (row.deleted_at === null) return { folder: toLinkedFolder(row), went: [] };
      // The Documents that went with it, by the unlink's own moment: one deleted earlier stays deleted.
      const went = db
        .all<{ id: string }>(
          "SELECT id FROM documents WHERE linked_folder_id = ? AND deleted_at = ?",
          [row.id, row.deleted_at],
        )
        .map((each) => each.id);
      db.run("UPDATE linked_folders SET deleted_at = NULL, updated_at = ? WHERE id = ?", [
        now(),
        row.id,
      ]);
      statuses.set(row.id, "scanning");
      request({ folders: [row.id] });
      announceFolders();
      const live = folderRow(row.id);
      if (!live) throw new Error("The Linked folder wasn't saved.");
      return { folder: toLinkedFolder(live), went };
    },

    /**
     * Points a Linked folder at where it is on this computer now (see
     * `CoreApi.locateLinkedFolder`): each of its Documents is looked for at
     * its path inside it, keeping its id, versions and Citations, and the
     * next pass reads only what changed. Refused, and nothing changes, for a
     * folder that overlaps another Linked folder, holds none of its files,
     * or holds one of them already added on its own.
     */
    async locate(idInput: unknown, input: unknown): Promise<LinkedFolder> {
      const row = getRow(idInput);
      const path = await resolveFolder(input);
      const name = nameAt(row.path);
      if (path !== row.path) {
        const others = liveFolders().filter(
          (each) => each.id !== row.id && (inAppsFolder(row.path) || !inAppsFolder(each.path)),
        );
        if (others.some((each) => isInside(each.path, path) || isInside(path, each.path))) {
          throw new InvalidInputError({ key: "error.linkedFolder.overlaps", values: { name } });
        }
        const placed = db.all<{
          id: string;
          relative_path: string;
          live: number;
          file_status: string;
        }>(
          `SELECT id, relative_path, deleted_at IS NULL AS live, file_status FROM documents
           WHERE linked_folder_id = ? AND relative_path IS NOT NULL`,
          [row.id],
        );
        const live = placed.filter((each) => each.live === 1);
        if (live.length > 0 && !(await holdsAny(path, live))) {
          throw new InvalidInputError({ key: "error.linkedFolder.notThis", values: { name } });
        }
        const taken = live
          .map((each) => documentAt(pathIn(path, each.relative_path)))
          .find((other) => other !== undefined && other.linked_folder_id !== row.id);
        if (taken) {
          throw new InvalidInputError({
            key: "error.linkedFolder.taken",
            values: { file: basename(taken.path) },
          });
        }
        db.transaction(() => {
          db.run("UPDATE linked_folders SET path = ? WHERE id = ?", [path, row.id]);
          // Each path is unique: set aside first, as one Document's new path may be another's old one.
          db.run(
            `UPDATE documents SET path = 'locating:' || id, ${FORGET_FILE_IDENTITY}
             WHERE linked_folder_id = ? AND relative_path IS NOT NULL`,
            [row.id],
          );
          for (const each of placed) {
            db.run("UPDATE documents SET path = ? WHERE id = ?", [
              pathIn(path, each.relative_path),
              each.id,
            ]);
          }
        });
        stopWatcher(row.id);
        access.forget(row.id);
        reach.forget(row.id);
        unreadableLog.clear(row.id);
        onlineOnly.delete(row.id);
        unsupported.delete(row.id);
        for (const file of unreadable) if (ownsPath(row, file)) unreadable.delete(file);
      }
      statuses.set(row.id, "scanning");
      request({ folders: [row.id] });
      announceFolders();
      return toLinkedFolder(getRow(row.id));
    },

    /** The User says a Linked folder found with nothing in it is really empty. */
    reallyEmpty(idInput: unknown): LinkedFolder {
      const row = getRow(idInput);
      for (const id of reach.reallyEmpty(row.id)) hooks.announce(id);
      request({ folders: [row.id] });
      return toLinkedFolder(row);
    },

    setLayout(idInput: unknown, layout: unknown): LinkedFolder {
      const row = getRow(idInput);
      if (layout !== "tree" && layout !== "flat") {
        throw new InvalidInputError('A Linked folder\'s layout is "tree" or "flat".');
      }
      db.run("UPDATE linked_folders SET layout = ?, updated_at = ? WHERE id = ?", [
        layout,
        now(),
        row.id,
      ]);
      announceFolders();
      return toLinkedFolder(getRow(row.id));
    },

    setPaused(idInput: unknown, paused: unknown): LinkedFolder {
      const row = getRow(idInput);
      if (typeof paused !== "boolean") throw new InvalidInputError("paused must be true or false.");
      if (Boolean(row.paused) !== paused) {
        db.run("UPDATE linked_folders SET paused = ?, updated_at = ? WHERE id = ?", [
          paused ? 1 : 0,
          now(),
          row.id,
        ]);
        if (paused) stopWatcher(row.id);
        hooks.paused(row.id, paused);
        if (!paused) {
          statuses.set(row.id, "scanning");
          // Nothing was read while it was paused: look at all of it.
          request({ folders: [row.id] });
        }
        announceFolders();
      }
      return toLinkedFolder(getRow(row.id));
    },

    /** Downloads and indexes the folder's online-only files: reading one downloads it. */
    downloadOnlineOnly(idInput: unknown): LinkedFolder {
      const row = getRow(idInput);
      downloading.add(row.id);
      for (const path of onlineOnly.get(row.id)?.keys() ?? []) {
        const stub = join(dirname(path), `.${basename(path)}.icloud`);
        if (hooks.downloadStub) {
          void statFile(stub)
            .then((info) => (info ? hooks.downloadStub?.(path) : undefined))
            .catch((error: unknown) => hooks.reportError(error));
        }
      }
      request({ folders: [row.id] });
      announceFolders();
      return toLinkedFolder(row);
    },

    /** Whether a Linked folder is paused: its Documents' work waits. */
    isPaused(linkedFolderId: string | null): boolean {
      if (!linkedFolderId) return false;
      return Boolean(folderRow(linkedFolderId)?.paused);
    },

    /** A Document's status changed: its Linked folder's progress may have. */
    progressed(linkedFolderId: string | null): void {
      if (!linkedFolderId) return;
      if (
        hasPendingInLinkedFolder(db, linkedFolderId, pendingNew.get(linkedFolderId) ?? 0, PROCESSED)
      ) {
        progress.schedule();
      } else {
        progress.flush();
      }
    },

    /** The User removed a Document from the index, or restored one: its Folder may hold nothing now, or something again. */
    documentsChanged(linkedFolderId: string | null): void {
      if (!linkedFolderId) {
        watchSingles(); // its folder may hold no file added on its own now, or one again
        return;
      }
      if (syncFolders(linkedFolderId)) hooks.foldersChanged();
      announceFolders();
    },

    /**
     * Adds files on their own (see `CoreApi.addDocuments`), in order: the
     * Document of each, or why it was skipped. Not held up by a pass under
     * way: every write checks what is there just before it.
     */
    addFiles(
      paths: readonly string[],
      added?: (documentId: string) => void,
    ): Promise<(string | { skipped: SkippedFile["reason"] })[]> {
      begin();
      return (async () => {
        const changes = noChanges(added);
        const results: (string | { skipped: SkippedFile["reason"] })[] = [];
        const linked = liveFolders();
        const twins = repeatedNames(paths);
        for (const path of paths) {
          const kind = kindOf(path);
          if (!kind) {
            const folder = (await entryAt(path))?.isDirectory() ?? false;
            results.push({ skipped: folder ? "unsupported-type" : unknownKindReason(path) });
            continue;
          }
          let real: string;
          let info: Awaited<ReturnType<typeof statFile>>;
          try {
            real = await realpath(path);
            info = await statFile(real);
          } catch {
            info = undefined;
            real = path;
          }
          if (!info) {
            const link = (await entryAt(path))?.isSymbolicLink() ?? false;
            results.push({ skipped: link ? "broken-link" : "unreadable" });
            continue;
          }
          const inFolder = ownerOf(real, linked);
          const owner =
            inFolder && !ignoreOf(inFolder)(relativePath(inFolder.path, real)) ? inFolder : null;
          const file: Found = {
            path: real,
            kind,
            size: info.size,
            mtimeMs: info.mtimeMs,
            onlineOnly: false,
            owner,
            vaultRoot:
              owner && kind === "markdown" ? await vaultRootAbove(owner.path, dirname(real)) : null,
          };
          const existing = documentAt(real);
          if (existing) {
            if (!(await checkKnown(existing, file, changes, true))) {
              await gone(existing, owner, changes);
              results.push({ skipped: "unreadable" });
            } else {
              results.push(existing.id);
            }
            continue;
          }
          results.push(
            (await addFound(file, [], changes, true, twins)) ?? {
              skipped: blocked.get(real)?.why === "held" ? "in-use" : "unreadable",
            },
          );
        }
        await writeVaults(changes);
        finish(changes, new Set());
        return results;
      })().finally(end);
    },

    /**
     * Compares one Document's file with what was read of it, beside any pass under way: a changed
     * one is queued to be read. One gone, or in a paused Linked folder, is left to a pass. With
     * `inBackground`, for work the User doesn't wait for, its writes are such ones too.
     */
    async lookAgain(documentId: string, inBackground = false): Promise<void> {
      const row = documentById(documentId);
      if (!row) return;
      const owner = ownerOf(row.path) ?? null;
      const info = await statFile(row.path).catch(() => undefined);
      if (!info || owner?.paused) return this.check([row.path]);
      begin();
      try {
        const changes: Changes = {
          ...noChanges(),
          ...(inBackground && { write: (run) => db.background(run) }),
          notQueued: (path) => request({ paths: [path] }),
        };
        const file = await foundAt(row.path, row.kind as DocumentKind, info, owner, row.vault_root);
        if (!(await checkKnown(row, file, changes, true))) await gone(row, owner, changes);
        await writeVaults(changes);
        if (!closed) finish(changes, new Set());
      } finally {
        end();
      }
    },

    blocked: blocked.get,

    /** The live Documents (of these, or all of them) whose text is older than their file. */
    changedUnread(documentIds?: readonly string[]): { id: string; why: BlockedWhy }[] {
      const wanted = documentIds && new Set(documentIds);
      return blocked.changed().flatMap(({ path, why }) => {
        const id = documentAt(path)?.id;
        return id !== undefined && (!wanted || wanted.has(id)) ? [{ id, why }] : [];
      });
    },

    /** The live Documents saved since they were read, as far as is known, not read again yet. */
    savedAgain(): string[] {
      const paths = new Set([
        ...folderWatchers.settlingPaths().filter((path) => !options.readsTimedByWriter(path)),
        ...passes.paths(),
        ...looking,
        ...blocked.changed().map(({ path }) => path),
      ]);
      return [...paths].flatMap((path) => documentAt(path)?.id ?? []);
    },

    /**
     * Makes a file the new version of a Document added on its own (#720: a newer draft of
     * a Word file imported before), keeping its id, Tags, Folder and Citations; the old
     * version's text stays while a Citation quotes it. False when it can't be: the
     * Document is gone or in a Linked folder, or the file is another Document, in a
     * Linked folder, of another kind, or unreadable.
     */
    newVersionFrom(documentId: string, path: string, exchange?: FileExchange): Promise<boolean> {
      begin();
      return (async () => {
        const row = documentById(documentId);
        const kind = kindOf(path);
        if (row?.source_kind !== "file" || kind !== row.kind) return false;
        let real: string;
        let info: Awaited<ReturnType<typeof statFile>>;
        try {
          real = await realpath(path);
          info = await statFile(real);
        } catch {
          return false;
        }
        const there = documentAt(real);
        if (closed || !info || (there && there.id !== exchange?.replacing) || ownerOf(real)) {
          return false;
        }
        let hashed: Awaited<ReturnType<typeof hashFile>>;
        try {
          hashed = await hashFile(real);
        } catch {
          return false;
        }
        if (closed) return false;
        const changes = noChanges();
        const file: Found = {
          path: real,
          kind,
          size: info.size,
          mtimeMs: info.mtimeMs,
          onlineOnly: false,
          owner: null,
        };
        const seen = {
          size: hashed.size,
          identity: await identify(real),
          newVersion: hashed.contentHash !== row.content_hash,
        };
        if (closed) return false;
        const moved = await relocate(row, file, seen, changes, false, exchange);
        if (!closed) finish(changes, new Set());
        return moved;
      })().finally(end);
    },

    noteHashed(id: string, atMs: number): void {
      hashedAtMs.set(id, atMs);
    },

    closing: (): Promise<void> | null => (outstanding === 0 ? null : idle()),

    close(): void {
      closed = true;
      clearInterval(retryTimer);
      blocked.close();
      passes.close();
      progress.cancel();
      folderWatchers.closeAll();
    },
  };
}

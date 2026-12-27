/**
 * The files IncarnaMind creates (#124): exports now, and later transcripts,
 * saved web pages and what Tasks make. Each goes to the Output location, which
 * each device keeps: Documents › IncarnaMind until the User picks another, the
 * first save taking it without asking; or inside a Linked folder,
 * e.g. next to the original it was made from, once the User has allowed that
 * folder (ADR-0010). A new file never replaces anything: it takes the next
 * free name. Folders are checked with symbolic links resolved, so nothing
 * lands outside the place the User chose. A file that is IncarnaMind's own
 * writing (an export, a source pack) has its fingerprint recorded first, so
 * checks leave it out of their evidence wherever it ends up (#80).
 *
 * Questions work as consent's do: a save that needs an answer raises
 * "fileWrite.requested" and waits; saves waiting for the same answer share it.
 * The Output location asks only when the default can't take files.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { basename, extname, isAbsolute, join } from "node:path";
import type { Logger } from "./adapters";
import type {
  FileWriteRequest,
  LinkedFolder,
  LinkedFolderWriting,
  OutputFolderProblem,
  OutputSettings,
  OwnFileKind,
  SavedFile,
} from "./api";
import { isInside } from "./documents/files";
import {
  FileWriteCancelledError,
  FileWriteUnansweredError,
  InvalidInputError,
  LinkedFolderWritesDeclinedError,
  NotFoundError,
  TranslatableError,
} from "./errors";
import type { createEventHub } from "./events";
import {
  freeFolderName,
  makeNewFolder,
  nameCandidates,
  removeStalePartials,
  replaceFile,
  safeFileName,
  writeNewFile,
} from "./fileNames";
import { codeOf, isGone, isRefused, realFolder, usableDefault } from "./outputFolder";
import type { SettingsStore } from "./settings";
import type { Database } from "./storage";

/** The device value holding the Output location: paths belong to one computer (ADR-0003). */
const OUTPUT_LOCATION = "outputLocation";

/** A file to save (see `OutputFiles.save`). */
export interface NewFile {
  /** The name it should have, e.g. "Tides.docx". Characters file systems refuse are replaced. */
  name: string;
  data: Uint8Array;
  /**
   * What IncarnaMind wrote it as, so checks leave it out of their evidence
   * wherever it ends up (#80): an export or a source pack. Null for a source
   * IncarnaMind saves, such as a Transcript or a web page, which counts.
   */
  ownFile: OwnFileKind | null;
  /** The Folder of the Note it was written from; null for none (see ./documents/ownFiles). */
  fromFolder: string | null;
  /**
   * The folder to save it in, if not the Output location: one inside a Linked
   * folder, e.g. next to the original it was made from. Anywhere else is refused,
   * unless `approved`.
   */
  folder?: string;
  /** The User allowed `folder` for this one file (#1110): it may be anywhere. */
  approved?: boolean;
  /** Save it under `name` exactly: a name the User allowed is never written under another. */
  exact?: boolean;
  /** Fail at once where it would ask the User: no window may be there to answer (the quit). */
  unasked?: boolean;
}

export interface OutputFilesOptions {
  db: Database;
  events: ReturnType<typeof createEventHub>;
  now: () => string;
  settings: SettingsStore;
  /** The default Output location: "IncarnaMind" in the User's Documents folder. */
  suggested: string;
  /** The live Linked folders. */
  linkedFolders(): readonly Pick<LinkedFolder, "id" | "path">[];
  /** Records the fingerprint of a file IncarnaMind wrote, before it is written (see ./documents/ownFiles). */
  recordOwnFile(data: Uint8Array, kind: OwnFileKind, folderId: string | null): void;
  log: Logger;
}

/** A question as a save raises it, before it has an id. */
type Question = FileWriteRequest extends infer R
  ? R extends FileWriteRequest
    ? Omit<R, "requestId">
    : never
  : never;

interface Pending {
  key: string;
  request: FileWriteRequest;
  promise: Promise<void>;
  settle(): void;
  fail(error: Error): void;
}

interface AnswerRow {
  linked_folder_id: string;
  allowed: number;
  updated_at: string;
}

export type OutputFiles = ReturnType<typeof createOutputFiles>;

/** The name to save under: the one asked for, with what file systems refuse taken out. */
function fileNameOf(input: unknown): string {
  if (typeof input !== "string") throw new InvalidInputError("A file name must be text.");
  const extension = extname(input);
  const kept = /^\.[\p{L}\p{N}]{1,16}$/u.test(extension) ? extension : "";
  return `${safeFileName(input.slice(0, input.length - kept.length), "Untitled")}${kept}`;
}

/** A problem with a file IncarnaMind saved, said with its name, never its path (#110). */
export function fileProblem(name: string, error: unknown): Error {
  if (error instanceof TranslatableError) return error;
  const values = { name };
  if (isGone(error) || codeOf(error) === "ENOTDIR") {
    return new TranslatableError({ key: "error.export.rewrite.gone", values }, { cause: error });
  }
  if (isRefused(error) || codeOf(error) === "EBUSY") {
    return new TranslatableError({ key: "error.export.rewrite.locked", values }, { cause: error });
  }
  return error instanceof Error ? error : new Error(String(error));
}

export const fingerprintOf = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

/** Why a file IncarnaMind saved isn't written again: the User changed it, or made it read-only (#110). */
export type NotRewritten = { kind: "changed" } | { kind: "read-only" };

async function held(
  path: string,
  wrote: string,
): Promise<{ kind: "held"; bytes: Uint8Array } | NotRewritten> {
  const bytes = new Uint8Array(await readFile(path));
  if (fingerprintOf(bytes) !== wrote) return { kind: "changed" };
  try {
    await access(path, constants.W_OK);
  } catch (error) {
    if (isRefused(error)) return { kind: "read-only" };
    throw error;
  }
  return { kind: "held", bytes };
}

export function createOutputFiles(options: OutputFilesOptions) {
  const { db, events, now, settings } = options;
  const pending = new Map<string, Pending>();
  /** Files saved since the core started: the only ones the window may ask to show. */
  const saved = new Map<string, SavedFile>();

  const savedFile = (path: unknown): SavedFile => {
    const file = typeof path === "string" ? saved.get(path) : undefined;
    if (!file) {
      throw new InvalidInputError({
        key: "error.export.rewrite.notSaved",
        values: { name: typeof path === "string" ? basename(path) : "" },
      });
    }
    return file;
  };

  const location = (): string | null => {
    const value = settings.readDeviceValue(OUTPUT_LOCATION);
    return typeof value === "string" ? value : null;
  };

  // What a force-quit left in the Output location goes now, not at its next save.
  const chosen = location();
  if (chosen !== null) void removeStalePartials(chosen);

  const liveFolder = (linkedFolderId: string) =>
    options.linkedFolders().find((each) => each.id === linkedFolderId);

  /** The Linked folder a folder is in, if any. */
  const ownerOf = (folder: string) =>
    options
      .linkedFolders()
      .filter((each) => isInside(each.path, folder))
      .sort((a, b) => b.path.length - a.path.length)[0];

  const answerOf = (linkedFolderId: string) =>
    db.get<AnswerRow>(
      `SELECT linked_folder_id, allowed, updated_at FROM linked_folder_writes
       WHERE linked_folder_id = ? AND deleted_at IS NULL`,
      [linkedFolderId],
    );

  const current = (): OutputSettings => {
    const paths = new Map(options.linkedFolders().map((each) => [each.id, each.path]));
    const linkedFolders: LinkedFolderWriting[] = [];
    for (const row of db.all<AnswerRow>(
      `SELECT linked_folder_id, allowed, updated_at FROM linked_folder_writes
       WHERE deleted_at IS NULL ORDER BY created_at, rowid`,
    )) {
      const path = paths.get(row.linked_folder_id);
      if (path === undefined) continue;
      linkedFolders.push({
        linkedFolderId: row.linked_folder_id,
        path,
        allowed: row.allowed === 1,
        decidedAt: row.updated_at,
      });
    }
    return { location: location(), suggested: options.suggested, linkedFolders };
  };

  const changed = () => events.emit("outputSettings.changed", current());

  const record = (linkedFolderId: string, allowed: boolean) => {
    const at = now();
    db.transaction(() => {
      if (answerOf(linkedFolderId)) {
        db.run(
          `UPDATE linked_folder_writes SET allowed = ?, updated_at = ?
           WHERE linked_folder_id = ? AND deleted_at IS NULL`,
          [allowed ? 1 : 0, at, linkedFolderId],
        );
      } else {
        db.run(
          `INSERT INTO linked_folder_writes (id, linked_folder_id, allowed, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          [randomUUID(), linkedFolderId, allowed ? 1 : 0, at, at],
        );
      }
    });
  };

  /** Raises a question, or joins the one already waiting for the same answer. */
  const ask = (key: string, question: Question): Promise<void> => {
    for (const entry of pending.values()) if (entry.key === key) return entry.promise;
    const { promise, resolve: settle, reject: fail } = Promise.withResolvers<void>();
    const request: FileWriteRequest = { ...question, requestId: randomUUID() };
    pending.set(request.requestId, { key, request, promise, settle, fail });
    events.emit("fileWrite.requested", request);
    return promise;
  };

  /** Lets the saves waiting for an answer go on; each checks what was answered. */
  const finish = (key: string) => {
    for (const entry of [...pending.values()]) {
      if (entry.key !== key) continue;
      pending.delete(entry.request.requestId);
      events.emit("fileWrite.resolved", { requestId: entry.request.requestId });
      entry.settle();
    }
  };

  const setLocation = async (input: unknown): Promise<OutputSettings> => {
    if (typeof input !== "string" || !isAbsolute(input)) {
      throw new InvalidInputError("The output location must be an absolute folder path.");
    }
    let real: string;
    try {
      real = await realFolder(input);
    } catch (error) {
      if (!isGone(error)) throw error;
      if (input !== options.suggested) throw new NotFoundError({ key: "error.path.noFolder" });
      await mkdir(input, { recursive: true });
      real = await realFolder(input);
    }
    settings.writeDeviceValue(OUTPUT_LOCATION, real);
    changed();
    finish("output-location");
    return current();
  };

  /** Asks where new files go, saying why the default can't take this one; cancels if none is chosen. */
  const askForLocation = async (
    fileName: string,
    problem: OutputFolderProblem,
    unasked = false,
  ): Promise<void> => {
    if (unasked) throw new FileWriteUnansweredError();
    await ask("output-location", {
      kind: "output-location",
      suggested: options.suggested,
      fileName,
      problem,
    });
    if (location() === null) throw new FileWriteCancelledError();
  };

  /**
   * The Output location, made again if it was removed from a folder still
   * there. None chosen yet, the default, without asking, kept once a
   * file is written there; asking, saying why, if it can't take files.
   */
  const outputFolder = async (
    fileName: string,
    unasked = false,
  ): Promise<{ folder: string; defaulted: boolean }> => {
    let chosen = location();
    if (chosen === null) {
      const usable = await usableDefault(options.suggested);
      if (usable.ok) return { folder: usable.real, defaulted: true };
      await askForLocation(fileName, usable.reason, unasked);
      chosen = location();
      if (chosen === null) throw new FileWriteCancelledError();
    }
    let real: string;
    try {
      real = await realFolder(chosen);
    } catch (error) {
      if (!isGone(error)) throw error;
      await mkdir(chosen);
      real = await realFolder(chosen);
    }
    // A link put in its place, or above it, that leads elsewhere.
    if (!isInside(chosen, real)) throw new InvalidInputError({ key: "error.files.outside" });
    return { folder: real, defaulted: false };
  };

  const isDefaultFolder = async (folder: string): Promise<boolean> => {
    try {
      return (await realFolder(options.suggested)) === folder;
    } catch (error) {
      // The default was never made when the User chose another folder first: that is not a fault.
      if (!isGone(error)) options.log.warn("output.defaultFolder", { error: String(error) });
      return false;
    }
  };

  /**
   * A folder the caller named, links followed: inside the Output location or a Linked folder,
   * or anywhere the User allowed for this file.
   */
  const givenFolder = async (folder: unknown, approved: boolean): Promise<string> => {
    if (typeof folder !== "string" || !isAbsolute(folder)) {
      throw new InvalidInputError("A folder must be given as an absolute path.");
    }
    const real = await realFolder(folder);
    const chosen = location();
    if (!approved && (chosen === null || !isInside(chosen, real)) && !ownerOf(real)) {
      throw new InvalidInputError({ key: "error.files.outside" });
    }
    return real;
  };

  /**
   * True if the User allows new files in the Linked folder. Not answered yet,
   * it asks, and resolves false once answered, for the save to look again.
   */
  const allowedIn = async (
    linked: Pick<LinkedFolder, "id" | "path">,
    fileName: string,
    unasked = false,
  ): Promise<boolean> => {
    const answer = answerOf(linked.id);
    if (answer?.allowed === 1) return true;
    if (answer) throw new LinkedFolderWritesDeclinedError(linked.id, linked.path);
    if (unasked) throw new FileWriteUnansweredError({ kind: "linked-folder", path: linked.path });
    await ask(`linked-folder:${linked.id}`, {
      kind: "linked-folder",
      linkedFolderId: linked.id,
      linkedFolderPath: linked.path,
      fileName,
    });
    return false;
  };

  /** Allows or stops new files in a live Linked folder, from Settings or its question. */
  const setLinkedFolderWriting = (linkedFolderId: unknown, allowed: unknown): OutputSettings => {
    if (typeof linkedFolderId !== "string" || !liveFolder(linkedFolderId)) {
      throw new NotFoundError({ key: "error.linkedFolder.notFound" });
    }
    if (typeof allowed !== "boolean") throw new InvalidInputError("allowed must be true or false.");
    record(linkedFolderId, allowed);
    changed();
    finish(`linked-folder:${linkedFolderId}`);
    return current();
  };

  /**
   * Makes something new under `name`, with `write`, which returns the name it took: in the Output
   * location, or in `into.folder`, asking first where the User hasn't answered yet.
   */
  const place = async (
    name: string,
    into: Pick<NewFile, "folder" | "approved" | "unasked">,
    write: (folder: string) => Promise<string>,
  ): Promise<SavedFile> => {
    // Checked again after every answer: the folder may have been unlinked meanwhile.
    for (;;) {
      const { folder, defaulted } =
        into.folder === undefined
          ? await outputFolder(name, into.unasked)
          : { folder: await givenFolder(into.folder, into.approved === true), defaulted: false };
      const linked = ownerOf(folder);
      if (linked && !(await allowedIn(linked, name, into.unasked))) continue;
      let used: string;
      try {
        used = await write(folder);
      } catch (error) {
        // macOS can refuse Documents only when a file is made in it, after the folder looked fine.
        if (!defaulted || !isRefused(error)) throw error;
        await askForLocation(name, "not-writable", into.unasked);
        continue;
      }
      if (defaulted) {
        settings.writeDeviceValue(OUTPUT_LOCATION, folder);
        changed();
      }
      const path = join(folder, used);
      const inDefaultFolder = defaulted || (await isDefaultFolder(folder));
      const made = { path, name: used, folder, defaulted, inDefaultFolder };
      saved.set(path, made);
      return made;
    }
  };

  return {
    settings: current,
    setLocation,
    setLinkedFolderWriting,

    requests: (): FileWriteRequest[] => [...pending.values()].map((entry) => entry.request),

    async respond(requestId: unknown, accept: unknown): Promise<void> {
      if (typeof requestId !== "string") throw new InvalidInputError("requestId must be text.");
      if (typeof accept !== "boolean") throw new InvalidInputError("accept must be true or false.");
      const entry = pending.get(requestId);
      if (!entry) return; // Already answered, e.g. in another window.
      const { request } = entry;
      if (request.kind === "linked-folder") {
        const { linkedFolderId, linkedFolderPath } = request;
        // A No that can't be kept, as on a full disk, still ends the saves waiting on it.
        if (!accept)
          entry.fail(new LinkedFolderWritesDeclinedError(linkedFolderId, linkedFolderPath));
        try {
          setLinkedFolderWriting(linkedFolderId, accept);
        } finally {
          if (!accept) finish(entry.key);
        }
      } else if (accept) {
        await setLocation(request.suggested);
      } else {
        finish(entry.key);
      }
    },

    /**
     * Whether the folder already holds a file of this name with exactly these bytes: a picture
     * named after its content is written once, however often an export links it (#1937).
     */
    async holds(folder: string, name: string, bytes: Uint8Array): Promise<boolean> {
      try {
        const path = join(await realFolder(folder), fileNameOf(name));
        return fingerprintOf(new Uint8Array(await readFile(path))) === fingerprintOf(bytes);
      } catch {
        return false;
      }
    },

    /**
     * Whether the file of this name in the folder holds bytes `matches` accepts: a picture
     * named after its content is linked rather than written (#1937).
     */
    async holdsMatching(
      folder: string,
      name: string,
      matches: (bytes: Uint8Array) => boolean,
    ): Promise<boolean> {
      try {
        const path = join(await realFolder(folder), fileNameOf(name));
        return matches(new Uint8Array(await readFile(path)));
      } catch {
        return false;
      }
    },

    /**
     * The file a save of `name` with exactly these bytes made in the Output location already, among
     * the names a save takes ("Tides.docx", "Tides 2.docx"…) that the folder holds; null when none
     * holds them. So the same bytes saved again are written once (#3751).
     */
    async alreadySaved(name: string, bytes: Uint8Array): Promise<SavedFile | null> {
      const chosen = location();
      let folder: string;
      try {
        folder = await realFolder(chosen ?? options.suggested);
      } catch {
        // No folder there to hold it: the save itself says why, or asks where new files go.
        return null;
      }
      // As a save refuses it: a link put in the chosen Output location's place leads elsewhere.
      if (chosen !== null && !isInside(chosen, folder)) return null;
      // The names the folder holds, so the look goes past one deleted since ("Tides.docx" gone,
      // "Tides 2.docx" the file saved before) without trying every name a save could take. Matched
      // as a folder that ignores case and composition matches them, as macOS and Windows do.
      const key = (each: string) => each.normalize("NFC").toLowerCase();
      let there: Map<string, string>;
      try {
        there = new Map((await readdir(folder)).map((each) => [key(each), each]));
      } catch (error) {
        // A folder it may not list holds no file it can tell is the one saved: the save says why.
        options.log.warn("output.alreadySaved", { code: codeOf(error) ?? String(error) });
        return null;
      }
      const wanted = fingerprintOf(bytes);
      for (const candidate of nameCandidates(fileNameOf(name))) {
        const listed = there.get(key(candidate));
        if (listed === undefined) continue;
        const path = join(folder, listed);
        let held: Uint8Array;
        try {
          // A link or a folder under the name is a name taken, as a save takes it, never a file it saved.
          const found = await lstat(path);
          if (!found.isFile()) continue;
          if (found.size !== bytes.length) continue;
          held = new Uint8Array(await readFile(path));
        } catch (error) {
          if (isGone(error)) continue;
          // A file it may not read isn't the one it saved.
          options.log.warn("output.alreadySaved", { code: codeOf(error) ?? String(error) });
          continue;
        }
        if (fingerprintOf(held) !== wanted) continue;
        const made = {
          path,
          name: listed,
          folder,
          defaulted: false,
          inDefaultFolder: await isDefaultFolder(folder),
        };
        saved.set(path, made);
        return made;
      }
      return null;
    },

    /**
     * Saves a new file: in the Output location (the default the first time),
     * or in `folder`, asking first where the User hasn't answered yet. Throws
     * `FileWriteCancelledError` if the default couldn't take it and they
     * chose no other, `LinkedFolderWritesDeclinedError`
     * if the folder is in a Linked folder they said no to, and
     * `InvalidInputError` if it leads anywhere else.
     */
    async save(file: NewFile): Promise<SavedFile> {
      const name = fileNameOf(file.name);
      return place(name, file, (folder) => {
        // Before the file exists, so a Linked folder can't index it as the User's.
        if (file.ownFile) options.recordOwnFile(file.data, file.ownFile, file.fromFolder);
        return writeNewFile(folder, name, file.data, file.exact === true);
      });
    },

    /**
     * Makes a new folder in the Output location, for the files of one export of several Notes
     * (#5078): under `name`, or the next free one, asking as `save` does.
     */
    makeFolder: (name: string): Promise<SavedFile> => {
      const safe = safeFileName(name, "Untitled");
      return place(safe, {}, (folder) => makeNewFolder(folder, safe));
    },

    /** The name `makeFolder` would take now. */
    folderNameFor: (name: string): Promise<string> =>
      freeFolderName(location() ?? options.suggested, safeFileName(name, "Untitled")),

    /**
     * Writes a file this session saved again, in place (#110), only while it still holds the bytes
     * of `wrote` and may be written, checked again right before the rename. `ownFile` records the
     * new bytes as IncarnaMind's, from that Folder's Note. Throws a plain-words problem naming the
     * file when it is gone or locked.
     */
    async rewrite(
      path: unknown,
      data: Uint8Array,
      wrote: string,
      ownFile: { kind: OwnFileKind; fromFolder: string | null } | null,
    ): Promise<{ kind: "written"; file: SavedFile; before: Uint8Array } | NotRewritten> {
      const file = savedFile(path);
      try {
        const before = await held(file.path, wrote);
        if (before.kind !== "held") return before;
        if (ownFile) options.recordOwnFile(data, ownFile.kind, ownFile.fromFolder);
        let refused: NotRewritten = { kind: "changed" };
        const replaced = await replaceFile(file.path, data, async () => {
          const still = await held(file.path, wrote);
          if (still.kind !== "held") refused = still;
          return still.kind === "held";
        });
        return replaced
          ? { kind: "written", file: { ...file, defaulted: false }, before: before.bytes }
          : refused;
      } catch (error) {
        throw fileProblem(file.name, error);
      }
    },

    /**
     * Deletes a file this session saved, only while it still holds the bytes of `wrote` and may be
     * written (#110); "gone" when it was deleted already.
     */
    async remove(
      path: unknown,
      wrote: string,
    ): Promise<{ kind: "removed" } | { kind: "gone" } | NotRewritten> {
      const file = savedFile(path);
      try {
        const now = await held(file.path, wrote);
        if (now.kind !== "held") return now;
        await rm(file.path);
      } catch (error) {
        if (!isGone(error)) throw fileProblem(file.name, error);
        saved.delete(file.path);
        return { kind: "gone" };
      }
      saved.delete(file.path);
      return { kind: "removed" };
    },

    /** Whether IncarnaMind saved this file since it started. */
    saved: (path: unknown): path is string => typeof path === "string" && saved.has(path),

    /** A Linked folder was unlinked: its answer goes with it, and saves waiting on it look again. */
    forgetLinkedFolder(linkedFolderId: string): void {
      const answered = answerOf(linkedFolderId) !== undefined;
      if (answered) {
        const at = now();
        db.run(
          `UPDATE linked_folder_writes SET deleted_at = ?, updated_at = ?
           WHERE linked_folder_id = ? AND deleted_at IS NULL`,
          [at, at, linkedFolderId],
        );
      }
      finish(`linked-folder:${linkedFolderId}`);
      if (answered) changed();
    },

    /** Fails every save still waiting, so nothing is left hanging after the core closes. */
    close(): void {
      for (const entry of pending.values()) entry.fail(new Error("IncarnaMind closed."));
      pending.clear();
    },
  };
}

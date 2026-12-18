import { lstat, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Logger } from "../core/adapters";
import { UnverifiedConversationFolderError } from "../core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
import {
  errorCode,
  fileMatchesManifest,
  isCandidateMirroredDir,
  isStrictlyInside,
  MANIFEST_FILE,
  type ManifestData,
  type ManifestEntry,
  mergeManifest,
  toSafeSegments,
} from "./conversationFilesIo";
import { type RecordedConversationDir, writeOwnerFileAtomic } from "./conversationFilesState";
import { verifyFileForOwnership } from "./conversationFilesVerifiedRemove";
import { isListedCopyTemp } from "./conversationFilesWritePieces";

function listedPaths(manifest: ManifestData): Map<string, ManifestEntry> {
  const listed = new Map<string, ManifestEntry>();
  for (const [rel, entry] of Object.entries(manifest.files)) {
    try {
      listed.set(toSafeSegments(rel).join("/"), entry);
    } catch {
      // A path no copy of ours is written to: nothing on disk can be its copy.
    }
  }
  return listed;
}

function listedDirs(listed: Map<string, ManifestEntry>): Set<string> {
  return new Set(
    [...listed.keys()].flatMap((rel) => {
      const parts = rel.split("/");
      return parts.slice(1).map((_, at) => parts.slice(0, at + 1).join("/"));
    }),
  );
}

/**
 * Whether a layout may take the library `manifest` names as its own and keep it exact, removing
 * whatever else is in it: the app's record names that library in `folder`, or each file in it is
 * at a path the manifest lists. A manifest alone, left by a Clear or a backup, names a library the
 * person may have added to (#4553).
 */
export async function mayAdoptLibrary(
  folder: string,
  manifest: ManifestData,
  recorded: RecordedConversationDir | null,
): Promise<boolean> {
  if (recorded?.folder === folder && recorded.libraryDir === manifest.libraryDir) return true;
  if (!isCandidateMirroredDir(manifest.libraryDir)) return false;
  const listed = listedPaths(manifest);
  const dirs = listedDirs(listed);
  const onlyListed = async (dir: string, rel: string): Promise<boolean> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!dirs.has(childRel) || !(await onlyListed(join(dir, entry.name), childRel)))
          return false;
      } else if (!entry.isFile()) {
        return false;
      } else if (
        childRel !== CONVERSATION_INDEX_FILE &&
        !isListedCopyTemp(listed, rel, entry.name) &&
        !listed.has(childRel)
      ) {
        return false;
      }
    }
    return true;
  };
  const library = join(folder, manifest.libraryDir);
  const info = await lstat(library).catch((error: unknown) => {
    expectedGone(error);
    return null;
  });
  if (!info) return true;
  // The layout replaces a link with a folder of its own and never follows it, so nothing behind
  // the link is touched.
  if (info.isSymbolicLink()) return true;
  return info.isDirectory() && (await onlyListed(library, ""));
}

function expectedGone(error: unknown, also: readonly string[] = []): void {
  const code = errorCode(error);
  if (code !== "ENOENT" && !also.includes(code ?? "")) throw error;
}

/**
 * Removes from the library `manifest` names each file that verifies, where it stands and without
 * following a link, as the copy the manifest lists, and each folder on a listed path that leaves
 * empty; a file or folder anyone else put there stays (#4553). A file verifies as the very file
 * written or by the content and size the manifest records, the index with our header too, so one
 * the person changed stays. The manifest is written back naming what is left. Resolves whether a
 * file that may be ours stayed.
 */
export async function removeOurCopies(folder: string, manifest: ManifestData): Promise<boolean> {
  if (!isCandidateMirroredDir(manifest.libraryDir)) return false;
  const library = join(folder, manifest.libraryDir);
  const realFolder = await realpath(folder).catch(() => null);
  const libraryInfo = await lstat(library).catch(() => null);
  if (!realFolder || !libraryInfo) return false;
  // Copies reached through a library that is a link stay readable from the folder, so it is named.
  if (libraryInfo.isSymbolicLink()) return true;
  const listed = listedPaths(manifest);
  const dirs = listedDirs(listed);
  const gone = new Set<string>();
  let kept = false;
  // Checked again just before each removal: the folder, or the library above it, may have become a
  // link to somewhere outside since the walk entered it.
  const stillInside = async (dir: string) => {
    const real = await realpath(dir).catch(() => null);
    return real !== null && isStrictlyInside(realFolder, real);
  };
  const removeIfOurs = async (dir: string, rel: string, name: string) => {
    const abs = join(dir, name);
    const isIndex = rel === CONVERSATION_INDEX_FILE;
    const expected = isIndex ? manifest.index : listed.get(rel);
    const verified = expected ? await verifyFileForOwnership(abs, expected, isIndex) : null;
    // The identity just read is checked again at once, so a file replaced since stays.
    const ours =
      isListedCopyTemp(listed, dirname(rel) === "." ? "" : dirname(rel), name) ||
      (verified !== null && (await fileMatchesManifest(abs, verified.contentKey, verified)));
    if (!ours || !(await stillInside(dir))) {
      kept = true;
      return;
    }
    await unlink(abs).catch((error: unknown) => expectedGone(error));
    gone.add(rel);
  };
  const walk = async (dir: string, rel: string): Promise<void> => {
    const info = await lstat(dir).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) return;
    const real = await realpath(dir).catch(() => null);
    if (!real || !isStrictlyInside(realFolder, real)) return;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!dirs.has(childRel)) continue;
        await walk(join(dir, entry.name), childRel);
        await rmdir(join(dir, entry.name)).catch((error: unknown) =>
          expectedGone(error, ["ENOTEMPTY", "EEXIST", "ENOTDIR"]),
        );
      } else if (
        entry.isFile() &&
        childRel !== CONVERSATION_INDEX_FILE &&
        (listed.has(childRel) || isListedCopyTemp(listed, rel, entry.name))
      ) {
        await removeIfOurs(dir, childRel, entry.name);
      }
    }
  };
  try {
    await walk(library, "");
    // The index goes last, once every copy that verifies is gone: a copy that couldn't be removed
    // throws before it, so the index still shows the next layout or Clear that copy is ours. A
    // copy changed since it was written is the person's now and doesn't hold it back (#4553).
    const indexLeft = await lstat(join(library, CONVERSATION_INDEX_FILE)).then(
      () => true,
      (error: unknown) => {
        expectedGone(error, ["ENOTDIR"]);
        return false;
      },
    );
    if (indexLeft) await removeIfOurs(library, CONVERSATION_INDEX_FILE, CONVERSATION_INDEX_FILE);
    await rmdir(library).catch((error: unknown) =>
      expectedGone(error, ["ENOTEMPTY", "EEXIST", "ENOTDIR"]),
    );
  } finally {
    const left = Object.fromEntries(
      Object.entries(manifest.files).filter(([rel]) => !gone.has(rel)),
    );
    const { index: _index, ...rest } = manifest;
    const named = gone.has(CONVERSATION_INDEX_FILE) ? rest : manifest;
    await writeOwnerFileAtomic(
      join(folder, MANIFEST_FILE),
      JSON.stringify(mergeManifest(manifest, { ...named, files: left })),
    );
  }
  return kept;
}

/**
 * Removes our copies for a Clear: a copy that can't be removed yet stays named by the manifest, and
 * the User is told the folder in plain words, never a raw error code (#4553).
 */
export function clearOurCopies(
  folder: string,
  manifest: ManifestData,
  log?: Logger,
): Promise<boolean> {
  return removeOurCopies(folder, manifest).catch((error: unknown) => {
    log?.warn("agents.conversationFiles.clearCopiesFailed", {
      error: errorCode(error) ?? "unknown",
    });
    throw new UnverifiedConversationFolderError(folder, { cause: error });
  });
}

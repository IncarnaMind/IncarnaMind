import { type Dirent, constants as fsConstants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
} from "../core/agents/conversationFilesFormat";
import {
  errorCode,
  fileMatchesManifest,
  isCandidateMirroredDir,
  isStrictlyInside,
  type ManifestData,
  toSafeSegments,
} from "./conversationFilesIo";
import type { ConversationFilesState } from "./conversationFilesState";

/** Creates a FIFO async queue keyed by string id or canonical folder path (#4392). */
export function createKeyedQueue() {
  const chains = new Map<string, Promise<void>>();
  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const prev = chains.get(key) ?? Promise.resolve();
    const run = prev.then(task, task);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    chains.set(key, settled);
    void settled.then(() => {
      if (chains.get(key) === settled) chains.delete(key);
    });
    return run;
  };
}

/** Resolves a stable canonical folder key even before the leaf directory is created (#4392). */
export async function canonicalFolderKey(folder: string): Promise<string> {
  const existing = await realpath(folder).catch(() => null);
  if (existing) return existing;
  const parent = await realpath(dirname(folder)).catch(() => null);
  return parent ? join(parent, basename(folder)) : folder;
}

/** Re-marks `pendingClear` after a folder-removal failure if the subfolder still exists (#4392). */
export async function markPendingClearIfStillPresent(
  state: ConversationFilesState,
  key: string,
  ownFolder: string,
  libraryDir: string,
  readLibraryDir: () => Promise<string | undefined>,
): Promise<void> {
  const dirName = libraryDir || (await readLibraryDir());
  if (!dirName) return;
  const stillExists = await lstat(join(ownFolder, dirName))
    .then(() => true)
    .catch(() => false);
  if (stillExists) {
    await state
      .markPendingClear(key, { folder: ownFolder, libraryDir: dirName })
      .catch(() => undefined);
  }
}

/**
 * Verifies that an unrecorded in-folder manifest genuinely owns the mirrored subfolder before
 * removing it without an app-data record (#4392): requires a candidate mirrored directory name,
 * a real non-symlink directory strictly inside `folder`, a matching `INDEX.txt` entry, and that
 * every file and subdirectory inside matches what the manifest lists.
 */
export async function verifyManifestOwnsDir(
  folder: string,
  manifest: ManifestData,
): Promise<boolean> {
  if (!isCandidateMirroredDir(manifest.libraryDir)) return false;
  if (!manifest.index) return false;
  const target = join(folder, manifest.libraryDir);
  let targetInfo: Awaited<ReturnType<typeof lstat>>;
  try {
    targetInfo = await lstat(target);
  } catch {
    return false;
  }
  if (targetInfo.isSymbolicLink() || !targetInfo.isDirectory()) return false;
  let realFolder: string;
  let realTarget: string;
  try {
    realFolder = await realpath(folder);
    realTarget = await realpath(target);
  } catch {
    return false;
  }
  if (!isStrictlyInside(realFolder, realTarget)) return false;

  const indexPath = join(target, CONVERSATION_INDEX_FILE);
  if (!(await fileMatchesManifest(indexPath, manifest.index.contentKey, manifest.index))) {
    return false;
  }

  const allowedDirs = new Set<string>();
  const normalizedFiles = new Map<string, (typeof manifest.files)[string]>();
  for (const [relPath, entry] of Object.entries(manifest.files)) {
    let segments: string[];
    try {
      segments = toSafeSegments(relPath);
    } catch {
      return false;
    }
    const norm = segments.join("/");
    normalizedFiles.set(norm, entry);
    for (let i = 1; i < segments.length; i += 1) {
      allowedDirs.add(segments.slice(0, i).join("/"));
    }
  }

  const walk = async (absDir: string, relPrefix: string): Promise<boolean> => {
    let entries: Dirent[];
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch (error: unknown) {
      return errorCode(error) === "ENOENT";
    }
    for (const entry of entries) {
      const name = String(entry.name);
      const rel = relPrefix === "" ? name : `${relPrefix}/${name}`;
      const abs = join(absDir, name);
      if (entry.isSymbolicLink()) return false;
      if (entry.isDirectory()) {
        if (!allowedDirs.has(rel)) return false;
        if (!(await walk(abs, rel))) return false;
        continue;
      }
      if (!entry.isFile()) return false;
      if (rel === CONVERSATION_INDEX_FILE) continue;
      const expected = normalizedFiles.get(rel);
      if (!expected) return false;
      if (!(await fileMatchesManifest(abs, expected.contentKey, expected))) return false;
    }
    return true;
  };

  return walk(target, "");
}

const INDEX_HEADER_BYTES = Buffer.from(CONVERSATION_INDEX_HEADER, "utf8");
const HEADER_READ_FLAGS =
  fsConstants.O_RDONLY |
  (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0) |
  (typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0);

/**
 * Returns the path the User should inspect when a mirrored copy could not be cleared (#4392):
 * for a symbolic link pointing to an existing directory, returns the resolved target folder where
 * the copies actually sit instead of the link path inside app data.
 */
export async function noticeFolderPath(folder: string): Promise<string> {
  try {
    const info = await lstat(folder);
    if (!info.isSymbolicLink()) return folder;
    const realTarget = await realpath(folder);
    const targetInfo = await lstat(realTarget);
    return !targetInfo.isSymbolicLink() && targetInfo.isDirectory() ? realTarget : folder;
  } catch {
    return folder;
  }
}

/** True when `targetDir` is absent on disk (`ENOENT`/`ENOTDIR`). */
export async function isSubfolderAbsent(folder: string, name: string): Promise<boolean> {
  try {
    await lstat(join(folder, name));
    return false;
  } catch (error: unknown) {
    const code = errorCode(error);
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

/**
 * Verifies `targetDir` is a real non-symlink directory inside `realFolder` whose regular
 * non-symlink `INDEX.txt` starts with `CONVERSATION_INDEX_HEADER` (#4392).
 */
export async function hasOurIndexHeader(targetDir: string, realFolder: string): Promise<boolean> {
  try {
    const dirInfo = await lstat(targetDir);
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return false;
    const realTarget = await realpath(targetDir);
    if (!isStrictlyInside(realFolder, realTarget)) return false;
    const indexPath = join(targetDir, CONVERSATION_INDEX_FILE);
    const indexInfo = await lstat(indexPath);
    if (indexInfo.isSymbolicLink() || !indexInfo.isFile()) return false;
    const handle = await open(indexPath, HEADER_READ_FLAGS);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < INDEX_HEADER_BYTES.length) return false;
      const buf = Buffer.allocUnsafe(INDEX_HEADER_BYTES.length);
      let filled = 0;
      while (filled < INDEX_HEADER_BYTES.length) {
        const { bytesRead } = await handle.read(
          buf,
          filled,
          INDEX_HEADER_BYTES.length - filled,
          filled,
        );
        if (bytesRead === 0) return false;
        filled += bytesRead;
      }
      return buf.equals(INDEX_HEADER_BYTES);
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

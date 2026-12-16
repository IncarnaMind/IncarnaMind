import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Logger } from "../core/adapters";
import { UnverifiedConversationFolderError } from "../core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
} from "../core/agents/conversationFilesFormat";
import {
  errorCode,
  isCandidateMirroredDir,
  isStrictlyInside,
  MANIFEST_FILE,
  type ManifestData,
} from "./conversationFilesIo";
import type { ConversationFilesState } from "./conversationFilesState";
import { verifyManifestOwnsDirWithIds } from "./conversationFilesVerifiedRemove";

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
 * every file and subdirectory inside matches what the manifest lists (by stat identity or SHA-256).
 */
export async function verifyManifestOwnsDir(
  folder: string,
  manifest: ManifestData,
): Promise<boolean> {
  return (
    (await verifyManifestOwnsDirWithIds(folder, manifest, { requireManifestFile: false })) !== null
  );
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

/** Verifies a conversation folder before syncing: refuses symlinks, non-dirs, and paths outside `root`. */
export async function verifySyncConversationDir(
  folder: string,
  root?: string | null,
): Promise<string | null> {
  try {
    const info = await lstat(folder);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error("Conversation folder is not a real directory.");
    }
    const realFolder = await realpath(folder);
    if (root) {
      const realRoot = await realpath(root);
      if (!isStrictlyInside(realRoot, realFolder)) {
        throw new Error("Conversation folder is outside the conversations root.");
      }
    }
    return realFolder;
  } catch (error: unknown) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  if (root) {
    const realRoot = await realpath(root).catch(() => null);
    if (realRoot) {
      let ancestor = dirname(folder);
      while (ancestor && ancestor !== dirname(ancestor)) {
        try {
          const info = await lstat(ancestor);
          if (info.isSymbolicLink() || !info.isDirectory()) {
            throw new Error("Conversation folder parent is not a real directory.");
          }
          const realAncestor = await realpath(ancestor);
          const resolvedTarget = resolve(realAncestor, relative(ancestor, folder));
          if (!isStrictlyInside(realRoot, resolvedTarget)) {
            throw new Error("Conversation folder is outside the conversations root.");
          }
          break;
        } catch (error: unknown) {
          if (errorCode(error) !== "ENOENT") throw error;
          ancestor = dirname(ancestor);
        }
      }
    }
  }
  return null;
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

/**
 * Settles a clear that failed (#4392): while one of `folders` still holds copies of ours, the error
 * names it so the User is told where they stay; with nothing left, it is only logged.
 */
export async function failedClear(
  error: unknown,
  folders: readonly (string | null)[],
  log?: Logger,
): Promise<void> {
  if (error instanceof UnverifiedConversationFolderError) throw error;
  for (const folder of folders) {
    if (folder && (await holdsCopies(folder))) {
      throw new UnverifiedConversationFolderError(await noticeFolderPath(folder), { cause: error });
    }
  }
  log?.warn("agents.conversationFiles.clearFailedNothingLeft", {
    error: errorCode(error) ?? "unknown",
  });
}

async function holdsCopies(folder: string): Promise<boolean> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) =>
    errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR" ? [] : null,
  );
  // A folder that can't be read may still hold them.
  if (entries === null) return true;
  return entries.some(
    (entry) =>
      entry.name === MANIFEST_FILE || (entry.isDirectory() && isCandidateMirroredDir(entry.name)),
  );
}

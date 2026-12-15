import { lstat, realpath, rm, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Logger } from "../core/adapters";
import { errorCode, isSafeSingleSegment, MANIFEST_FILE } from "./conversationFilesIo";
import type { RecordedConversationDir } from "./conversationFilesState";

function isStrictlyInside(realParent: string, realChild: string): boolean {
  const rel = relative(realParent, realChild);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith("../") &&
    !rel.startsWith("..\\") &&
    !isAbsolute(rel)
  );
}

async function sameRealDir(candidate: string, realTarget: string): Promise<boolean> {
  try {
    const info = await lstat(candidate);
    if (info.isSymbolicLink() || !info.isDirectory()) return false;
    return (await realpath(candidate)) === realTarget;
  } catch {
    return false;
  }
}

export type SafeDirCheck =
  | { readonly ok: true; readonly realFolder: string }
  | { readonly ok: false; readonly reason: "missing" | "not-directory" | "outside-root" };

/** Verifies `folder` is a real non-symlink directory strictly inside `root` (when given) (#4392). */
export async function verifySafeConversationDir(
  folder: string,
  root?: string | null,
): Promise<SafeDirCheck> {
  try {
    const info = await lstat(folder);
    if (info.isSymbolicLink() || !info.isDirectory()) return { ok: false, reason: "not-directory" };
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, reason: "missing" };
    throw error;
  }
  const realFolder = await realpath(folder);
  if (root) {
    let realRoot: string;
    try {
      realRoot = await realpath(root);
    } catch (error: unknown) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, reason: "outside-root" };
      throw error;
    }
    if (!isStrictlyInside(realRoot, realFolder)) return { ok: false, reason: "outside-root" };
  }
  return { ok: true, realFolder };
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

/** Removes our owned subfolder safely: unlinks a symlink itself without touching its target (#4392). */
export async function removeOwnedSubfolder(
  folder: string,
  ownedDir: string,
  realFolder: string,
): Promise<void> {
  if (!isSafeSingleSegment(ownedDir)) return;
  const target = join(folder, ownedDir);
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(target);
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    await unlink(target);
    return;
  }
  const realTarget = await realpath(target);
  if (!isStrictlyInside(realFolder, realTarget)) return;
  await rm(target, { recursive: true, force: true });
}

/** Removes our in-folder manifest safely without following symlinks (#4392). */
export async function removeManifestFile(folder: string): Promise<void> {
  const manifestPath = join(folder, MANIFEST_FILE);
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(manifestPath);
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    await unlink(manifestPath);
    return;
  }
  await rm(manifestPath, { recursive: true, force: true });
}

/**
 * Removes a mirrored folder recorded by our app-data record or valid in-folder manifest (#4392).
 * Never follows symlinks or deletes outside `root`; removes the subfolder before the manifest;
 * ignores unreadable in-folder records when no app-data record claims the folder.
 */
export async function removeMirroredFolder(
  folder: string,
  recorded: RecordedConversationDir | null | undefined,
  readManifest: (folder: string) => Promise<string | null>,
  options?: {
    readonly root?: string | null;
    readonly expectedFolder?: string | null;
    readonly log?: Logger;
  },
): Promise<void> {
  const checked = await verifySafeConversationDir(folder, options?.root);
  if (!checked.ok) {
    if (checked.reason !== "missing") {
      options?.log?.warn("agents.conversationFiles.skipUnsafeFolder", { reason: checked.reason });
    }
    return;
  }
  if (
    !options?.root &&
    options?.expectedFolder &&
    options.expectedFolder !== folder &&
    !(await sameRealDir(options.expectedFolder, checked.realFolder))
  ) {
    options.log?.warn("agents.conversationFiles.skipUnsafeFolder", { reason: "outside-expected" });
    return;
  }
  const recordedOwned =
    recorded &&
    isSafeSingleSegment(recorded.libraryDir) &&
    (recorded.folder === folder || (await sameRealDir(recorded.folder, checked.realFolder)))
      ? recorded.libraryDir
      : null;
  const ownedDir = recordedOwned ?? (await readManifest(folder));
  if (!ownedDir) return;
  await removeOwnedSubfolder(folder, ownedDir, checked.realFolder);
  await removeManifestFile(folder);
}

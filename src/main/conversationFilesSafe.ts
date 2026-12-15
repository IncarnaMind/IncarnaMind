import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir, realpath, rm, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Logger } from "../core/adapters";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../core/agents/conversationFilesFormat";
import { errorCode, isSafeSingleSegment, MANIFEST_FILE } from "./conversationFilesIo";
import type { RecordedConversationDir } from "./conversationFilesState";

const READ_PREFIX_FLAGS =
  fsConstants.O_RDONLY |
  (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0) |
  (typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0);

const INDEX_HEADER_BYTES = Buffer.from(`${CONVERSATION_INDEX_HEADER}\n`, "utf8");
const FALLBACK_DIR_PATTERN = new RegExp(`^${CONVERSATION_LIBRARY_FALLBACK_DIR}-\\d+$`);

const isCandidateMirroredDir = (name: string): boolean =>
  name === CONVERSATION_LIBRARY_DIR ||
  name === CONVERSATION_LIBRARY_FALLBACK_DIR ||
  FALLBACK_DIR_PATTERN.test(name);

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

async function hasOurIndexHeader(indexPath: string): Promise<boolean> {
  try {
    const info = await lstat(indexPath);
    if (info.isSymbolicLink() || !info.isFile() || info.size < INDEX_HEADER_BYTES.length) {
      return false;
    }
  } catch {
    return false;
  }
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(indexPath, READ_PREFIX_FLAGS);
  } catch {
    return false;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < INDEX_HEADER_BYTES.length) return false;
    const buf = Buffer.allocUnsafe(INDEX_HEADER_BYTES.length);
    let offset = 0;
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset);
      if (bytesRead === 0) return false;
      offset += bytesRead;
    }
    return buf.equals(INDEX_HEADER_BYTES);
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

/** Distinguishes an orphaned mirrored folder of ours from a User's own `library/` via exact `INDEX.txt` header (#4392). */
async function isOurOrphanSubdir(
  folder: string,
  name: string,
  realFolder: string,
): Promise<boolean> {
  const candidate = join(folder, name);
  try {
    const info = await lstat(candidate);
    if (info.isSymbolicLink() || !info.isDirectory()) return false;
    const realCandidate = await realpath(candidate);
    if (!isStrictlyInside(realFolder, realCandidate)) return false;
  } catch {
    return false;
  }
  return hasOurIndexHeader(join(candidate, CONVERSATION_INDEX_FILE));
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

export type ManifestLookupResult =
  | { readonly kind: "ok"; readonly libraryDir: string }
  | { readonly kind: "missing" | "invalid" | "error" };

/**
 * Removes mirrored folders owned by our app-data record, valid in-folder manifest, or verified
 * orphaned `INDEX.txt` header (#4392). Never follows symlinks or deletes outside `root` or a
 * User's own `library/`; logs ambiguous folders beside junk manifests and leaves them untouched.
 */
export async function removeMirroredFolder(
  folder: string,
  recorded: RecordedConversationDir | null | undefined,
  readManifest: (folder: string) => Promise<ManifestLookupResult>,
  options?: {
    readonly root?: string | null;
    readonly expectedFolder?: string | null;
    readonly manifestOnly?: boolean;
    readonly log?: Logger;
  },
): Promise<void> {
  if (!options?.root && !options?.expectedFolder) {
    options?.log?.warn("agents.conversationFiles.skipUnsafeFolder", {
      reason: "unknown-root-and-folder",
    });
    return;
  }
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
  const manifest = await readManifest(folder);
  const manifestOwned = manifest.kind === "ok" ? manifest.libraryDir : null;
  const removed = new Set<string>();
  for (const name of [recordedOwned, manifestOwned]) {
    if (!name || removed.has(name)) continue;
    await removeOwnedSubfolder(folder, name, checked.realFolder);
    removed.add(name);
  }
  let sawUnverified = false;
  if (!options?.manifestOnly) {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (removed.has(entry.name) || !isCandidateMirroredDir(entry.name)) continue;
      if (await isOurOrphanSubdir(folder, entry.name, checked.realFolder)) {
        await removeOwnedSubfolder(folder, entry.name, checked.realFolder);
        removed.add(entry.name);
      } else if (manifest.kind === "invalid" && removed.size === 0) {
        sawUnverified = true;
      }
    }
  }
  if (removed.size > 0) {
    await removeManifestFile(folder);
  } else if (sawUnverified) {
    options?.log?.warn("agents.conversationFiles.ambiguousOrphan", {
      reason: "unverified-subfolder",
    });
  }
}

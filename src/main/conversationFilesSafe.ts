import { lstat, readdir, realpath, rm, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import type { Logger } from "../core/adapters";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
import {
  errorCode,
  isCandidateMirroredDir,
  isSafeSingleSegment,
  isStrictlyInside,
  MANIFEST_FILE,
} from "./conversationFilesIo";
import type { RecordedConversationDir } from "./conversationFilesState";
import { hasOurIndexHeader, isSubfolderAbsent } from "./conversationFilesVerify";

export { isCandidateMirroredDir, isStrictlyInside };

async function sameRealDir(candidate: string, realTarget: string): Promise<boolean> {
  try {
    const info = await lstat(candidate);
    if (info.isSymbolicLink() || !info.isDirectory()) return false;
    return (await realpath(candidate)) === realTarget;
  } catch {
    return false;
  }
}

export type MirrorRemovalResult = "removed" | "already-absent" | "skipped";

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

/** True when `folder` passes the same safety boundary check `removeMirroredFolder` enforces (#4392). */
export async function canSafelyClearDir(
  folder: string,
  root?: string | null,
  expectedFolder?: string | null,
): Promise<boolean> {
  if (!root && !expectedFolder) return false;
  const checked = await verifySafeConversationDir(folder, root);
  if (!checked.ok) return checked.reason === "missing";
  if (
    expectedFolder &&
    expectedFolder !== folder &&
    !(await sameRealDir(expectedFolder, checked.realFolder))
  ) {
    return false;
  }
  return true;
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
): Promise<MirrorRemovalResult> {
  if (!isSafeSingleSegment(ownedDir)) return "skipped";
  const target = join(folder, ownedDir);
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(target);
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return "already-absent";
    throw error;
  }
  if (info.isSymbolicLink()) {
    await unlink(target);
    return "removed";
  }
  if (!info.isDirectory()) return "skipped";
  const realTarget = await realpath(target);
  if (!isStrictlyInside(realFolder, realTarget)) return "skipped";
  await rm(target, { recursive: true, force: true });
  return "removed";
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
  | {
      readonly kind: "ok";
      readonly libraryDir: string;
      readonly verifiedForUnrecorded?: boolean;
      readonly removeVerified?: () => Promise<MirrorRemovalResult>;
    }
  | { readonly kind: "missing" | "invalid" | "error" };

/**
 * Removes mirrored folders owned ONLY by our app-data record or valid in-folder manifest (#4392).
 * A subfolder with neither is never removed regardless of its `INDEX.txt`; it is logged once
 * without names when ambiguous. Returns `"removed"`, `"already-absent"`, or `"skipped"`.
 */
export async function removeMirroredFolder(
  folder: string,
  recorded: RecordedConversationDir | null | undefined,
  readManifest: (folder: string) => Promise<ManifestLookupResult>,
  options?: {
    readonly root?: string | null;
    readonly expectedFolder?: string | null;
    readonly manifestOnly?: boolean;
    readonly shouldAbort?: () => boolean;
    readonly loggedUnverifiedFolders?: Set<string>;
    readonly logAmbiguousOrphans?: boolean;
    readonly log?: Logger;
  },
): Promise<MirrorRemovalResult> {
  if (options?.shouldAbort?.()) return "skipped";
  if (!options?.root && !options?.expectedFolder) {
    options?.log?.warn("agents.conversationFiles.skipUnsafeFolder", {
      reason: "unknown-root-and-folder",
    });
    return "skipped";
  }
  const checked = await verifySafeConversationDir(folder, options?.root);
  if (!checked.ok) {
    if (checked.reason === "missing") return "already-absent";
    if (!options?.loggedUnverifiedFolders?.has(folder)) {
      options?.loggedUnverifiedFolders?.add(folder);
      options?.log?.warn("agents.conversationFiles.skipUnsafeFolder", { reason: checked.reason });
    }
    return "skipped";
  }
  if (
    options?.expectedFolder &&
    options.expectedFolder !== folder &&
    !(await sameRealDir(options.expectedFolder, checked.realFolder))
  ) {
    if (!options.loggedUnverifiedFolders?.has(checked.realFolder)) {
      options.loggedUnverifiedFolders?.add(checked.realFolder);
      options.log?.warn("agents.conversationFiles.skipUnsafeFolder", {
        reason: "outside-expected",
      });
    }
    return "skipped";
  }
  const matchesOwnFolder = Boolean(options?.expectedFolder);
  const recordedMatches = Boolean(
    recorded &&
      isCandidateMirroredDir(recorded.libraryDir) &&
      (recorded.folder === folder || (await sameRealDir(recorded.folder, checked.realFolder))),
  );
  const manifest = await readManifest(folder);
  let recordedOwned: string | null = null;
  let recordedAbsent = false;
  if (recorded && recordedMatches) {
    const manifestVerifiesRecorded =
      manifest.kind === "ok" &&
      manifest.libraryDir === recorded.libraryDir &&
      manifest.verifiedForUnrecorded === true;
    if (
      matchesOwnFolder ||
      manifestVerifiesRecorded ||
      (await hasOurIndexHeader(join(folder, recorded.libraryDir), checked.realFolder))
    ) {
      recordedOwned = recorded.libraryDir;
    } else if (await isSubfolderAbsent(folder, recorded.libraryDir)) {
      recordedAbsent = true;
    } else if (!options?.loggedUnverifiedFolders?.has(checked.realFolder)) {
      options?.loggedUnverifiedFolders?.add(checked.realFolder);
      options?.log?.warn("agents.conversationFiles.skipUnsafeFolder", {
        reason: "unverified-recorded",
      });
    }
  }
  const manifestOwned =
    manifest.kind === "ok" &&
    (recordedOwned === manifest.libraryDir || manifest.verifiedForUnrecorded === true)
      ? manifest.libraryDir
      : null;
  if (options?.shouldAbort?.()) return "skipped";
  const visited = new Set<string>();
  let anyRemoved = false;
  let anySkipped = false;
  let manifestRemovedByVerified = false;
  for (const name of [recordedOwned, manifestOwned]) {
    if (!name || visited.has(name)) continue;
    if (options?.shouldAbort?.()) return "skipped";
    const verifiedRemove =
      name !== recordedOwned && manifest.kind === "ok" ? manifest.removeVerified : undefined;
    const outcome = verifiedRemove
      ? await verifiedRemove()
      : await removeOwnedSubfolder(folder, name, checked.realFolder);
    visited.add(name);
    if (outcome === "removed") {
      anyRemoved = true;
      if (verifiedRemove) manifestRemovedByVerified = true;
    } else if (outcome === "skipped") {
      anySkipped = true;
    }
  }
  let sawUnverified = false;
  if (!options?.manifestOnly && options?.logAmbiguousOrphans !== false) {
    if (
      !anyRemoved &&
      (manifest.kind === "invalid" || (manifest.kind === "ok" && manifestOwned === null))
    ) {
      sawUnverified = true;
    }
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (visited.has(entry.name) || !isCandidateMirroredDir(entry.name)) continue;
      const hasIndex = await lstat(join(folder, entry.name, CONVERSATION_INDEX_FILE))
        .then(() => true)
        .catch(() => false);
      if (hasIndex || (manifest.kind === "invalid" && !anyRemoved)) {
        sawUnverified = true;
      }
    }
  }
  if (!manifestRemovedByVerified && !anySkipped && (anyRemoved || manifestOwned !== null)) {
    await removeManifestFile(folder);
  }
  if (sawUnverified) {
    if (!options?.loggedUnverifiedFolders?.has(checked.realFolder)) {
      options?.loggedUnverifiedFolders?.add(checked.realFolder);
      options?.log?.warn("agents.conversationFiles.ambiguousOrphan", {
        reason: "unverified-subfolder",
      });
    }
  }
  if (anySkipped) return "skipped";
  if (recorded && !recordedOwned && !recordedAbsent && !anyRemoved) return "skipped";
  if (anyRemoved) return "removed";
  return "already-absent";
}

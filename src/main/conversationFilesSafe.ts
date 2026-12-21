import { lstat, readdir, realpath, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/adapters";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
import { removeCheckRulesFile } from "./conversationFilesCheckRules";
import {
  errorCode,
  isCandidateMirroredDir,
  isSafeSingleSegment,
  isStrictlyInside,
  MANIFEST_FILE,
} from "./conversationFilesIo";
import { holdsOurFiles } from "./conversationFilesLeft";
import type { RecordedConversationDir } from "./conversationFilesState";
import {
  hasOurIndexHeader,
  isSubfolderAbsent,
  verifySyncConversationDir,
} from "./conversationFilesVerify";

export { isCandidateMirroredDir, isStrictlyInside, verifySyncConversationDir };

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
      /** Removes the copies that verify one by one; resolves whether one of ours had to stay. */
      readonly removeOurs?: () => Promise<boolean>;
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
    /** Told when a library folder shown to be ours still holds a file, and the folder wasn't skipped (#4392). */
    readonly onLeft?: (folder: string) => void;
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
  let verifiedRemoveSkipped = false;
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
      if (verifiedRemove) verifiedRemoveSkipped = true;
    }
  }
  // A library the manifest names but can't show is wholly ours loses only its own copies: the
  // person's files stay, and its manifest goes with the last copy (#4553).
  let oursKept = false;
  let oursGone = false;
  if (
    manifest.kind === "ok" &&
    manifest.removeOurs &&
    !options?.manifestOnly &&
    !visited.has(manifest.libraryDir)
  ) {
    if (options?.shouldAbort?.()) return "skipped";
    visited.add(manifest.libraryDir);
    oursKept = await manifest.removeOurs();
    oursGone = !oursKept;
  }
  let sawUnverified = false;
  let left = verifiedRemoveSkipped || oursKept;
  const logs = options?.logAmbiguousOrphans !== false;
  if (!options?.manifestOnly && (logs || options?.onLeft)) {
    if (
      verifiedRemoveSkipped ||
      (!anyRemoved &&
        (manifest.kind === "invalid" || (manifest.kind === "ok" && manifestOwned === null)))
    ) {
      sawUnverified = true;
    }
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (visited.has(entry.name) || !isCandidateMirroredDir(entry.name)) continue;
      const library = join(folder, entry.name);
      const hasIndex = await lstat(join(library, CONVERSATION_INDEX_FILE))
        .then(() => true)
        .catch(() => false);
      if (hasIndex || (manifest.kind === "invalid" && !anyRemoved)) {
        sawUnverified = true;
      }
      if (!left && options?.onLeft) {
        const byManifest = manifest.kind === "ok" && manifest.libraryDir === entry.name;
        left = await holdsOurFiles(library, byManifest, checked.realFolder);
      }
    }
  }
  // The manifest is what shows a library it names is ours: it stays while that library does, so
  // the next clear still says where it is, and goes once the library has (#4392).
  const named =
    manifest.kind === "ok" &&
    (await lstat(join(folder, manifest.libraryDir)).then(
      () => true,
      () => false,
    ));
  const namesKept =
    oursKept || (named && manifest.kind === "ok" && !visited.has(manifest.libraryDir));
  const namesGone = manifest.kind === "ok" && !named;
  if (
    !manifestRemovedByVerified &&
    !anySkipped &&
    !namesKept &&
    (anyRemoved || manifestOwned !== null || namesGone || oursGone)
  ) {
    await removeManifestFile(folder);
  }
  if (!anySkipped && !options?.manifestOnly && (await removeCheckRulesFile(folder, options?.log)))
    anyRemoved = true;
  if (sawUnverified && logs) {
    if (!options?.loggedUnverifiedFolders?.has(checked.realFolder)) {
      options?.loggedUnverifiedFolders?.add(checked.realFolder);
      options?.log?.warn("agents.conversationFiles.ambiguousOrphan", {
        reason: "unverified-subfolder",
      });
    }
  }
  if (anySkipped) return "skipped";
  if (recorded && !recordedOwned && !recordedAbsent && !anyRemoved) return "skipped";
  // A skipped folder is already told by its caller; this one is not, yet still holds files of ours.
  if (left) options?.onLeft?.(folder);
  return anyRemoved ? "removed" : "already-absent";
}

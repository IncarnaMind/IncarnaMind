import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Logger } from "../core/adapters";
import {
  errorCode,
  isCandidateMirroredDir,
  isStrictlyInside,
  type ManifestData,
} from "./conversationFilesIo";
import type { MirrorRemovalResult, SafeDirCheck } from "./conversationFilesSafe";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";
import {
  removeVerifiedSubfolder,
  type VerifiedMirroredFolder,
  verifyManifestOwnsDirWithIds,
} from "./conversationFilesVerifiedRemove";
import { folderQueueKey, type KeyedQueue } from "./conversationFilesVerify";

/** Consecutive safety-skip failures before an un-clearable record is verified or settled (#4392). */
export const MAX_UNSAFE_RECORD_SKIPS = 3;

export interface UnsafeFolderVerifier {
  readManifest(
    folder: string,
    recorded: Pick<RecordedConversationDir, "fileCount" | "manifestBytes">,
  ): Promise<
    | { readonly kind: "ok"; readonly manifest: ManifestData }
    | { readonly kind: "missing" | "invalid" }
    | { readonly kind: "error"; readonly error: Error }
  >;
  verify?(folder: string, manifest: ManifestData): Promise<VerifiedMirroredFolder | null>;
  removeVerified?(folder: string, verified: VerifiedMirroredFolder): Promise<MirrorRemovalResult>;
}

async function keepUnsafeFolderVisible(
  deps: {
    readonly state: ConversationFilesState;
    readonly loggedUnverifiedFolders?: Set<string>;
    readonly log?: Logger;
  },
  key: string,
  recorded: RecordedConversationDir,
  dirReason: "outside-root" | "not-directory",
  reason: "unverified" | "unreachable",
  mustRestore?: boolean,
): Promise<MirrorRemovalResult> {
  if (mustRestore || (recorded.unsafeSkipCount ?? 0) < MAX_UNSAFE_RECORD_SKIPS) {
    await deps.state.set(key, { ...recorded, unsafeSkipCount: MAX_UNSAFE_RECORD_SKIPS });
  }
  const prefix = dirReason === "outside-root" ? "outside-root" : "unsafe-folder";
  const event =
    dirReason === "outside-root"
      ? "agents.conversationFiles.outsideRootUnverified"
      : "agents.conversationFiles.unsafeFolderUnverified";
  const logKey = `${prefix}:${recorded.folder}`;
  if (!deps.loggedUnverifiedFolders?.has(logKey)) {
    deps.loggedUnverifiedFolders?.add(logKey);
    deps.log?.warn(event, {
      reason,
      folderId: basename(recorded.folder),
    });
  }
  return "skipped";
}

async function isOwnedByAnotherKey(
  deps: {
    readonly state: ConversationFilesState;
    readonly knownFolders: Map<string, string>;
  },
  key: string,
  realTarget: string,
): Promise<boolean> {
  for (const [otherKey, otherFolder] of deps.knownFolders.entries()) {
    if (otherKey === key) continue;
    if (otherFolder === realTarget) return true;
    const otherReal = await lstat(otherFolder)
      .then((info) => (info.isSymbolicLink() ? null : realpath(otherFolder)))
      .catch(() => null);
    if (otherReal === realTarget) return true;
  }
  const all = await deps.state.all().catch(() => []);
  for (const other of all) {
    if (other.key === key) continue;
    if (other.entry.folder === realTarget) return true;
    const otherReal = await lstat(other.entry.folder)
      .then((info) => (info.isSymbolicLink() ? null : realpath(other.entry.folder)))
      .catch(() => null);
    if (otherReal === realTarget) return true;
  }
  return false;
}

async function resolveTargetForVerification(
  folder: string,
  root: string | null,
): Promise<
  | { readonly kind: "dir"; readonly realTarget: string; readonly isSymlink: boolean }
  | { readonly kind: "absent" }
  | { readonly kind: "unverified" | "unreachable" }
> {
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(folder);
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
    return { kind: "unreachable" };
  }
  if (info.isSymbolicLink()) {
    try {
      if (!root) return { kind: "unverified" };
      const realRoot = await realpath(root);
      const target = resolve(dirname(folder), await readlink(folder));
      const rootPath = resolve(root);
      const rel = isStrictlyInside(rootPath, target)
        ? relative(rootPath, target)
        : isStrictlyInside(realRoot, target)
          ? relative(realRoot, target)
          : null;
      if (!rel) return { kind: "unverified" };
      let realTarget = realRoot;
      for (const part of rel.split(sep)) {
        realTarget = join(realTarget, part);
        const targetInfo = await lstat(realTarget);
        if (targetInfo.isSymbolicLink() || !targetInfo.isDirectory()) {
          return { kind: "unverified" };
        }
      }
      return { kind: "dir", realTarget, isSymlink: true };
    } catch (error: unknown) {
      const code = errorCode(error);
      return {
        kind:
          code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP"
            ? "unverified"
            : "unreachable",
      };
    }
  }
  if (!info.isDirectory()) return { kind: "unverified" };
  try {
    return { kind: "dir", realTarget: await realpath(folder), isSymlink: false };
  } catch {
    return { kind: "unreachable" };
  }
}

async function isAllowedVerifiedTarget(
  recordedFolder: string,
  realTarget: string,
  root: string | null,
  dirReason: "outside-root" | "not-directory",
  isSymlink: boolean,
): Promise<boolean> {
  if (root) {
    const realRoot = await realpath(root).catch(() => null);
    if (realRoot && isStrictlyInside(realRoot, realTarget)) return true;
  }
  // Outside the current conversations root, only a real recorded old-root folder may be cleared
  // (never a symbolic link whose target resolves outside the root).
  if (dirReason !== "outside-root" || isSymlink) return false;
  return !root || !isStrictlyInside(resolve(root), resolve(recordedFolder));
}

async function tryClearVerifiedUnsafeFolder(
  deps: {
    readonly state: ConversationFilesState;
    readonly knownKeys: Set<string>;
    readonly knownFolders: Map<string, string>;
    readonly enqueueFolder: KeyedQueue;
    readonly loggedUnverifiedFolders?: Set<string>;
    readonly log?: Logger;
  },
  params: {
    readonly key: string;
    readonly recorded: RecordedConversationDir;
    readonly root: string | null;
    readonly dirReason: "outside-root" | "not-directory";
    readonly alreadyDeleted?: boolean;
    readonly shouldAbort?: () => boolean;
    readonly anyRemoved: boolean;
    readonly unsafeTarget: UnsafeFolderVerifier;
  },
): Promise<MirrorRemovalResult> {
  const { key, recorded, root, dirReason, unsafeTarget, shouldAbort } = params;
  const keepVisible = (reason: "unverified" | "unreachable", restore = params.alreadyDeleted) =>
    keepUnsafeFolderVisible(deps, key, recorded, dirReason, reason, restore);
  const resolved = await resolveTargetForVerification(recorded.folder, root);
  if (resolved.kind === "absent") {
    if (!params.alreadyDeleted) await deps.state.delete(key);
    deps.knownKeys.delete(key);
    deps.knownFolders.delete(key);
    deps.log?.warn("agents.conversationFiles.droppedUnsafeRecord", {
      reason: dirReason === "outside-root" ? "outside-root-absent" : "unsafe-folder-absent",
    });
    return params.anyRemoved ? "removed" : "already-absent";
  }
  if (resolved.kind !== "dir") return keepVisible(resolved.kind);
  const { realTarget, isSymlink } = resolved;
  if (
    (!isSymlink && realTarget !== resolve(recorded.realFolder ?? recorded.folder)) ||
    !(await isAllowedVerifiedTarget(recorded.folder, realTarget, root, dirReason, isSymlink)) ||
    !isCandidateMirroredDir(recorded.libraryDir) ||
    (await isOwnedByAnotherKey(deps, key, realTarget))
  ) {
    return keepVisible("unverified");
  }
  return deps.enqueueFolder(folderQueueKey(realTarget), async () => {
    const read = await unsafeTarget.readManifest(realTarget, recorded);
    if (read.kind === "error") return keepVisible("unreachable");
    if (
      read.kind !== "ok" ||
      read.manifest.libraryDir !== recorded.libraryDir ||
      (read.manifest.conversationKey !== undefined && read.manifest.conversationKey !== key)
    ) {
      return keepVisible("unverified");
    }
    const verify = unsafeTarget.verify ?? verifyManifestOwnsDirWithIds;
    const verified = await verify(realTarget, read.manifest);
    if (!verified) return keepVisible("unverified");
    if (shouldAbort?.()) {
      if (params.alreadyDeleted) await deps.state.set(key, recorded);
      return "skipped";
    }
    // Persist record removal BEFORE deleting the verified folder so a failed save deletes nothing (#4392).
    if (!params.alreadyDeleted) await deps.state.delete(key);
    const removeVerified = unsafeTarget.removeVerified ?? removeVerifiedSubfolder;
    const outcome = await removeVerified(realTarget, verified);
    if (outcome === "skipped") return keepVisible("unverified", true);
    deps.knownKeys.delete(key);
    deps.knownFolders.delete(key);
    deps.log?.warn("agents.conversationFiles.droppedUnsafeRecord", {
      reason:
        dirReason === "outside-root"
          ? "outside-root-verified-removed"
          : "unsafe-folder-verified-removed",
    });
    return outcome === "removed" || params.anyRemoved ? "removed" : "already-absent";
  });
}

/**
 * Updates or drops an un-clearable tracked record after a safety skip (#4392): keeps it for up to
 * `MAX_UNSAFE_RECORD_SKIPS - 1` attempts so transient setups can recover. For a folder inside the
 * root or at a recorded old root, attempt `MAX_UNSAFE_RECORD_SKIPS` verifies and removes the copy
 * by manifest before dropping the record; a link pointing outside the root is never removed from.
 */
export async function settleUnsafeRecordedSkip(
  deps: {
    readonly state: ConversationFilesState;
    readonly knownKeys: Set<string>;
    readonly knownFolders: Map<string, string>;
    readonly enqueueFolder: KeyedQueue;
    readonly loggedUnverifiedFolders?: Set<string>;
    readonly log?: Logger;
  },
  params: {
    readonly key: string;
    readonly recorded: RecordedConversationDir;
    readonly root: string | null;
    readonly dirCheck?: SafeDirCheck;
    readonly reasonOverride?: string;
    readonly alreadyDeleted?: boolean;
    readonly shouldAbort?: () => boolean;
    readonly anyRemoved: boolean;
    readonly unsafeTarget?: UnsafeFolderVerifier;
  },
): Promise<MirrorRemovalResult> {
  const { state, knownKeys, knownFolders, log } = deps;
  const { key, recorded, dirCheck, anyRemoved } = params;
  const nextSkips = (recorded.unsafeSkipCount ?? 0) + 1;
  if (nextSkips >= MAX_UNSAFE_RECORD_SKIPS) {
    if (
      dirCheck &&
      !dirCheck.ok &&
      (dirCheck.reason === "outside-root" || dirCheck.reason === "not-directory") &&
      params.unsafeTarget
    ) {
      return tryClearVerifiedUnsafeFolder(deps, {
        key,
        recorded,
        root: params.root,
        dirReason: dirCheck.reason,
        alreadyDeleted: params.alreadyDeleted,
        shouldAbort: params.shouldAbort,
        anyRemoved,
        unsafeTarget: params.unsafeTarget,
      });
    }
    if (!params.alreadyDeleted) await state.delete(key);
    knownKeys.delete(key);
    knownFolders.delete(key);
    log?.warn("agents.conversationFiles.droppedUnsafeRecord", {
      reason:
        params.reasonOverride ?? (dirCheck && !dirCheck.ok ? dirCheck.reason : "outside-expected"),
    });
    return anyRemoved ? "removed" : "already-absent";
  }
  await state.set(key, { ...recorded, unsafeSkipCount: nextSkips });
  return "skipped";
}

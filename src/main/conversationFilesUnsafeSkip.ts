import { lstat, realpath } from "node:fs/promises";
import { basename } from "node:path";
import type { Logger } from "../core/adapters";
import { errorCode, isCandidateMirroredDir, type ManifestData } from "./conversationFilesIo";
import type { MirrorRemovalResult, SafeDirCheck } from "./conversationFilesSafe";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";
import {
  removeVerifiedSubfolder,
  type VerifiedMirroredFolder,
  verifyManifestOwnsDirWithIds,
} from "./conversationFilesVerifiedRemove";

/** Consecutive safety-skip failures before an un-clearable record is verified or settled (#4392). */
export const MAX_UNSAFE_RECORD_SKIPS = 3;

export interface UnsafeFolderVerifier {
  readManifest(
    folder: string,
    fileCount: number,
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
    const otherReal = await realpath(otherFolder).catch(() => null);
    if (otherReal === realTarget) return true;
  }
  const all = await deps.state.all().catch(() => []);
  for (const other of all) {
    if (other.key === key) continue;
    if (other.entry.folder === realTarget) return true;
    const otherReal = await realpath(other.entry.folder).catch(() => null);
    if (otherReal === realTarget) return true;
  }
  return false;
}

async function resolveTargetForVerification(
  folder: string,
): Promise<
  | { readonly kind: "dir"; readonly realTarget: string }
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
    let realTarget: string;
    try {
      realTarget = await realpath(folder);
    } catch (error: unknown) {
      const code = errorCode(error);
      return {
        kind:
          code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP"
            ? "unverified"
            : "unreachable",
      };
    }
    try {
      const targetInfo = await lstat(realTarget);
      if (targetInfo.isSymbolicLink() || !targetInfo.isDirectory()) return { kind: "unverified" };
      return { kind: "dir", realTarget };
    } catch {
      return { kind: "unreachable" };
    }
  }
  if (!info.isDirectory()) return { kind: "unverified" };
  try {
    return { kind: "dir", realTarget: await realpath(folder) };
  } catch {
    return { kind: "unreachable" };
  }
}

async function tryClearVerifiedUnsafeFolder(
  deps: {
    readonly state: ConversationFilesState;
    readonly knownKeys: Set<string>;
    readonly knownFolders: Map<string, string>;
    readonly loggedUnverifiedFolders?: Set<string>;
    readonly log?: Logger;
  },
  params: {
    readonly key: string;
    readonly recorded: RecordedConversationDir;
    readonly dirReason: "outside-root" | "not-directory";
    readonly alreadyDeleted?: boolean;
    readonly shouldAbort?: () => boolean;
    readonly anyRemoved: boolean;
    readonly unsafeTarget: UnsafeFolderVerifier;
  },
): Promise<MirrorRemovalResult> {
  const { key, recorded, dirReason, unsafeTarget, shouldAbort } = params;
  const resolved = await resolveTargetForVerification(recorded.folder);
  if (resolved.kind === "absent") {
    if (!params.alreadyDeleted) await deps.state.delete(key);
    deps.knownKeys.delete(key);
    deps.knownFolders.delete(key);
    deps.log?.warn("agents.conversationFiles.droppedUnsafeRecord", {
      reason: dirReason === "outside-root" ? "outside-root-absent" : "unsafe-folder-absent",
    });
    return params.anyRemoved ? "removed" : "already-absent";
  }
  if (resolved.kind !== "dir") {
    return keepUnsafeFolderVisible(
      deps,
      key,
      recorded,
      dirReason,
      resolved.kind,
      params.alreadyDeleted,
    );
  }
  const { realTarget } = resolved;
  if (
    !isCandidateMirroredDir(recorded.libraryDir) ||
    (await isOwnedByAnotherKey(deps, key, realTarget))
  ) {
    return keepUnsafeFolderVisible(
      deps,
      key,
      recorded,
      dirReason,
      "unverified",
      params.alreadyDeleted,
    );
  }
  const read = await unsafeTarget.readManifest(realTarget, recorded.fileCount);
  if (read.kind === "error") {
    return keepUnsafeFolderVisible(
      deps,
      key,
      recorded,
      dirReason,
      "unreachable",
      params.alreadyDeleted,
    );
  }
  if (
    read.kind !== "ok" ||
    read.manifest.libraryDir !== recorded.libraryDir ||
    (read.manifest.conversationKey !== undefined && read.manifest.conversationKey !== key)
  ) {
    return keepUnsafeFolderVisible(
      deps,
      key,
      recorded,
      dirReason,
      "unverified",
      params.alreadyDeleted,
    );
  }
  const verify = unsafeTarget.verify ?? verifyManifestOwnsDirWithIds;
  const verified = await verify(realTarget, read.manifest);
  if (!verified) {
    return keepUnsafeFolderVisible(
      deps,
      key,
      recorded,
      dirReason,
      "unverified",
      params.alreadyDeleted,
    );
  }
  if (shouldAbort?.()) {
    if (params.alreadyDeleted) await deps.state.set(key, recorded);
    return "skipped";
  }
  // Persist record removal BEFORE deleting the verified folder so a failed save deletes nothing (#4392).
  if (!params.alreadyDeleted) await deps.state.delete(key);
  const removeVerified = unsafeTarget.removeVerified ?? removeVerifiedSubfolder;
  const outcome = await removeVerified(realTarget, verified);
  if (outcome === "skipped") {
    return keepUnsafeFolderVisible(deps, key, recorded, dirReason, "unverified", true);
  }
  deps.knownKeys.delete(key);
  deps.knownFolders.delete(key);
  deps.log?.warn("agents.conversationFiles.droppedUnsafeRecord", {
    reason:
      dirReason === "outside-root"
        ? "outside-root-verified-removed"
        : "unsafe-folder-verified-removed",
  });
  return outcome === "removed" || params.anyRemoved ? "removed" : "already-absent";
}

/**
 * Updates or drops an un-clearable tracked record after a safety skip (#4392): keeps it for up to
 * `MAX_UNSAFE_RECORD_SKIPS - 1` attempts so transient setups can recover. For a folder failing the
 * safety check (`outside-root` or `not-directory`), attempt `MAX_UNSAFE_RECORD_SKIPS` verifies and
 * removes the copy by manifest before dropping the record, or keeps the failure visible otherwise.
 */
export async function settleUnsafeRecordedSkip(
  deps: {
    readonly state: ConversationFilesState;
    readonly knownKeys: Set<string>;
    readonly knownFolders: Map<string, string>;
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

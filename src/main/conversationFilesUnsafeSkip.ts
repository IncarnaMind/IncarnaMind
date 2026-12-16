import { lstat, realpath } from "node:fs/promises";
import { basename } from "node:path";
import type { Logger } from "../core/adapters";
import { errorCode, isCandidateMirroredDir, type ManifestData } from "./conversationFilesIo";
import type { MirrorRemovalResult, SafeDirCheck } from "./conversationFilesSafe";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";
import { verifyManifestOwnsDir } from "./conversationFilesVerify";

/** Consecutive safety-skip failures before an un-clearable record (e.g. symlink) is dropped (#4392). */
export const MAX_UNSAFE_RECORD_SKIPS = 3;

export interface OutsideRootVerifier {
  readManifest(
    folder: string,
    fileCount: number,
  ): Promise<
    | { readonly kind: "ok"; readonly manifest: ManifestData }
    | { readonly kind: "missing" | "invalid" }
    | { readonly kind: "error"; readonly error: Error }
  >;
  removeVerified(
    folder: string,
    libraryDir: string,
    realFolder: string,
  ): Promise<MirrorRemovalResult>;
}

async function keepOutsideRootVisible(
  deps: {
    readonly state: ConversationFilesState;
    readonly loggedUnverifiedFolders?: Set<string>;
    readonly log?: Logger;
  },
  key: string,
  recorded: RecordedConversationDir,
  reason: "unverified" | "unreachable",
): Promise<MirrorRemovalResult> {
  if ((recorded.unsafeSkipCount ?? 0) < MAX_UNSAFE_RECORD_SKIPS) {
    await deps.state.set(key, { ...recorded, unsafeSkipCount: MAX_UNSAFE_RECORD_SKIPS });
  }
  const logKey = `outside-root:${recorded.folder}`;
  if (!deps.loggedUnverifiedFolders?.has(logKey)) {
    deps.loggedUnverifiedFolders?.add(logKey);
    deps.log?.warn("agents.conversationFiles.outsideRootUnverified", {
      reason,
      folderId: basename(recorded.folder),
    });
  }
  return "skipped";
}

async function tryClearVerifiedOutsideRoot(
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
    readonly alreadyDeleted?: boolean;
    readonly shouldAbort?: () => boolean;
    readonly anyRemoved: boolean;
    readonly outsideRoot: OutsideRootVerifier;
  },
): Promise<MirrorRemovalResult> {
  const { key, recorded, outsideRoot, shouldAbort } = params;
  const folder = recorded.folder;
  let realFolder: string;
  try {
    const info = await lstat(folder);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return keepOutsideRootVisible(deps, key, recorded, "unverified");
    }
    realFolder = await realpath(folder);
  } catch (error: unknown) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      if (!params.alreadyDeleted) await deps.state.delete(key);
      deps.knownKeys.delete(key);
      deps.knownFolders.delete(key);
      deps.log?.warn("agents.conversationFiles.droppedUnsafeRecord", {
        reason: "outside-root-absent",
      });
      return params.anyRemoved ? "removed" : "already-absent";
    }
    return keepOutsideRootVisible(deps, key, recorded, "unreachable");
  }
  if (!isCandidateMirroredDir(recorded.libraryDir)) {
    return keepOutsideRootVisible(deps, key, recorded, "unverified");
  }
  const read = await outsideRoot.readManifest(folder, recorded.fileCount);
  if (read.kind === "error") {
    return keepOutsideRootVisible(deps, key, recorded, "unreachable");
  }
  if (
    read.kind !== "ok" ||
    read.manifest.libraryDir !== recorded.libraryDir ||
    !(await verifyManifestOwnsDir(folder, read.manifest))
  ) {
    return keepOutsideRootVisible(deps, key, recorded, "unverified");
  }
  if (shouldAbort?.()) return "skipped";
  // Persist record removal BEFORE deleting the verified folder so a failed save deletes nothing (#4392).
  if (!params.alreadyDeleted) await deps.state.delete(key);
  const outcome = await outsideRoot.removeVerified(folder, recorded.libraryDir, realFolder);
  if (outcome === "skipped") {
    await deps.state.set(key, { ...recorded, unsafeSkipCount: MAX_UNSAFE_RECORD_SKIPS });
    return keepOutsideRootVisible(deps, key, recorded, "unverified");
  }
  deps.knownKeys.delete(key);
  deps.knownFolders.delete(key);
  deps.log?.warn("agents.conversationFiles.droppedUnsafeRecord", {
    reason: "outside-root-verified-removed",
  });
  return outcome === "removed" || params.anyRemoved ? "removed" : "already-absent";
}

/**
 * Updates or drops an un-clearable tracked record after a safety skip (#4392): keeps it for up to
 * `MAX_UNSAFE_RECORD_SKIPS - 1` attempts so transient setups can recover. For a moved conversations
 * folder (`outside-root`), attempt `MAX_UNSAFE_RECORD_SKIPS` verifies and removes the old copy by
 * manifest before dropping the record, or keeps the failure visible if unverified/unreachable.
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
    readonly outsideRoot?: OutsideRootVerifier;
  },
): Promise<MirrorRemovalResult> {
  const { state, knownKeys, knownFolders, log } = deps;
  const { key, recorded, dirCheck, anyRemoved } = params;
  const nextSkips = (recorded.unsafeSkipCount ?? 0) + 1;
  if (nextSkips >= MAX_UNSAFE_RECORD_SKIPS) {
    if (dirCheck && !dirCheck.ok && dirCheck.reason === "outside-root" && params.outsideRoot) {
      return tryClearVerifiedOutsideRoot(deps, {
        key,
        recorded,
        alreadyDeleted: params.alreadyDeleted,
        shouldAbort: params.shouldAbort,
        anyRemoved,
        outsideRoot: params.outsideRoot,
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

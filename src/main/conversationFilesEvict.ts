import type { Logger } from "../core/adapters";
import type { ConversationFilesEvictOptions } from "../core/agents/conversationFilesAdapter";
import {
  canSafelyClearDir,
  type MirrorRemovalResult,
  readManifestStatus,
  removeMirroredFolder,
  verifySafeConversationDir,
} from "./conversationFilesDirs";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";
import type { ClearOneDeps } from "./conversationFilesStoreOptions";
import { MAX_UNSAFE_RECORD_SKIPS, settleUnsafeRecordedSkip } from "./conversationFilesUnsafeSkip";
import { failedClear, markPendingClearIfStillPresent } from "./conversationFilesVerify";

export { prepareSyncLibraryDir } from "./conversationFilesSyncDir";
export { MAX_UNSAFE_RECORD_SKIPS };

/**
 * Safely clears one conversation's mirrored files: verifies tracked folders before deleting the
 * record, persists the record's removal before deleting the folder so a failed state save deletes
 * nothing, restores the record if removal is skipped, and still cleans a verified current folder
 * when an unrelated record points outside the allowed boundary (#4392).
 */
export async function clearOneConversationFolder(
  deps: ClearOneDeps,
  key: string,
  options?: {
    readonly preloadedRecord?: RecordedConversationDir | null;
    readonly preloadedRoot?: string | null;
    readonly preloadedOwnFolder?: string | null;
    readonly attemptedFolders?: Set<string>;
    readonly shouldAbort?: () => boolean;
    readonly keepRecordOnSkip?: boolean;
    readonly logAmbiguousOrphans?: boolean;
    readonly onSkippedFolder?: (folderPath: string) => void;
    readonly onLeft?: (folder: string) => void;
  },
): Promise<MirrorRemovalResult> {
  if (options?.shouldAbort?.()) return "skipped";
  const root =
    options?.preloadedRoot !== undefined ? options.preloadedRoot : await deps.currentRoot();
  const cached = deps.knownFolders.get(key);
  let recorded: RecordedConversationDir | null = null;
  let stateError: unknown = null;
  if (options?.preloadedRecord !== undefined) {
    recorded = options.preloadedRecord;
  } else {
    try {
      recorded = await deps.state.get(key);
    } catch (error) {
      stateError = error;
    }
  }
  const ownFolder =
    options?.preloadedOwnFolder !== undefined
      ? options.preloadedOwnFolder
      : (cached ?? (await deps.folderOf(key)));
  if (options?.shouldAbort?.()) return "skipped";
  if (!root && !ownFolder) {
    if (recorded) {
      deps.log?.warn("agents.conversationFiles.skipUnsafeFolder", {
        reason: "unknown-root-and-folder",
      });
      options?.onSkippedFolder?.(recorded.folder);
    }
    if (stateError !== null) throw stateError;
    return recorded || deps.knownKeys.has(key) ? "skipped" : "already-absent";
  }
  const expectedFolder = ownFolder;
  const sameFolder = recorded !== null && recorded.folder === ownFolder;
  const removeOpts = {
    root,
    expectedFolder,
    shouldAbort: options?.shouldAbort,
    loggedUnverifiedFolders: deps.loggedUnverifiedFolders,
    logAmbiguousOrphans: options?.logAmbiguousOrphans ?? deps.logAmbiguousOrphans,
    log: deps.log,
    onLeft: options?.onLeft,
  };
  if (recorded && !sameFolder) options?.attemptedFolders?.add(recorded.folder);
  if (ownFolder) options?.attemptedFolders?.add(ownFolder);

  if (recorded === null) {
    let outcome: MirrorRemovalResult = "already-absent";
    if (ownFolder) {
      outcome = await removeMirroredFolder(ownFolder, null, {
        ...removeOpts,
        manifestOnly: stateError !== null,
      });
    }
    if (options?.shouldAbort?.()) return "skipped";
    if (stateError !== null) {
      // Unread state may record copies in another folder, so only a removal here can be quiet.
      if (!ownFolder || outcome !== "removed") throw stateError;
      await failedClear(stateError, [ownFolder], deps.log);
      return "removed";
    }
    await deps.state.pruneInvalid?.();
    deps.knownKeys.delete(key);
    deps.knownFolders.delete(key);
    return outcome === "removed" ? "removed" : "already-absent";
  }

  const canClearRecorded = await canSafelyClearDir(recorded.folder, root, expectedFolder);
  if (!canClearRecorded) {
    const dirCheck = await verifySafeConversationDir(recorded.folder, root);
    await removeMirroredFolder(recorded.folder, recorded, removeOpts);
    let ownRemoved = false;
    if (
      !sameFolder &&
      ownFolder &&
      !options?.keepRecordOnSkip &&
      !options?.shouldAbort?.() &&
      (await canSafelyClearDir(ownFolder, root, expectedFolder))
    ) {
      ownRemoved = (await removeMirroredFolder(ownFolder, null, removeOpts)) === "removed";
    }
    const settled = await settleUnsafeRecordedSkip(deps, {
      key,
      recorded,
      root,
      dirCheck,
      shouldAbort: options?.shouldAbort,
      anyRemoved: ownRemoved,
      unsafeTarget: { readManifest: readManifestStatus },
    }).catch(async (error: unknown) => {
      await failedClear(error, [recorded.folder, ownRemoved ? null : ownFolder], deps.log);
      return "already-absent" as const;
    });
    if (settled === "skipped" && !options?.shouldAbort?.()) {
      options?.onSkippedFolder?.(recorded.folder);
    }
    return settled;
  }
  if (
    options?.keepRecordOnSkip &&
    ownFolder &&
    !sameFolder &&
    !(await canSafelyClearDir(ownFolder, root, expectedFolder))
  ) {
    return "skipped";
  }
  if (options?.shouldAbort?.()) return "skipped";

  const stateSaveFailed = (error: unknown) =>
    failedClear(error, [ownFolder, recorded.folder], deps.log);
  // Persist record removal BEFORE deleting the folder so a failed state save deletes nothing
  // (#4392). A pending clear's record stays until its folder is gone, or a quit in between would
  // forget the clear (#1741).
  const alreadyDeleted = await deps.state.deleteUnlessPending(key).catch(async (error) => {
    await stateSaveFailed(error);
    return true;
  });

  try {
    let anyRemoved = false;
    let recordedSkipped = false;
    let ownSkipped = false;
    if (!sameFolder) {
      const outcome = await removeMirroredFolder(recorded.folder, recorded, removeOpts);
      if (outcome === "skipped") recordedSkipped = true;
      else if (outcome === "removed") anyRemoved = true;
    }
    if (ownFolder) {
      const outcome = await removeMirroredFolder(
        ownFolder,
        sameFolder ? recorded : null,
        removeOpts,
      );
      if (outcome === "skipped") {
        if (sameFolder) recordedSkipped = true;
        else ownSkipped = true;
      } else if (outcome === "removed") {
        anyRemoved = true;
      }
    }
    if ((recordedSkipped || ownSkipped) && options?.shouldAbort?.()) {
      // A quit or a request stopped the removal, not a check of the folder: its record stays, so
      // the copies left are removed later rather than kept with nothing naming them (#4510).
      if (alreadyDeleted) await deps.state.set(key, recorded);
      return "skipped";
    }
    if (recordedSkipped) {
      const dirCheck = await verifySafeConversationDir(recorded.folder, root);
      const settled = await settleUnsafeRecordedSkip(deps, {
        key,
        recorded: alreadyDeleted ? recorded : { ...recorded, pendingClear: true },
        root,
        dirCheck,
        reasonOverride: "skipped-during-clear",
        alreadyDeleted,
        shouldAbort: options?.shouldAbort,
        anyRemoved,
        unsafeTarget: { readManifest: readManifestStatus },
      });
      if (settled === "skipped" && !options?.shouldAbort?.()) {
        options?.onSkippedFolder?.(recorded.folder);
      }
      return settled;
    }
    if (options?.shouldAbort?.() || (ownSkipped && options?.keepRecordOnSkip)) {
      return "skipped";
    }
    if (!alreadyDeleted) await deps.state.delete(key).catch(stateSaveFailed);
    deps.knownKeys.delete(key);
    deps.knownFolders.delete(key);
    return anyRemoved ? "removed" : "already-absent";
  } catch (error) {
    if (ownFolder) {
      await markPendingClearIfStillPresent(
        deps.state,
        key,
        ownFolder,
        recorded.libraryDir,
        async () => {
          const read = await readManifestStatus(ownFolder).catch(() => null);
          return read?.kind === "ok" ? read.manifest.libraryDir : undefined;
        },
      );
    }
    await failedClear(error, [ownFolder, recorded.folder], deps.log);
    return "already-absent";
  }
}

/**
 * Removes failed-delete leftovers (`pendingClear`), conversations idle past `idleMs`, least
 * recently used conversations when total mirrored bytes exceed `maxTotalBytes`, and unrecorded
 * valid-manifest leftovers under our own `conversationsRoot` (#4392).
 * Always spares protected keys and logs failures without throwing or adding Activity.
 */
export async function evictConversationFiles(
  deps: {
    readonly state: ConversationFilesState;
    evictKey(
      key: string,
      expectedLastUsedAt: number | undefined,
      isProtected: () => boolean,
      logAmbiguousOrphans?: boolean,
    ): Promise<boolean>;
    sweepUnrecordedRoot?(
      options: ConversationFilesEvictOptions,
      protectedNow: (key: string) => boolean,
    ): Promise<number>;
    readonly loggedUnverifiedFolders?: Set<string>;
    readonly log?: Logger;
  },
  options: ConversationFilesEvictOptions,
): Promise<number> {
  const all = await deps.state.all();
  await deps.state.pruneInvalid?.().catch((error: unknown) => {
    deps.log?.warn("agents.conversationFiles.evictFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  });

  const protectedNow = (key: string): boolean =>
    options.protectKeys?.has(key) === true || options.isProtected?.(key) === true;

  const remaining = new Map(all.map((each) => [each.key, each.entry]));
  const attempted = new Set<string>();
  let removed = 0;

  const tryEvict = async (key: string, expectedLastUsedAt?: number): Promise<boolean> => {
    if (attempted.has(key) || protectedNow(key)) return false;
    attempted.add(key);
    try {
      const didRemove = await deps.evictKey(
        key,
        expectedLastUsedAt,
        () => protectedNow(key),
        options.logAmbiguousOrphans,
      );
      if (!didRemove) return false;
      deps.loggedUnverifiedFolders?.delete(`evict-failed:${key}`);
      remaining.delete(key);
      removed += 1;
      options.onEvicted?.(key);
      return true;
    } catch (error) {
      const logKey = `evict-failed:${key}`;
      if (!deps.loggedUnverifiedFolders?.has(logKey)) {
        deps.loggedUnverifiedFolders?.add(logKey);
        deps.log?.warn("agents.conversationFiles.evictFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      return false;
    }
  };

  for (const [key, entry] of [...remaining.entries()]) {
    if (entry.pendingClear === true) await tryEvict(key);
  }

  if (options.idleMs !== undefined) {
    for (const [key, entry] of [...remaining.entries()]) {
      const lastUsed = entry.lastUsedAt ?? 0;
      if (options.nowMs - lastUsed >= options.idleMs) {
        await tryEvict(key, entry.lastUsedAt);
      }
    }
  }

  if (options.maxTotalBytes !== undefined) {
    let totalBytes = 0;
    for (const entry of remaining.values()) totalBytes += entry.totalBytes ?? 0;
    if (totalBytes > options.maxTotalBytes) {
      const lru = [...remaining.entries()]
        .filter(([key]) => !protectedNow(key))
        .sort(
          ([keyA, a], [keyB, b]) =>
            (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0) || keyA.localeCompare(keyB),
        );
      for (const [key, entry] of lru) {
        if (totalBytes <= options.maxTotalBytes) break;
        if (await tryEvict(key, entry.lastUsedAt)) {
          totalBytes -= entry.totalBytes ?? 0;
        }
      }
    }
  }

  if (
    deps.sweepUnrecordedRoot &&
    (options.maxTotalBytes === undefined || options.idleMs !== undefined)
  ) {
    removed += await deps.sweepUnrecordedRoot(options, protectedNow);
  }

  return removed;
}

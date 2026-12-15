import type { Logger } from "../core/adapters";
import type { ConversationFilesEvictOptions } from "../core/agents/conversationFilesAdapter";
import {
  type MirrorRemovalResult,
  readManifestStatus,
  removeMirroredFolder,
} from "./conversationFilesDirs";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";

export { prepareSyncLibraryDir } from "./conversationFilesSyncDir";

export interface ClearOneDeps {
  readonly state: ConversationFilesState;
  readonly knownKeys: Set<string>;
  readonly knownFolders: Map<string, string>;
  folderOf(key: string): Promise<string | null> | string | null;
  currentRoot(): Promise<string | null>;
  readonly log?: Logger;
}

/**
 * Safely clears one conversation's mirrored files (clearing both any mismatched recorded folder
 * and the conversation's own real folder) and marks `pendingClear` on failure for sweep retry (#4392).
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
  if (recorded === null && stateError === null && deps.state.hasPendingDelete(key)) {
    // Physical removal already succeeded before an earlier state save failed: persist state only (#4392).
    await deps.state.delete(key);
    deps.knownKeys.delete(key);
    deps.knownFolders.delete(key);
    return "already-absent";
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
    }
    if (stateError !== null) throw stateError;
    return recorded || deps.knownKeys.has(key) ? "skipped" : "already-absent";
  }
  const expectedFolder = !root ? ownFolder : null;
  let folderCleared = false;
  try {
    let anyRemoved = false;
    let anySkipped = false;
    if (recorded && recorded.folder !== ownFolder) {
      options?.attemptedFolders?.add(recorded.folder);
      const outcome = await removeMirroredFolder(recorded.folder, recorded, {
        root,
        expectedFolder,
        shouldAbort: options?.shouldAbort,
        log: deps.log,
      });
      if (outcome === "skipped") anySkipped = true;
      else if (outcome === "removed") anyRemoved = true;
    }
    if (ownFolder) {
      options?.attemptedFolders?.add(ownFolder);
      const outcome = await removeMirroredFolder(
        ownFolder,
        recorded && recorded.folder === ownFolder ? recorded : null,
        {
          root,
          expectedFolder,
          manifestOnly: stateError !== null,
          shouldAbort: options?.shouldAbort,
          log: deps.log,
        },
      );
      if (outcome === "skipped") anySkipped = true;
      else if (outcome === "removed") anyRemoved = true;
    }
    if (options?.shouldAbort?.() || (anySkipped && options?.keepRecordOnSkip)) {
      return "skipped";
    }
    folderCleared = true;
    if (stateError !== null) throw stateError;
    await deps.state.delete(key);
    deps.knownKeys.delete(key);
    deps.knownFolders.delete(key);
    return anyRemoved ? "removed" : "already-absent";
  } catch (error) {
    if (!folderCleared && stateError === null) {
      let libraryDir = recorded?.libraryDir;
      if (!libraryDir && ownFolder) {
        const read = await readManifestStatus(ownFolder, 0).catch(() => null);
        if (read?.kind === "ok") libraryDir = read.manifest.libraryDir;
      }
      await deps.state
        .markPendingClear(
          key,
          ownFolder && libraryDir ? { folder: ownFolder, libraryDir } : undefined,
        )
        .catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Removes failed-delete leftovers (`pendingClear`), conversations idle past `idleMs`, and least
 * recently used conversations when total mirrored bytes exceed `maxTotalBytes` (#4392).
 * Always spares protected keys and logs failures without throwing or adding Activity.
 */
export async function evictConversationFiles(
  deps: {
    readonly state: ConversationFilesState;
    evictKey(
      key: string,
      expectedLastUsedAt: number | undefined,
      isProtected: () => boolean,
    ): Promise<boolean>;
    readonly log?: Logger;
  },
  options: ConversationFilesEvictOptions,
): Promise<number> {
  await deps.state.flushPending().catch((error: unknown) => {
    deps.log?.warn("agents.conversationFiles.evictFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  });
  const all = await deps.state.all();
  if (all.length === 0) return 0;

  const protectedNow = (key: string): boolean =>
    options.protectKeys?.has(key) === true || options.isProtected?.(key) === true;

  const remaining = new Map(all.map((each) => [each.key, each.entry]));
  const attempted = new Set<string>();
  let removed = 0;

  const tryEvict = async (key: string, expectedLastUsedAt?: number): Promise<boolean> => {
    if (attempted.has(key) || protectedNow(key)) return false;
    attempted.add(key);
    try {
      const didRemove = await deps.evictKey(key, expectedLastUsedAt, () => protectedNow(key));
      if (!didRemove) return false;
      remaining.delete(key);
      removed += 1;
      options.onEvicted?.(key);
      return true;
    } catch (error) {
      deps.log?.warn("agents.conversationFiles.evictFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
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

  return removed;
}

/**
 * Evicts a single conversation key after rechecking protection at every async boundary (#4392):
 * returns true only when mirrored files were removed or already absent (never on a safety skip).
 */
export async function evictOneConversationKey(
  deps: ClearOneDeps & { readonly bump: (key: string) => number },
  key: string,
  expectedLastUsedAt: number | undefined,
  isProtected: () => boolean,
): Promise<boolean> {
  if (isProtected()) return false;
  const latest = await deps.state.get(key);
  if (!latest || isProtected()) return false;
  if (
    expectedLastUsedAt !== undefined &&
    !latest.pendingClear &&
    (latest.lastUsedAt ?? 0) > expectedLastUsedAt
  ) {
    return false;
  }
  const root = await deps.currentRoot();
  const ownFolder = deps.knownFolders.get(key) ?? (await deps.folderOf(key));
  if (isProtected()) return false;
  deps.bump(key);
  const outcome = await clearOneConversationFolder(deps, key, {
    preloadedRecord: latest,
    preloadedRoot: root,
    preloadedOwnFolder: ownFolder,
    shouldAbort: isProtected,
    keepRecordOnSkip: true,
  });
  return outcome === "removed" || outcome === "already-absent";
}

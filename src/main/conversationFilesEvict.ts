import { join } from "node:path";
import type { Logger } from "../core/adapters";
import type { ConversationFilesEvictOptions } from "../core/agents/conversationFilesAdapter";
import {
  claimNewLibraryDir,
  readManifestStatus,
  removeManifestFile,
  removeMirroredFolder,
  removeOwnedSubfolder,
  writeManifest,
} from "./conversationFilesDirs";
import { ensureOwnerDir, type ManifestData } from "./conversationFilesIo";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";

/** Resolves or claims our owned subfolder for a sync, clearing stale records safely (#4392). */
export async function prepareSyncLibraryDir(params: {
  readonly conversationKey: string;
  readonly folder: string;
  readonly realFolder: string;
  readonly root: string | null;
  readonly requestedDir: string | undefined;
  readonly itemCount: number;
  readonly usedAt: number;
  readonly ensured: Set<string>;
  readonly state: ConversationFilesState;
  readonly log?: Logger;
}): Promise<
  | { readonly kind: "mismatch"; readonly libraryDir: string }
  | {
      readonly kind: "ready";
      readonly libraryDir: string;
      readonly prevManifest: ManifestData | null;
      readonly readBudget: number;
    }
> {
  const recorded = await params.state.get(params.conversationKey);
  const recordedMatches = recorded !== null && recorded.folder === params.folder;
  const readBudget = Math.max(params.itemCount, recorded?.fileCount ?? 0);
  const read = await readManifestStatus(params.folder, readBudget);
  if (!recordedMatches && read.kind === "error") throw read.error;
  const prevManifest = read.kind === "ok" ? read.manifest : null;
  let libraryDir: string;
  if (prevManifest) {
    libraryDir = prevManifest.libraryDir;
    if (params.requestedDir && libraryDir !== params.requestedDir) {
      return { kind: "mismatch", libraryDir };
    }
    await ensureOwnerDir(join(params.folder, libraryDir), params.ensured);
  } else if (recordedMatches) {
    await removeOwnedSubfolder(params.folder, recorded.libraryDir, params.realFolder);
    await removeManifestFile(params.folder);
    libraryDir = recorded.libraryDir;
    if (params.requestedDir && libraryDir !== params.requestedDir) {
      return { kind: "mismatch", libraryDir };
    }
    await ensureOwnerDir(join(params.folder, libraryDir), params.ensured);
    await writeManifest(params.folder, { version: 1, libraryDir, files: {} });
  } else {
    if (recorded) {
      await removeMirroredFolder(recorded.folder, recorded, {
        root: params.root,
        expectedFolder: params.folder,
        log: params.log,
      });
    }
    libraryDir = await claimNewLibraryDir(params.folder, params.requestedDir);
    params.ensured.add(join(params.folder, libraryDir));
    await params.state.set(params.conversationKey, {
      folder: params.folder,
      libraryDir,
      fileCount: readBudget,
      totalBytes: 0,
      lastUsedAt: params.usedAt,
    });
    await writeManifest(params.folder, { version: 1, libraryDir, files: {} });
    if (params.requestedDir && libraryDir !== params.requestedDir) {
      return { kind: "mismatch", libraryDir };
    }
  }
  if (!recordedMatches || recorded.fileCount < readBudget) {
    await params.state.set(params.conversationKey, {
      folder: params.folder,
      libraryDir,
      fileCount: readBudget,
      totalBytes: recorded?.totalBytes ?? 0,
      lastUsedAt: params.usedAt,
    });
  }
  return { kind: "ready", libraryDir, prevManifest, readBudget };
}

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
    readonly attemptedFolders?: Set<string>;
  },
): Promise<boolean> {
  const root = await deps.currentRoot();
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
  const ownFolder = cached ?? (await deps.folderOf(key));
  if (!root && !ownFolder) {
    if (recorded) {
      deps.log?.warn("agents.conversationFiles.skipUnsafeFolder", {
        reason: "unknown-root-and-folder",
      });
    }
    if (stateError !== null) throw stateError;
    return false;
  }
  const expectedFolder = !root ? ownFolder : null;
  let folderCleared = false;
  try {
    if (recorded && recorded.folder !== ownFolder) {
      options?.attemptedFolders?.add(recorded.folder);
      await removeMirroredFolder(recorded.folder, recorded, {
        root,
        expectedFolder,
        log: deps.log,
      });
    }
    if (ownFolder) {
      options?.attemptedFolders?.add(ownFolder);
      await removeMirroredFolder(
        ownFolder,
        recorded && recorded.folder === ownFolder ? recorded : null,
        { root, expectedFolder, manifestOnly: stateError !== null, log: deps.log },
      );
    }
    folderCleared = true;
    if (stateError !== null) throw stateError;
    await deps.state.delete(key);
    deps.knownKeys.delete(key);
    deps.knownFolders.delete(key);
    return true;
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

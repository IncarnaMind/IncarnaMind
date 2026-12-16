import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Logger, OwnAiRunner } from "../core/adapters";
import {
  type ConversationFilePathBinding,
  type ConversationFileSyncItem,
  type ConversationFilesAdapter,
  type ConversationFilesBounds,
  type ConversationFilesEvictOptions,
  type ConversationFilesTarget,
  UnverifiedConversationFolderError,
} from "../core/agents/conversationFilesAdapter";
import {
  canSafelyClearDir,
  chooseLibraryDir,
  createSliceYielder,
  isConversationFilesEnabled,
  prepareSyncItems,
  readManifestStatus,
  removeMirroredFolder,
  syncFilesSliced,
  targetBindingsOf,
  verifySyncConversationDir,
} from "./conversationFilesDirs";
import {
  clearOneConversationFolder,
  evictConversationFiles,
  prepareSyncLibraryDir,
} from "./conversationFilesEvict";
import { ensureOwnerDir, pruneUnexpected } from "./conversationFilesIo";
import { syncListings } from "./conversationFilesListings";
import { recordedInside, touchRecorded } from "./conversationFilesRecorded";
import {
  clearAllConversationFolders,
  evictOneConversationKey,
  evictUnrecordedRootFolders,
  markConversationPendingClear,
} from "./conversationFilesRootSweep";
import { createConversationFilesState } from "./conversationFilesState";
import { finalizeSyncManifest } from "./conversationFilesSyncDir";
import { canonicalFolderKey, createKeyedQueue } from "./conversationFilesVerify";

export { isConversationFilesEnabled };

export interface ConversationFilesStoreOptions {
  /** Resolves the conversation's working folder path on disk, or null if unavailable. */
  folderOf(conversationKey: string): Promise<string | null> | string | null;
  /** Optional conversations root directory so `clearAll` cleans conversations from prior sessions too. */
  conversationsRoot?(): Promise<string | null> | string | null;
  /** File in the app's own data folder storing each conversation's owned subfolder name (#4392). */
  stateFile?: string;
  /** Optional retention overrides (defaults: 1 h idle, 15 min sweep, 2 GiB); tests shorten them. */
  bounds?: ConversationFilesBounds;
  /** When false (switch off), do not log ambiguous unverified folders on sweep (#4392). */
  logAmbiguousOrphans?: boolean;
  /** Optional structured logger for unsafe-folder skips and corrupt state recovery. */
  log?: Logger;
}

/**
 * Node filesystem adapter for mirrored per-conversation Library files (#4392): writes under an
 * owned subfolder with owner-only permissions (`0o700`/`0o600`), tracks ownership, byte size, and
 * last-used timestamps safely in `.incarnamind-library-manifest.json` plus an app-data registry,
 * slices large syncs to avoid blocking the event loop, and supports idle and LRU eviction.
 */
export function createConversationFilesStore(
  options: ConversationFilesStoreOptions,
): ConversationFilesAdapter {
  const knownKeys = new Set<string>();
  const knownFolders = new Map<string, string>();
  const enqueue = createKeyedQueue();
  const enqueueFolder = createKeyedQueue();
  const generations = new Map<string, number>();
  const state = createConversationFilesState(options.stateFile, options.log);
  const currentRoot = async (): Promise<string | null> =>
    (await options.conversationsRoot?.()) ?? null;

  const bump = (key: string): number => {
    const next = (generations.get(key) ?? 0) + 1;
    generations.set(key, next);
    return next;
  };

  const resolveFolder = async (key: string): Promise<string | null> => {
    const folder = await options.folderOf(key);
    if (folder) knownFolders.set(key, folder);
    return folder;
  };

  const loggedUnverifiedFolders = new Set<string>();
  const clearDeps = {
    state,
    knownKeys,
    knownFolders,
    folderOf: options.folderOf,
    currentRoot,
    loggedUnverifiedFolders,
    logAmbiguousOrphans: options.logAmbiguousOrphans,
    log: options.log,
  };

  return {
    ...(options.bounds && { bounds: options.bounds }),

    async resolveTarget(conversationKey: string): Promise<ConversationFilesTarget | null> {
      const folder = await resolveFolder(conversationKey);
      if (!folder) return null;
      const root = await currentRoot();
      const verified = await verifySyncConversationDir(folder, root);
      const recorded = await state.get(conversationKey);
      const recordedMatches = recorded !== null && recorded.folder === folder;
      const read = await readManifestStatus(folder, recorded?.fileCount ?? 0);
      if (!recordedMatches && read.kind === "error") throw read.error;
      const libraryDir =
        read.kind === "ok"
          ? read.manifest.libraryDir
          : recordedMatches
            ? recorded.libraryDir
            : await chooseLibraryDir(folder, null);
      const realConversationDir = verified ?? (await realpath(folder).catch(() => folder));
      return {
        libraryDir,
        conversationDir: folder,
        realConversationDir,
        ...(read.kind === "ok" && targetBindingsOf(read.manifest)),
      };
    },

    sync(
      conversationKey: string,
      items: readonly ConversationFileSyncItem[],
      renderIndex: string | ((sizes: ReadonlyMap<string, number>) => string),
      requestedDir?: string,
      nowMs?: number,
      bindings?: Readonly<Record<string, ConversationFilePathBinding>>,
    ) {
      knownKeys.add(conversationKey);
      const genAtCall = generations.get(conversationKey) ?? 0;
      const usedAt = nowMs ?? Date.now();
      return enqueue(conversationKey, async () => {
        const isStale = () => (generations.get(conversationKey) ?? 0) !== genAtCall;
        if (isStale()) return;
        const folder = await resolveFolder(conversationKey);
        if (!folder || isStale()) return;
        const folderKey = await canonicalFolderKey(folder);
        return enqueueFolder(folderKey, async () => {
          if (isStale()) return;
          const root = await currentRoot();
          const existingReal = await verifySyncConversationDir(folder, root);
          const ensured = new Set<string>();
          await ensureOwnerDir(folder, ensured);
          const realFolder = existingReal ?? (await realpath(folder));
          const maybeYield = createSliceYielder();

          const prepared = await prepareSyncLibraryDir({
            conversationKey,
            folder,
            realFolder,
            root,
            requestedDir,
            itemCount: items.length,
            usedAt,
            ensured,
            state,
            isStale,
            loggedUnverifiedFolders,
            log: options.log,
          });
          if (prepared.kind === "aborted") return;
          if (prepared.kind === "mismatch") return { libraryDir: prepared.libraryDir };
          const { libraryDir, prevManifest, readBudget } = prepared;
          const libraryPath = join(folder, libraryDir);
          let dirty = prevManifest === null;
          const abortIfStale = async (): Promise<boolean> => {
            if (!isStale()) return false;
            const existing = await state.get(conversationKey).catch(() => null);
            if (!(await canSafelyClearDir(folder, root, folder))) return true;
            if (!existing?.pendingClear) await state.delete(conversationKey);
            const outcome = await removeMirroredFolder(
              folder,
              { folder, libraryDir, fileCount: readBudget },
              {
                root,
                expectedFolder: folder,
                loggedUnverifiedFolders,
                logAmbiguousOrphans: options.logAmbiguousOrphans,
                log: options.log,
              },
            );
            if (existing?.pendingClear && outcome !== "skipped") {
              await state.delete(conversationKey);
            } else if (!existing?.pendingClear && outcome === "skipped" && existing) {
              await state.set(conversationKey, existing);
            }
            return true;
          };

          const { wantedFiles, wantedDirs, preparedItems } = prepareSyncItems(items, libraryPath);
          await maybeYield();
          if (await pruneUnexpected(libraryPath, "", wantedFiles, wantedDirs, maybeYield)) {
            dirty = true;
          }

          const syncedFiles = await syncFilesSliced({
            preparedItems: preparedItems.filter((each) => !each.item.listing),
            prevFiles: prevManifest?.files,
            ensured,
            isStale,
            maybeYield,
          });
          if (syncedFiles.dirty) dirty = true;
          const nextFiles = syncedFiles.nextFiles;
          if (
            await syncListings({
              listings: preparedItems.filter((each) => each.item.listing),
              prevFiles: prevManifest?.files,
              nextFiles,
              ensured,
              isStale,
            })
          ) {
            dirty = true;
          }

          if (await abortIfStale()) return;
          await maybeYield();

          const finalized = await finalizeSyncManifest({
            folder,
            libraryPath,
            libraryDir,
            conversationKey,
            nextFiles,
            prevManifest,
            renderIndex,
            dirty,
            ...(bindings && { bindings }),
            abortIfStale,
            maybeYield,
          });
          if (finalized.kind === "aborted") return;
          if (await abortIfStale()) return;
          await state.set(
            conversationKey,
            {
              folder,
              libraryDir,
              fileCount: finalized.fileCount,
              totalBytes: finalized.totalBytes,
              lastUsedAt: usedAt,
            },
            { shouldSkip: isStale },
          );
          return { libraryDir };
        });
      });
    },

    markPendingClear(conversationKey: string) {
      bump(conversationKey);
      return markConversationPendingClear(clearDeps, conversationKey);
    },

    clear(conversationKey: string) {
      bump(conversationKey);
      return enqueue(conversationKey, async () => {
        let skippedFolder: string | undefined;
        const outcome = await clearOneConversationFolder(clearDeps, conversationKey, {
          onSkippedFolder: (folderPath) => {
            skippedFolder = folderPath;
          },
        });
        if (outcome === "skipped") {
          throw skippedFolder
            ? new UnverifiedConversationFolderError(skippedFolder)
            : new Error("Mirrored Library folder could not be verified or cleared.");
        }
      });
    },

    clearAll() {
      return clearAllConversationFolders(clearDeps, bump, enqueue);
    },

    touch: (conversationKey: string, nowMs: number) =>
      enqueue(conversationKey, () => touchRecorded(state, conversationKey, nowMs)),

    recorded: async () => recordedInside(state, await currentRoot()),

    evict(evictOptions: ConversationFilesEvictOptions): Promise<number> {
      const evictDeps = { ...clearDeps, bump };
      return evictConversationFiles(
        {
          state,
          evictKey: (key, expectedLastUsedAt, isProtected, logAmbiguousOrphans) =>
            enqueue(key, () =>
              evictOneConversationKey(
                evictDeps,
                key,
                expectedLastUsedAt,
                isProtected,
                logAmbiguousOrphans,
              ),
            ),
          sweepUnrecordedRoot: (opts, protectedNow) =>
            evictUnrecordedRootFolders(clearDeps, opts, protectedNow, enqueue, enqueueFolder),
          loggedUnverifiedFolders,
          log: options.log,
        },
        evictOptions,
      );
    },
  };
}

/**
 * Builds the `conversationFiles` and `conversationFilesStore` CoreAdapters fields (#4392):
 * always wires `conversationFilesStore` so files laid out under a switch-on launch are still
 * removed in a switch-off launch, while setting `conversationFiles: true` only when enabled.
 */
export function createHostConversationFilesAdapters(
  ownAi: OwnAiRunner | undefined,
  conversationsRoot: () => string | null,
  stateFile?: string,
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
  log?: Logger,
): { conversationFiles?: true; conversationFilesStore: ConversationFilesAdapter } {
  const enabled = isConversationFilesEnabled(argv, env);
  return {
    ...(enabled && { conversationFiles: true }),
    conversationFilesStore: createConversationFilesStore({
      folderOf: (key) => ownAi?.folder?.(key) ?? null,
      conversationsRoot,
      logAmbiguousOrphans: enabled,
      ...(stateFile && { stateFile }),
      ...(log && { log }),
    }),
  };
}

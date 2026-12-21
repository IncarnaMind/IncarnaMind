import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type {
  ConversationFilePathBinding,
  ConversationFileSyncItem,
  ConversationFilesAdapter,
  ConversationFilesEvictOptions,
  ConversationFilesTarget,
} from "../core/agents/conversationFilesAdapter";
import { createFilesWork, EVERY_CONVERSATION } from "../core/agents/conversationFilesWork";
import { createSliceYielder } from "../core/sliceYielder";
import { createCheckRulesWriter } from "./conversationFilesCheckRules";
import {
  prepareSyncItems,
  syncFilesSliced,
  verifySyncConversationDir,
} from "./conversationFilesDirs";
import {
  clearOneConversationFolder,
  evictConversationFiles,
  prepareSyncLibraryDir,
} from "./conversationFilesEvict";
import { ensureOwnerDir, MANIFEST_FILE, pruneUnexpected } from "./conversationFilesIo";
import { throwIfSkipped, throwWithLeftBehind } from "./conversationFilesLeft";
import { syncListings } from "./conversationFilesListings";
import { createCopiesRemover } from "./conversationFilesNarrow";
import { recordedMethods } from "./conversationFilesRecorded";
import {
  clearAllConversationFolders,
  evictOneConversationKey,
  evictUnrecordedRootFolders,
  markConversationPendingClear,
  markUnfinishedPendingClear,
} from "./conversationFilesRootSweep";
import { createConversationFilesState, removeLeftoverTemps } from "./conversationFilesState";
import { keepStoppedWrite } from "./conversationFilesStopped";
import type { ConversationFilesStoreOptions } from "./conversationFilesStoreOptions";
import { finalizeSyncManifest, removeStaleWrite } from "./conversationFilesSyncDir";
import { targetOfFolder } from "./conversationFilesTarget";
import { canonicalFolderKey, createKeyedQueue } from "./conversationFilesVerify";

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
  const work = createFilesWork();
  let closed = false;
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

  // Each step awaited may end after closing began: none goes on to the files then (#1741).
  const resolveTarget = async (key: string): Promise<ConversationFilesTarget | null> =>
    enqueue(key, async () => {
      if (closed) return null;
      const folder = await resolveFolder(key);
      if (!folder || closed) return null;
      const folderKey = await canonicalFolderKey(folder);
      if (closed) return null;
      return enqueueFolder(folderKey, async () => {
        if (closed) return null;
        const root = await currentRoot();
        return closed ? null : targetOfFolder(key, folder, root, state, () => closed);
      });
    });

  return {
    ...(options.bounds && { bounds: options.bounds }),

    resolveTarget(conversationKey: string): Promise<ConversationFilesTarget | null> {
      if (closed) return Promise.resolve(null);
      return work.track(resolveTarget(conversationKey));
    },

    writeCheckRules: createCheckRulesWriter({
      isClosed: () => closed,
      knownKeys,
      enqueue,
      enqueueFolder,
      resolveFolder,
      currentRoot,
      work,
      log: options.log,
    }),

    sync(
      conversationKey: string,
      items: readonly ConversationFileSyncItem[],
      renderIndex: string | ((sizes: ReadonlyMap<string, number>) => string),
      requestedDir?: string,
      nowMs?: number,
      bindings?: Readonly<Record<string, ConversationFilePathBinding>>,
      write?: Parameters<ConversationFilesAdapter["sync"]>[6],
    ) {
      if (closed) return Promise.resolve(undefined);
      knownKeys.add(conversationKey);
      const genAtCall = generations.get(conversationKey) ?? 0;
      const usedAt = nowMs ?? Date.now();
      const laidOut = enqueue(conversationKey, async () => {
        const isStale = () => closed || (generations.get(conversationKey) ?? 0) !== genAtCall;
        const stopped = () => write?.stopped?.() === true;
        const halted = () => isStale() || stopped();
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
          await removeLeftoverTemps(join(folder, MANIFEST_FILE), options.log);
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
          const written = {
            folder,
            root,
            libraryDir,
            readBudget,
            conversationKey,
            state,
            isStale,
            closed: () => closed,
            loggedUnverifiedFolders,
            logAmbiguousOrphans: options.logAmbiguousOrphans,
            log: options.log,
          };
          const abortIfStale = () => removeStaleWrite(written);

          const { wantedFiles, wantedDirs, preparedItems } = prepareSyncItems(items, libraryPath);
          await maybeYield();
          if (stopped()) return;
          if (await pruneUnexpected(libraryPath, "", wantedFiles, wantedDirs, maybeYield)) {
            dirty = true;
          }

          const syncedFiles = await syncFilesSliced({
            preparedItems: preparedItems.filter((each) => !each.item.listing),
            prevFiles: prevManifest?.files,
            ensured,
            isStale: halted,
            maybeYield,
            readable: write?.readable,
          });
          if (syncedFiles.dirty) dirty = true;
          const nextFiles = syncedFiles.nextFiles;
          if (
            await syncListings({
              listings: preparedItems.filter((each) => each.item.listing),
              prevFiles: prevManifest?.files,
              nextFiles,
              ensured,
              isStale: halted,
            })
          ) {
            dirty = true;
          }

          if (await abortIfStale()) return;
          const kept = { prevManifest, nextFiles, wantedFiles, readable: write?.readable };
          if (stopped()) return void (await keepStoppedWrite({ ...written, ...kept }));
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
            kept: syncedFiles.kept,
            abortIfStale,
            maybeYield,
          });
          if (finalized.kind === "aborted") return;
          if (await abortIfStale()) return;
          await state.set(
            conversationKey,
            {
              folder,
              realFolder,
              libraryDir,
              ...finalized.sizes,
              lastUsedAt: usedAt,
            },
            { shouldSkip: isStale },
          );
          return { libraryDir, ...(syncedFiles.kept.size > 0 && { kept: [...syncedFiles.kept] }) };
        });
      });
      return work.track(laidOut, conversationKey);
    },

    remove: createCopiesRemover({
      generations,
      enqueue,
      enqueueFolder,
      resolveFolder,
      currentRoot,
      state,
      work,
    }),

    markPendingClear(conversationKey: string) {
      bump(conversationKey);
      return work.track(markConversationPendingClear(clearDeps, conversationKey), conversationKey);
    },

    clear(conversationKey: string) {
      bump(conversationKey);
      const cleared = enqueue(conversationKey, async () => {
        let skippedFolder: string | undefined;
        const left = new Set<string>();
        const outcome = await clearOneConversationFolder(clearDeps, conversationKey, {
          onSkippedFolder: (folderPath) => {
            skippedFolder = folderPath;
          },
          onLeft: (folder) => left.add(folder),
        });
        throwIfSkipped(outcome, skippedFolder);
        throwWithLeftBehind([], left);
      });
      return work.track(cleared, conversationKey);
    },

    clearAll() {
      const cleared = clearAllConversationFolders(clearDeps, bump, enqueue);
      return work.track(cleared, EVERY_CONVERSATION);
    },

    ...recordedMethods(state, enqueue, currentRoot, clearDeps, { work, closed: () => closed }),

    evict(evictOptions: ConversationFilesEvictOptions): Promise<number> {
      if (closed) return Promise.resolve(0);
      const evictDeps = { ...clearDeps, bump };
      // Once closed, every conversation counts as in use, so a sweep running takes nothing more away.
      const protectedOrClosed = (key: string) => closed || evictOptions.isProtected?.(key) === true;
      const evicted = evictConversationFiles(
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
        { ...evictOptions, isProtected: protectedOrClosed },
      );
      return work.track(evicted);
    },

    close: () => {
      closed = true;
    },
    settled: () => work.settled(),
    markUnfinished: (alsoUnfinished) =>
      markUnfinishedPendingClear(
        clearDeps,
        new Set([...work.unfinished(), ...(alsoUnfinished ?? [])]),
      ),
  };
}

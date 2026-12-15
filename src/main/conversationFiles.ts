import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Logger, OwnAiRunner } from "../core/adapters";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
  ConversationFilesBounds,
  ConversationFilesEvictOptions,
  ConversationFilesTarget,
} from "../core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
import {
  chooseLibraryDir,
  clearRootConversations,
  createSliceYielder,
  isConversationFilesEnabled,
  prepareSyncItems,
  readManifestStatus,
  removeMirroredFolder,
  runBatchedAll,
  syncFilesSliced,
  verifySyncConversationDir,
  writeManifest,
} from "./conversationFilesDirs";
import {
  clearOneConversationFolder,
  evictConversationFiles,
  prepareSyncLibraryDir,
} from "./conversationFilesEvict";
import {
  ensureOwnerDir,
  fileMatchesManifest,
  pruneUnexpected,
  writeOwnerFile,
} from "./conversationFilesIo";
import {
  createConversationFilesState,
  type RecordedConversationDir,
} from "./conversationFilesState";

export { isConversationFilesEnabled };

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

export interface ConversationFilesStoreOptions {
  /** Resolves the conversation's working folder path on disk, or null if unavailable. */
  folderOf(conversationKey: string): Promise<string | null> | string | null;
  /** Optional conversations root directory so `clearAll` cleans conversations from prior sessions too. */
  conversationsRoot?(): Promise<string | null> | string | null;
  /** File in the app's own data folder storing each conversation's owned subfolder name (#4392). */
  stateFile?: string;
  /** Optional retention overrides (defaults: 1 h idle, 15 min sweep, 2 GiB); tests shorten them. */
  bounds?: ConversationFilesBounds;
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
  const chains = new Map<string, Promise<void>>();
  const generations = new Map<string, number>();
  const state = createConversationFilesState(options.stateFile, options.log);
  const currentRoot = async (): Promise<string | null> =>
    (await options.conversationsRoot?.()) ?? null;

  const bump = (key: string): number => {
    const next = (generations.get(key) ?? 0) + 1;
    generations.set(key, next);
    return next;
  };

  const enqueue = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const prev = chains.get(key) ?? Promise.resolve();
    const run = prev.then(task, task);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    chains.set(key, settled);
    void settled.then(() => {
      if (chains.get(key) === settled) chains.delete(key);
    });
    return run;
  };

  const resolveFolder = async (key: string): Promise<string | null> => {
    const folder = await options.folderOf(key);
    if (folder) knownFolders.set(key, folder);
    return folder;
  };

  const clearDeps = {
    state,
    knownKeys,
    knownFolders,
    folderOf: options.folderOf,
    currentRoot,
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
      return { libraryDir, conversationDir: folder, realConversationDir };
    },

    sync(
      conversationKey: string,
      items: readonly ConversationFileSyncItem[],
      renderIndex: string | ((sizes: ReadonlyMap<string, number>) => string),
      requestedDir?: string,
      nowMs?: number,
    ) {
      knownKeys.add(conversationKey);
      const genAtCall = generations.get(conversationKey) ?? 0;
      const usedAt = nowMs ?? Date.now();
      return enqueue(conversationKey, async () => {
        const isStale = () => (generations.get(conversationKey) ?? 0) !== genAtCall;
        if (isStale()) return;
        const folder = await resolveFolder(conversationKey);
        if (!folder || isStale()) return;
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
          log: options.log,
        });
        if (prepared.kind === "mismatch") return { libraryDir: prepared.libraryDir };
        const { libraryDir, prevManifest, readBudget } = prepared;
        const libraryPath = join(folder, libraryDir);
        let dirty = prevManifest === null;
        const abortIfStale = async (): Promise<boolean> => {
          if (!isStale()) return false;
          await removeMirroredFolder(
            folder,
            { folder, libraryDir, fileCount: readBudget },
            { root, expectedFolder: folder, log: options.log },
          );
          await state.delete(conversationKey);
          return true;
        };

        const { wantedFiles, wantedDirs, preparedItems } = prepareSyncItems(items, libraryPath);
        await maybeYield();
        if (await pruneUnexpected(libraryPath, "", wantedFiles, wantedDirs, maybeYield)) {
          dirty = true;
        }

        const syncedFiles = await syncFilesSliced({
          preparedItems,
          prevFiles: prevManifest?.files,
          ensured,
          isStale,
          maybeYield,
        });
        if (syncedFiles.dirty) dirty = true;
        const nextFiles = syncedFiles.nextFiles;

        if (await abortIfStale()) return;
        await maybeYield();

        const sizes = new Map<string, number>();
        let totalBytes = 0;
        for (const [rel, entry] of Object.entries(nextFiles)) {
          sizes.set(rel, entry.size);
          totalBytes += entry.size;
        }
        const indexText = typeof renderIndex === "function" ? renderIndex(sizes) : renderIndex;
        const indexKey = sha256(indexText);
        const indexPath = join(libraryPath, CONVERSATION_INDEX_FILE);
        let nextIndex = prevManifest?.index;
        if (!(await fileMatchesManifest(indexPath, indexKey, nextIndex))) {
          dirty = true;
          nextIndex = await writeOwnerFile(indexPath, indexText, indexKey);
        }
        if (nextIndex) totalBytes += nextIndex.size;

        if (await abortIfStale()) return;
        await maybeYield();

        if (dirty) {
          await writeManifest(folder, {
            version: 1,
            libraryDir,
            ...(nextIndex && { index: nextIndex }),
            files: nextFiles,
          });
        }
        await state.set(conversationKey, {
          folder,
          libraryDir,
          fileCount: Object.keys(nextFiles).length,
          totalBytes,
          lastUsedAt: usedAt,
        });
        return { libraryDir };
      });
    },

    clear(conversationKey: string) {
      bump(conversationKey);
      return enqueue(conversationKey, async () => {
        await clearOneConversationFolder(clearDeps, conversationKey);
      });
    },

    async clearAll() {
      const root = await currentRoot();
      const errors: unknown[] = [];
      let persisted: ReadonlyArray<{ key: string; entry: RecordedConversationDir }> = [];
      try {
        persisted = await state.all();
      } catch (error) {
        errors.push(error);
      }
      const keys = [...new Set([...knownKeys, ...persisted.map((each) => each.key)])];
      for (const key of keys) bump(key);
      const persistedByKey = new Map(persisted.map((each) => [each.key, each.entry]));
      const attemptedFolders = new Set<string>();
      let skippedUnknown = false;
      const keyErrors = await runBatchedAll(keys, (key) =>
        enqueue(key, async () => {
          const cleared = await clearOneConversationFolder(clearDeps, key, {
            preloadedRecord: persistedByKey.get(key) ?? null,
            attemptedFolders,
          });
          if (!cleared) skippedUnknown = true;
        }),
      );
      errors.push(...keyErrors);
      if (root) {
        errors.push(
          ...(await clearRootConversations(
            root,
            attemptedFolders,
            persisted,
            (key) => state.delete(key),
            options.log,
          )),
        );
      }
      if (errors.length === 0 && !skippedUnknown) await state.clear();
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) {
        throw new AggregateError(errors, "Failed to clear one or more mirrored Library folders.");
      }
    },

    evict(evictOptions: ConversationFilesEvictOptions): Promise<number> {
      return evictConversationFiles(
        {
          state,
          evictKey: (key, expectedLastUsedAt, isProtected) =>
            enqueue(key, async () => {
              if (isProtected()) return false;
              const latest = await state.get(key);
              if (!latest) return false;
              if (
                expectedLastUsedAt !== undefined &&
                !latest.pendingClear &&
                (latest.lastUsedAt ?? 0) > expectedLastUsedAt
              ) {
                return false;
              }
              bump(key);
              return clearOneConversationFolder(clearDeps, key, { preloadedRecord: latest });
            }),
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
      ...(stateFile && { stateFile }),
      ...(log && { log }),
    }),
  };
}

import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Logger, OwnAiRunner } from "../core/adapters";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
  ConversationFilesTarget,
} from "../core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
import {
  chooseLibraryDir,
  claimNewLibraryDir,
  clearRootConversations,
  isConversationFilesEnabled,
  prepareSyncItems,
  readManifestStatus,
  removeManifestFile,
  removeMirroredFolder,
  removeOwnedSubfolder,
  runBatched,
  runBatchedAll,
  verifySyncConversationDir,
  writeManifest,
} from "./conversationFilesDirs";
import {
  ensureOwnerDir,
  fileMatchesManifest,
  type ManifestEntry,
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
  /** Optional structured logger for unsafe-folder skips and corrupt state recovery. */
  log?: Logger;
}

/**
 * Node filesystem adapter for mirrored per-conversation Library files (#4392): writes under an
 * owned subfolder with owner-only permissions (`0o700`/`0o600`), tracks ownership and metadata
 * safely in `.incarnamind-library-manifest.json` (written atomically via temp+rename, with a
 * file-count-scaled read limit) plus an app-data registry outside conversation folders so a
 * missing or unreadable manifest still clears and lays out fresh, preserves any pre-existing
 * unowned `library/` folder, and serializes per-conversation sync/clear operations.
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

  return {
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
    ) {
      knownKeys.add(conversationKey);
      const genAtCall = generations.get(conversationKey) ?? 0;
      return enqueue(conversationKey, async () => {
        if ((generations.get(conversationKey) ?? 0) !== genAtCall) return;
        const folder = await resolveFolder(conversationKey);
        if (!folder || (generations.get(conversationKey) ?? 0) !== genAtCall) return;
        const root = await currentRoot();
        const existingReal = await verifySyncConversationDir(folder, root);
        const ensured = new Set<string>();
        await ensureOwnerDir(folder, ensured);
        const realFolder = existingReal ?? (await realpath(folder));

        const recorded = await state.get(conversationKey);
        const recordedMatches = recorded !== null && recorded.folder === folder;
        const readBudget = Math.max(items.length, recorded?.fileCount ?? 0);
        const read = await readManifestStatus(folder, readBudget);
        if (!recordedMatches && read.kind === "error") throw read.error;
        const prevManifest = read.kind === "ok" ? read.manifest : null;
        let libraryDir: string;
        if (prevManifest) {
          libraryDir = prevManifest.libraryDir;
          if (requestedDir && libraryDir !== requestedDir) return { libraryDir };
          await ensureOwnerDir(join(folder, libraryDir), ensured);
        } else if (recordedMatches) {
          await removeOwnedSubfolder(folder, recorded.libraryDir, realFolder);
          await removeManifestFile(folder);
          libraryDir = recorded.libraryDir;
          if (requestedDir && libraryDir !== requestedDir) return { libraryDir };
          await ensureOwnerDir(join(folder, libraryDir), ensured);
          await writeManifest(folder, { version: 1, libraryDir, files: {} });
        } else {
          if (recorded) {
            await removeMirroredFolder(recorded.folder, recorded, { root, log: options.log });
          }
          // Claim a brand-new subfolder via exclusive create so a User-made folder is never taken over.
          libraryDir = await claimNewLibraryDir(folder, requestedDir);
          ensured.add(join(folder, libraryDir));
          await state.set(conversationKey, { folder, libraryDir, fileCount: 0 });
          await writeManifest(folder, { version: 1, libraryDir, files: {} });
          if (requestedDir && libraryDir !== requestedDir) return { libraryDir };
        }
        await state.set(conversationKey, { folder, libraryDir, fileCount: readBudget });

        const libraryPath = join(folder, libraryDir);
        let dirty = prevManifest === null;
        const abortIfStale = async (): Promise<boolean> => {
          if ((generations.get(conversationKey) ?? 0) === genAtCall) return false;
          await removeMirroredFolder(
            folder,
            { folder, libraryDir, fileCount: readBudget },
            { root, log: options.log },
          );
          await state.delete(conversationKey);
          return true;
        };

        const { wantedFiles, wantedDirs, preparedItems } = prepareSyncItems(items, libraryPath);
        if (await pruneUnexpected(libraryPath, "", wantedFiles, wantedDirs)) dirty = true;

        const nextFiles: Record<string, ManifestEntry> = {};
        await runBatched(preparedItems, async ({ item, normRel, absPath }) => {
          if ((generations.get(conversationKey) ?? 0) !== genAtCall) return;
          const prevEntry = prevManifest?.files[normRel];
          if (await fileMatchesManifest(absPath, item.contentKey, prevEntry)) {
            if (prevEntry) nextFiles[normRel] = prevEntry;
            return;
          }
          dirty = true;
          await ensureOwnerDir(dirname(absPath), ensured);
          nextFiles[normRel] = await writeOwnerFile(absPath, item.readContent(), item.contentKey);
        });

        if (await abortIfStale()) return;

        const sizes = new Map<string, number>();
        for (const [rel, entry] of Object.entries(nextFiles)) sizes.set(rel, entry.size);
        const indexText = typeof renderIndex === "function" ? renderIndex(sizes) : renderIndex;
        const indexKey = sha256(indexText);
        const indexPath = join(libraryPath, CONVERSATION_INDEX_FILE);
        let nextIndex = prevManifest?.index;
        if (!(await fileMatchesManifest(indexPath, indexKey, nextIndex))) {
          dirty = true;
          nextIndex = await writeOwnerFile(indexPath, indexText, indexKey);
        }

        if (await abortIfStale()) return;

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
        });
        return { libraryDir };
      });
    },

    clear(conversationKey: string) {
      bump(conversationKey);
      return enqueue(conversationKey, async () => {
        const root = await currentRoot();
        const cached = knownFolders.get(conversationKey);
        const recorded = await state.get(conversationKey);
        const expectedFolder = !root ? await options.folderOf(conversationKey) : null;
        const folder =
          cached ?? recorded?.folder ?? expectedFolder ?? (await options.folderOf(conversationKey));
        if (folder) {
          await removeMirroredFolder(folder, recorded, {
            root,
            expectedFolder,
            log: options.log,
          });
        }
        knownKeys.delete(conversationKey);
        knownFolders.delete(conversationKey);
        await state.delete(conversationKey);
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
      const keyErrors = await runBatchedAll(keys, (key) =>
        enqueue(key, async () => {
          const cached = knownFolders.get(key);
          const recorded = persistedByKey.get(key) ?? (await state.get(key));
          const expectedFolder = !root ? await options.folderOf(key) : null;
          const folder =
            cached ?? recorded?.folder ?? expectedFolder ?? (await options.folderOf(key));
          if (folder) {
            attemptedFolders.add(folder);
            await removeMirroredFolder(folder, recorded, {
              root,
              expectedFolder,
              log: options.log,
            });
          }
          knownKeys.delete(key);
          knownFolders.delete(key);
          await state.delete(key);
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
      if (errors.length === 0) await state.clear();
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) {
        throw new AggregateError(errors, "Failed to clear one or more mirrored Library folders.");
      }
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

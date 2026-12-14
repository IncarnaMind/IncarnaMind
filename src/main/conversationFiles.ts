import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { readdir, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { OwnAiRunner } from "../core/adapters";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
  ConversationFilesTarget,
} from "../core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
import {
  chooseLibraryDir,
  ensureOwnerDir,
  fileMatchesManifest,
  MANIFEST_FILE,
  type ManifestData,
  type ManifestEntry,
  parseManifest,
  pruneUnexpected,
  readOwnerFile,
  runBatched,
  toSafeSegments,
  writeOwnerFile,
} from "./conversationFilesIo";
import {
  createConversationFilesState,
  manifestReadLimit,
  type RecordedConversationDir,
  writeOwnerFileAtomic,
} from "./conversationFilesState";

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

export interface ConversationFilesStoreOptions {
  /** Resolves the conversation's working folder path on disk, or null if unavailable. */
  folderOf(conversationKey: string): Promise<string | null> | string | null;
  /** Optional conversations root directory so `clearAll` cleans conversations from prior sessions too. */
  conversationsRoot?(): Promise<string | null> | string | null;
  /** File in the app's own data folder storing each conversation's owned subfolder name (#4392). */
  stateFile?: string;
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
  const state = createConversationFilesState(options.stateFile);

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

  const readManifest = async (folder: string, fileCount = 0): Promise<ManifestData | null> => {
    const raw = await readOwnerFile(join(folder, MANIFEST_FILE), manifestReadLimit(fileCount));
    return raw ? parseManifest(raw) : null;
  };

  const writeManifest = async (folder: string, manifest: ManifestData): Promise<void> => {
    await writeOwnerFileAtomic(join(folder, MANIFEST_FILE), JSON.stringify(manifest));
  };

  /** Removes a mirrored folder recorded by our manifest or app-data record; leaves unowned `library/` intact. */
  const removeInFolder = async (
    folder: string,
    recorded?: RecordedConversationDir | null,
  ): Promise<void> => {
    const manifest = await readManifest(folder, recorded?.fileCount ?? 0);
    const ownedDir =
      manifest?.libraryDir ?? (recorded && recorded.folder === folder ? recorded.libraryDir : null);
    if (!ownedDir) return;
    await Promise.all([
      rm(join(folder, ownedDir), { recursive: true, force: true }),
      rm(join(folder, MANIFEST_FILE), { recursive: true, force: true }),
    ]);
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
      const recorded = await state.get(conversationKey);
      const prevManifest = await readManifest(folder, recorded?.fileCount ?? 0);
      const libraryDir = prevManifest
        ? prevManifest.libraryDir
        : recorded && recorded.folder === folder
          ? recorded.libraryDir
          : await chooseLibraryDir(folder, null);
      const realConversationDir = await realpath(folder).catch(() => folder);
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
        const ensured = new Set<string>();
        await ensureOwnerDir(folder, ensured);

        const recorded = await state.get(conversationKey);
        const readBudget = Math.max(items.length, recorded?.fileCount ?? 0);
        const prevManifest = await readManifest(folder, readBudget);
        let libraryDir: string;
        if (prevManifest) {
          libraryDir = prevManifest.libraryDir;
        } else if (recorded && recorded.folder === folder) {
          // Record missing or unreadable: clear our previously owned folder and lay out fresh.
          await Promise.all([
            rm(join(folder, recorded.libraryDir), { recursive: true, force: true }),
            rm(join(folder, MANIFEST_FILE), { recursive: true, force: true }),
          ]);
          libraryDir = recorded.libraryDir;
        } else {
          if (recorded) await removeInFolder(recorded.folder, recorded);
          const chosen = await chooseLibraryDir(folder, null);
          libraryDir = requestedDir && chosen === requestedDir ? requestedDir : chosen;
        }
        await state.set(conversationKey, { folder, libraryDir, fileCount: readBudget });

        const libraryPath = join(folder, libraryDir);
        await ensureOwnerDir(libraryPath, ensured);
        let dirty = prevManifest === null;
        if (prevManifest === null) {
          await writeManifest(folder, { version: 1, libraryDir, files: {} });
        }

        const wantedFiles = new Set<string>([CONVERSATION_INDEX_FILE]);
        const wantedDirs = new Set<string>();
        const preparedItems = items.map((item) => {
          const segments = toSafeSegments(item.relPath);
          const normRel = segments.join("/");
          wantedFiles.add(normRel);
          for (let i = 1; i < segments.length; i += 1) {
            wantedDirs.add(segments.slice(0, i).join("/"));
          }
          return { item, normRel, absPath: resolve(libraryPath, ...segments) };
        });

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

        if ((generations.get(conversationKey) ?? 0) !== genAtCall) {
          await removeInFolder(folder, { folder, libraryDir, fileCount: readBudget });
          await state.delete(conversationKey);
          return;
        }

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

        if ((generations.get(conversationKey) ?? 0) !== genAtCall) {
          await removeInFolder(folder, { folder, libraryDir, fileCount: readBudget });
          await state.delete(conversationKey);
          return;
        }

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
      });
    },

    clear(conversationKey: string) {
      bump(conversationKey);
      return enqueue(conversationKey, async () => {
        knownKeys.delete(conversationKey);
        const cached = knownFolders.get(conversationKey);
        knownFolders.delete(conversationKey);
        const recorded = await state.get(conversationKey);
        const folder = cached ?? recorded?.folder ?? (await options.folderOf(conversationKey));
        if (folder) await removeInFolder(folder, recorded);
        await state.delete(conversationKey);
      });
    },

    async clearAll() {
      const persisted = await state.all();
      const keys = [...new Set([...knownKeys, ...persisted.map((each) => each.key)])];
      for (const key of keys) bump(key);
      const persistedByKey = new Map(persisted.map((each) => [each.key, each.entry]));
      await Promise.all(
        keys.map((key) =>
          enqueue(key, async () => {
            knownKeys.delete(key);
            const cached = knownFolders.get(key);
            knownFolders.delete(key);
            const recorded = persistedByKey.get(key) ?? (await state.get(key));
            const folder = cached ?? recorded?.folder ?? (await options.folderOf(key));
            if (folder) await removeInFolder(folder, recorded);
            await state.delete(key);
          }),
        ),
      );
      const root = await options.conversationsRoot?.();
      if (root) {
        let entries: Dirent[] = [];
        try {
          entries = await readdir(root, { withFileTypes: true });
        } catch {
          entries = [];
        }
        await runBatched(
          entries.filter((entry) => entry.isDirectory()),
          async (entry) => {
            const child = join(root, entry.name);
            const found = await state.findByFolder(child);
            await removeInFolder(child, found?.entry);
          },
        );
      }
      await state.clear();
    },
  };
}

/** True when `--conversation-files` or `INCARNAMIND_CONVERSATION_FILES=1` enables mirrored Library files (#4392). */
export function isConversationFilesEnabled(
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return argv.includes("--conversation-files") || env.INCARNAMIND_CONVERSATION_FILES === "1";
}

/** Builds the `conversationFiles` and `conversationFilesStore` CoreAdapters fields when enabled. */
export function createHostConversationFilesAdapters(
  ownAi: OwnAiRunner | undefined,
  conversationsRoot: () => string | null,
  stateFile?: string,
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { conversationFiles?: true; conversationFilesStore?: ConversationFilesAdapter } {
  if (!isConversationFilesEnabled(argv, env)) return {};
  return {
    conversationFiles: true,
    conversationFilesStore: createConversationFilesStore({
      folderOf: (key) => ownAi?.folder?.(key) ?? null,
      conversationsRoot,
      ...(stateFile && { stateFile }),
    }),
  };
}

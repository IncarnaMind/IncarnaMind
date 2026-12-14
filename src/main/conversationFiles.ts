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
  MAX_MANIFEST_BYTES,
  type ManifestData,
  type ManifestEntry,
  parseManifest,
  pruneUnexpected,
  readOwnerFile,
  runBatched,
  toSafeSegments,
  writeOwnerFile,
} from "./conversationFilesIo";

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

export interface ConversationFilesStoreOptions {
  /** Resolves the conversation's working folder path on disk, or null if unavailable. */
  folderOf(conversationKey: string): Promise<string | null> | string | null;
  /** Optional conversations root directory so `clearAll` cleans conversations from prior sessions too. */
  conversationsRoot?(): Promise<string | null> | string | null;
}

/**
 * Node filesystem adapter for mirrored per-conversation Library files (#4392): writes under an
 * owned subfolder with owner-only permissions (`0o700`/`0o600`), tracks ownership and metadata
 * safely in `.incarnamind-library-manifest.json` without following symlinks, preserves any
 * pre-existing unowned `library/` folder, and serializes per-conversation sync/clear operations.
 */
export function createConversationFilesStore(
  options: ConversationFilesStoreOptions,
): ConversationFilesAdapter {
  const knownKeys = new Set<string>();
  const knownFolders = new Map<string, string>();
  const chains = new Map<string, Promise<void>>();
  const generations = new Map<string, number>();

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

  const readManifest = async (folder: string): Promise<ManifestData | null> => {
    const raw = await readOwnerFile(join(folder, MANIFEST_FILE), MAX_MANIFEST_BYTES);
    return raw ? parseManifest(raw) : null;
  };

  const writeManifest = async (folder: string, manifest: ManifestData): Promise<void> => {
    await writeOwnerFile(join(folder, MANIFEST_FILE), JSON.stringify(manifest), "");
  };

  /** Removes only a mirrored folder recorded by our manifest; leaves any unowned `library/` intact. */
  const removeInFolder = async (folder: string): Promise<void> => {
    const manifest = await readManifest(folder);
    if (!manifest) return;
    await Promise.all([
      rm(join(folder, manifest.libraryDir), { recursive: true, force: true }),
      rm(join(folder, MANIFEST_FILE), { force: true }),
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
      const prevManifest = await readManifest(folder);
      const libraryDir = await chooseLibraryDir(folder, prevManifest);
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

        const prevManifest = await readManifest(folder);
        const libraryDir = prevManifest
          ? prevManifest.libraryDir
          : requestedDir && (await chooseLibraryDir(folder, null)) === requestedDir
            ? requestedDir
            : await chooseLibraryDir(folder, null);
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
          await removeInFolder(folder);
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
          await removeInFolder(folder);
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
      });
    },

    clear(conversationKey: string) {
      bump(conversationKey);
      return enqueue(conversationKey, async () => {
        knownKeys.delete(conversationKey);
        const cached = knownFolders.get(conversationKey);
        knownFolders.delete(conversationKey);
        const folder = cached ?? (await options.folderOf(conversationKey));
        if (folder) await removeInFolder(folder);
      });
    },

    async clearAll() {
      const keys = [...knownKeys];
      for (const key of keys) bump(key);
      await Promise.all(
        keys.map((key) =>
          enqueue(key, async () => {
            knownKeys.delete(key);
            const cached = knownFolders.get(key);
            knownFolders.delete(key);
            const folder = cached ?? (await options.folderOf(key));
            if (folder) await removeInFolder(folder);
          }),
        ),
      );
      const root = await options.conversationsRoot?.();
      if (!root) return;
      let entries: Dirent[];
      try {
        entries = await readdir(root, { withFileTypes: true });
      } catch {
        return;
      }
      await runBatched(
        entries.filter((entry) => entry.isDirectory()),
        async (entry) => {
          await removeInFolder(join(root, entry.name));
        },
      );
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
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { conversationFiles?: true; conversationFilesStore?: ConversationFilesAdapter } {
  if (!isConversationFilesEnabled(argv, env)) return {};
  return {
    conversationFiles: true,
    conversationFilesStore: createConversationFilesStore({
      folderOf: (key) => ownAi?.folder?.(key) ?? null,
      conversationsRoot,
    }),
  };
}

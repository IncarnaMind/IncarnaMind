import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { chmod, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { OwnAiRunner } from "../core/adapters";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
} from "../core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_LIBRARY_DIR,
} from "../core/agents/conversationFilesFormat";
import {
  ensureOwnerDir,
  fileMatchesManifest,
  MANIFEST_FILE,
  type ManifestData,
  type ManifestEntry,
  parseManifest,
  pruneUnexpected,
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
 * Node filesystem adapter for mirrored per-conversation Library files (#4392): writes under
 * `<conversation>/library/` with owner-only permissions (`0o700`/`0o600`), tracks written metadata
 * in `.incarnamind-library-manifest.json` outside `library/`, and serializes per-conversation
 * sync/clear operations so immediate removal never races an in-flight preparation.
 */
export function createConversationFilesStore(
  options: ConversationFilesStoreOptions,
): ConversationFilesAdapter {
  const knownKeys = new Set<string>();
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

  const removeInFolder = async (folder: string): Promise<void> => {
    await Promise.all([
      rm(join(folder, CONVERSATION_LIBRARY_DIR), { recursive: true, force: true }),
      rm(join(folder, MANIFEST_FILE), { force: true }),
    ]);
  };

  return {
    sync(conversationKey: string, items: readonly ConversationFileSyncItem[], indexText: string) {
      knownKeys.add(conversationKey);
      const genAtCall = generations.get(conversationKey) ?? 0;
      return enqueue(conversationKey, async () => {
        if ((generations.get(conversationKey) ?? 0) !== genAtCall) return;
        const folder = await options.folderOf(conversationKey);
        if (!folder) return;
        const ensured = new Set<string>();
        await ensureOwnerDir(folder, ensured);
        const libraryDir = join(folder, CONVERSATION_LIBRARY_DIR);
        await ensureOwnerDir(libraryDir, ensured);

        const manifestPath = join(folder, MANIFEST_FILE);
        const existingRaw = await readFile(manifestPath, "utf8").catch(() => null);
        const prevManifest = existingRaw ? parseManifest(existingRaw) : null;
        let dirty = prevManifest === null;

        const wantedFiles = new Set<string>([CONVERSATION_INDEX_FILE]);
        const wantedDirs = new Set<string>();
        const preparedItems = items.map((item) => {
          const segments = toSafeSegments(item.relPath);
          const normRel = segments.join("/");
          wantedFiles.add(normRel);
          for (let i = 1; i < segments.length; i += 1) {
            wantedDirs.add(segments.slice(0, i).join("/"));
          }
          return { item, normRel, absPath: resolve(libraryDir, ...segments) };
        });

        if (await pruneUnexpected(libraryDir, "", wantedFiles, wantedDirs)) dirty = true;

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

        const indexKey = sha256(indexText);
        const indexPath = join(libraryDir, CONVERSATION_INDEX_FILE);
        let nextIndex = prevManifest?.index;
        if (!(await fileMatchesManifest(indexPath, indexKey, nextIndex))) {
          dirty = true;
          nextIndex = await writeOwnerFile(indexPath, indexText, indexKey);
        }

        if (dirty) {
          const nextManifest: ManifestData = {
            version: 1,
            ...(nextIndex && { index: nextIndex }),
            files: nextFiles,
          };
          await writeFile(manifestPath, JSON.stringify(nextManifest), {
            encoding: "utf8",
            mode: 0o600,
          });
          if (process.platform !== "win32") {
            await chmod(manifestPath, 0o600).catch(() => undefined);
          }
        }
      });
    },

    clear(conversationKey: string) {
      bump(conversationKey);
      return enqueue(conversationKey, async () => {
        knownKeys.delete(conversationKey);
        const folder = await options.folderOf(conversationKey);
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
            const folder = await options.folderOf(key);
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

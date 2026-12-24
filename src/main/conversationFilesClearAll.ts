import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/adapters";
import { UnverifiedConversationFolderError } from "../core/agents/conversationFilesAdapter";
import { canSafelyClearDir, removeMirroredFolder, runBatchedAll } from "./conversationFilesDirs";
import { clearOneConversationFolder } from "./conversationFilesEvict";
import { errorCode } from "./conversationFilesIo";
import { throwIfSkipped, throwWithLeftBehind } from "./conversationFilesLeft";
import type { RootSweepDeps } from "./conversationFilesRootSweep";
import type { RecordedConversationDir } from "./conversationFilesState";
import { canonicalFolderKey, type KeyedQueue } from "./conversationFilesVerify";
import { conversationOfFolder } from "./conversationsFolder";

/** Walks `root` to clear any remaining owned conversation folders not already visited (#4392). */
async function clearRootConversations(
  root: string,
  attemptedFolders: ReadonlySet<string>,
  persisted: ReadonlyArray<{ key: string; entry: RecordedConversationDir }>,
  deleteKey: (key: string) => Promise<void>,
  enqueueFolder: KeyedQueue,
  log?: Logger,
  loggedUnverifiedFolders?: Set<string>,
  restoreKey?: (key: string, entry: RecordedConversationDir) => Promise<void>,
  logAmbiguousOrphans?: boolean,
  onLeft?: (folder: string) => void,
): Promise<unknown[]> {
  let entries: Dirent[] = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    return errorCode(error) === "ENOENT" ? [] : [error];
  }
  return runBatchedAll(
    entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink()),
    async (entry) => {
      const child = join(root, entry.name);
      if (attemptedFolders.has(child)) return;
      if (entry.isSymbolicLink()) {
        if (conversationOfFolder(entry.name)) throw new UnverifiedConversationFolderError(child);
        return;
      }
      // The start sweep may be removing the same folder: two at once left its manifest (#1741).
      await enqueueFolder(await canonicalFolderKey(child), async () => {
        const found = persisted.find((each) => each.entry.folder === child);
        if (found) {
          if (!(await canSafelyClearDir(child, root))) {
            throw new UnverifiedConversationFolderError(child);
          }
          await deleteKey(found.key);
        }
        const outcome = await removeMirroredFolder(child, found?.entry, {
          root,
          loggedUnverifiedFolders,
          logAmbiguousOrphans,
          log,
          onLeft,
        });
        if (outcome === "skipped") {
          if (found) await restoreKey?.(found.key, found.entry).catch(() => undefined);
          throw new UnverifiedConversationFolderError(child);
        }
      });
    },
  );
}

/** Clears all known, persisted, and root-resident mirrored Library folders (#4392). */
export async function clearAllConversationFolders(
  deps: RootSweepDeps,
  bump: (key: string) => number,
  enqueue: KeyedQueue,
  enqueueFolder: KeyedQueue,
): Promise<void> {
  const root = await deps.currentRoot();
  const errors: unknown[] = [];
  let persisted: ReadonlyArray<{ key: string; entry: RecordedConversationDir }> = [];
  try {
    persisted = await deps.state.all();
  } catch (error) {
    errors.push(error);
  }
  const keys = [...new Set([...deps.knownKeys, ...persisted.map((each) => each.key)])];
  for (const key of keys) bump(key);
  const persistedByKey = new Map(persisted.map((each) => [each.key, each.entry]));
  const attemptedFolders = new Set<string>();
  const left = new Set<string>();
  const keyErrors = await runBatchedAll(keys, (key) =>
    enqueue(key, async () => {
      let skippedFolder: string | undefined;
      const outcome = await clearOneConversationFolder(deps, key, {
        preloadedRecord: persistedByKey.get(key) ?? null,
        attemptedFolders,
        onSkippedFolder: (folderPath) => {
          skippedFolder = folderPath;
        },
        onLeft: (folder) => left.add(folder),
      });
      throwIfSkipped(outcome, skippedFolder);
    }),
  );
  errors.push(...keyErrors);
  if (root) {
    errors.push(
      ...(await clearRootConversations(
        root,
        attemptedFolders,
        persisted,
        (key) => deps.state.delete(key),
        enqueueFolder,
        deps.log,
        deps.loggedUnverifiedFolders,
        (key, entry) => deps.state.set(key, entry),
        deps.logAmbiguousOrphans,
        (folder) => left.add(folder),
      )),
    );
  }
  if (errors.length === 0) await deps.state.clear();
  throwWithLeftBehind(errors, left);
}

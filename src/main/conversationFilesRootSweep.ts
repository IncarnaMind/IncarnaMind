import type { Dirent } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/adapters";
import type { ConversationFilesEvictOptions } from "../core/agents/conversationFilesAdapter";
import {
  clearRootConversations,
  removeMirroredFolder,
  runBatchedAll,
} from "./conversationFilesDirs";
import { clearOneConversationFolder } from "./conversationFilesEvict";
import { errorCode } from "./conversationFilesIo";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";

export interface RootSweepDeps {
  readonly state: ConversationFilesState;
  readonly knownKeys: Set<string>;
  readonly knownFolders: Map<string, string>;
  folderOf(key: string): Promise<string | null> | string | null;
  currentRoot(): Promise<string | null>;
  readonly loggedUnverifiedFolders?: Set<string>;
  readonly log?: Logger;
}

/**
 * Persists `pendingClear: true` on an existing conversation record so a disconnect or revoke clear
 * survives an app restart without waiting on `folderOf` or an in-flight sync (#4392).
 */
export async function markConversationPendingClear(
  deps: RootSweepDeps,
  key: string,
): Promise<void> {
  const recorded = await deps.state.get(key);
  if (recorded) {
    await deps.state.markPendingClear(key);
  }
}

async function addFolderAndReal(target: Set<string>, folder: string): Promise<void> {
  target.add(folder);
  const real = await realpath(folder).catch(() => null);
  if (real) target.add(real);
}

/**
 * Scans our own `conversationsRoot` for unrecorded folders left behind by a crash between
 * `state.delete` and folder removal (#4392). Removes only folders holding a valid manifest; leaves
 * folders with no manifest or an invalid manifest untouched (logging ambiguous ones once per run),
 * and never scans outside `conversationsRoot`.
 */
export async function evictUnrecordedRootFolders(
  deps: RootSweepDeps,
  options: ConversationFilesEvictOptions,
  protectedNow: (key: string) => boolean,
): Promise<number> {
  const root = await deps.currentRoot();
  if (!root) return 0;

  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error: unknown) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return 0;
    deps.log?.warn("agents.conversationFiles.evictFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return 0;
  }

  const protectedFolders = new Set<string>();
  const surviving = await deps.state.all();
  for (const { entry } of surviving) {
    await addFolderAndReal(protectedFolders, entry.folder);
  }
  const candidateKeys = new Set<string>([...deps.knownKeys, ...(options.protectKeys ?? [])]);
  for (const key of candidateKeys) {
    if (!protectedNow(key)) continue;
    const folder = deps.knownFolders.get(key) ?? (await deps.folderOf(key));
    if (folder) await addFolderAndReal(protectedFolders, folder);
  }

  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const child = join(root, entry.name);
    const realChild = await realpath(child).catch(() => null);
    if (!realChild || protectedFolders.has(child) || protectedFolders.has(realChild)) continue;
    if ((await deps.state.findByFolder(child)) !== null) continue;
    if (realChild !== child && (await deps.state.findByFolder(realChild)) !== null) continue;
    try {
      const outcome = await removeMirroredFolder(child, null, {
        root,
        loggedUnverifiedFolders: deps.loggedUnverifiedFolders,
        log: deps.log,
      });
      if (outcome === "removed") removed += 1;
    } catch (error) {
      deps.log?.warn("agents.conversationFiles.evictFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  return removed;
}

/** Clears all known, persisted, and root-resident mirrored Library folders (#4392). */
export async function clearAllConversationFolders(
  deps: RootSweepDeps,
  bump: (key: string) => number,
  enqueue: <T>(key: string, task: () => Promise<T>) => Promise<T>,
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
  const keyErrors = await runBatchedAll(keys, (key) =>
    enqueue(key, async () => {
      const outcome = await clearOneConversationFolder(deps, key, {
        preloadedRecord: persistedByKey.get(key) ?? null,
        attemptedFolders,
      });
      if (outcome === "skipped") {
        throw new Error("Mirrored Library folder could not be verified or cleared.");
      }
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
        deps.log,
        deps.loggedUnverifiedFolders,
        (key, entry) => deps.state.set(key, entry),
      )),
    );
  }
  if (errors.length === 0) await deps.state.clear();
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to clear one or more mirrored Library folders.");
  }
}

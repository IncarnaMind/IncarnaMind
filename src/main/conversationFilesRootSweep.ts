import type { Dirent } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/adapters";
import {
  type ConversationFilesEvictOptions,
  UnverifiedConversationFolderError,
} from "../core/agents/conversationFilesAdapter";
import { EVERY_CONVERSATION } from "../core/agents/conversationFilesWork";
import {
  canSafelyClearDir,
  readManifestStatus,
  removeMirroredFolder,
  runBatchedAll,
} from "./conversationFilesDirs";
import { clearOneConversationFolder } from "./conversationFilesEvict";
import { errorCode } from "./conversationFilesIo";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";
import type { ClearOneDeps } from "./conversationFilesStoreOptions";
import { noticeFolderPath } from "./conversationFilesVerify";
import { CONVERSATION_KEY } from "./conversationsFolder";

export interface RootSweepDeps {
  readonly state: ConversationFilesState;
  readonly knownKeys: Set<string>;
  readonly knownFolders: Map<string, string>;
  folderOf(key: string): Promise<string | null> | string | null;
  currentRoot(): Promise<string | null>;
  readonly loggedUnverifiedFolders?: Set<string>;
  readonly logAmbiguousOrphans?: boolean;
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
  await deps.state.markPendingClear(key);
}

/**
 * Marks to be removed at the next start, whatever the switch says, each conversation whose layout
 * or removal a quit cut short (#1741); `EVERY_CONVERSATION` marks every one recorded or known.
 */
export async function markUnfinishedPendingClear(
  deps: RootSweepDeps,
  unfinished: ReadonlySet<string>,
): Promise<void> {
  const keys = new Set([...unfinished].filter((key) => key !== EVERY_CONVERSATION));
  // Folders with no saved state need no mark: the next start's sweep removes them as unrecorded.
  if (unfinished.has(EVERY_CONVERSATION)) {
    for (const { key } of await deps.state.all()) keys.add(key);
    for (const key of deps.knownKeys) keys.add(key);
  }
  for (const key of keys) {
    const folder = deps.knownFolders.get(key);
    const read = folder ? await readManifestStatus(folder) : null;
    const libraryDir = read?.kind === "ok" ? read.manifest.libraryDir : undefined;
    await deps.state.markPendingClear(key, folder ? { folder, libraryDir } : undefined);
  }
}

async function folderMatches(
  candidate: string,
  child: string,
  realChild: string,
): Promise<boolean> {
  if (candidate === child || candidate === realChild) return true;
  const realCandidate = await realpath(candidate).catch(() => null);
  return realCandidate === realChild;
}

async function keyForChildFolder(
  deps: RootSweepDeps,
  entryName: string,
  child: string,
  realChild: string,
): Promise<string | null> {
  for (const [key, folder] of deps.knownFolders.entries()) {
    if (await folderMatches(folder, child, realChild)) return key;
  }
  // A name that is no conversation key, such as "<key> (moved)", is no conversation's: the
  // manifest alone decides whether the folder is ours.
  if (!CONVERSATION_KEY.test(entryName)) return null;
  const byName = await deps.folderOf(entryName);
  if (byName && (await folderMatches(byName, child, realChild))) return entryName;
  return null;
}

async function isChildFolderProtectedNow(
  deps: RootSweepDeps,
  options: ConversationFilesEvictOptions,
  protectedNow: (key: string) => boolean,
  entryName: string,
  matchedKey: string | null,
  child: string,
  realChild: string,
): Promise<boolean> {
  if ((matchedKey && protectedNow(matchedKey)) || protectedNow(entryName)) return true;
  const candidateKeys = new Set<string>([...deps.knownKeys, ...(options.protectKeys ?? [])]);
  for (const key of candidateKeys) {
    if (!protectedNow(key)) continue;
    const folder = deps.knownFolders.get(key) ?? (await deps.folderOf(key));
    if (folder && (await folderMatches(folder, child, realChild))) return true;
  }
  return false;
}

/**
 * Scans our own `conversationsRoot` for unrecorded folders left behind by a crash between
 * `state.delete` and folder removal (#4392). Holds back when the state file was corrupt on load,
 * runs each check and removal inside the conversation's and folder's serialized queue, re-reads
 * the protected set at removal time, and removes only folders whose manifest proves ownership.
 */
export async function evictUnrecordedRootFolders(
  deps: RootSweepDeps,
  options: ConversationFilesEvictOptions,
  protectedNow: (key: string) => boolean,
  enqueue: <T>(key: string, task: () => Promise<T>) => Promise<T>,
  enqueueFolder: <T>(folderKey: string, task: () => Promise<T>) => Promise<T>,
): Promise<number> {
  if (await deps.state.wasCorrupt()) return 0;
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

  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const child = join(root, entry.name);
    const realChild = await realpath(child).catch(() => null);
    if (!realChild) continue;
    try {
      const matchedKey = await keyForChildFolder(deps, entry.name, child, realChild);
      const runWork = async (): Promise<boolean> => {
        if (matchedKey && (await deps.state.get(matchedKey)) !== null) return false;
        if ((await deps.state.findByFolder(child)) !== null) return false;
        if (realChild !== child && (await deps.state.findByFolder(realChild)) !== null)
          return false;
        if (
          await isChildFolderProtectedNow(
            deps,
            options,
            protectedNow,
            entry.name,
            matchedKey,
            child,
            realChild,
          )
        ) {
          return false;
        }
        const outcome = await removeMirroredFolder(child, null, {
          root,
          shouldAbort: () =>
            (matchedKey ? protectedNow(matchedKey) : false) || protectedNow(entry.name),
          loggedUnverifiedFolders: deps.loggedUnverifiedFolders,
          logAmbiguousOrphans: options.logAmbiguousOrphans ?? deps.logAmbiguousOrphans,
          log: deps.log,
        });
        return outcome === "removed";
      };
      const didRemove = matchedKey
        ? await enqueue(matchedKey, () => enqueueFolder(realChild, runWork))
        : await enqueueFolder(realChild, runWork);
      if (didRemove) {
        deps.loggedUnverifiedFolders?.delete(`evict-failed:${realChild}`);
        removed += 1;
      }
    } catch (error) {
      const logKey = `evict-failed:${realChild}`;
      if (!deps.loggedUnverifiedFolders?.has(logKey)) {
        deps.loggedUnverifiedFolders?.add(logKey);
        deps.log?.warn("agents.conversationFiles.evictFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
  }
  return removed;
}

/** Walks `root` to clear any remaining owned conversation folders not already visited (#4392). */
async function clearRootConversations(
  root: string,
  attemptedFolders: ReadonlySet<string>,
  persisted: ReadonlyArray<{ key: string; entry: RecordedConversationDir }>,
  deleteKey: (key: string) => Promise<void>,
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
    entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink()),
    async (entry) => {
      const child = join(root, entry.name);
      if (attemptedFolders.has(child)) return;
      const found = persisted.find((each) => each.entry.folder === child);
      if (found) {
        if (!(await canSafelyClearDir(child, root))) {
          throw new UnverifiedConversationFolderError(await noticeFolderPath(child));
        }
        await deleteKey(found.key);
      }
      let left = false;
      const outcome = await removeMirroredFolder(child, found?.entry, {
        root,
        loggedUnverifiedFolders,
        logAmbiguousOrphans,
        log,
        onLeft: () => {
          left = true;
        },
      });
      if (left && outcome !== "skipped") onLeft?.(child);
      if (outcome === "skipped") {
        if (found) await restoreKey?.(found.key, found.entry).catch(() => undefined);
        throw new UnverifiedConversationFolderError(await noticeFolderPath(child));
      }
    },
  );
}

/** A folder a clear the User asked for left holding copies of their Documents, as it is told (#4392). */
export function leftBehind(
  left: ReadonlySet<string>,
): Promise<UnverifiedConversationFolderError[]> {
  return Promise.all(
    [...left].map(
      async (folder) => new UnverifiedConversationFolderError(await noticeFolderPath(folder)),
    ),
  );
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
  const left = new Set<string>();
  const keyErrors = await runBatchedAll(keys, (key) =>
    enqueue(key, async () => {
      let skippedFolder: string | undefined;
      const keyLeft = new Set<string>();
      const outcome = await clearOneConversationFolder(deps, key, {
        preloadedRecord: persistedByKey.get(key) ?? null,
        attemptedFolders,
        onSkippedFolder: (folderPath) => {
          skippedFolder = folderPath;
        },
        onLeft: (folder) => keyLeft.add(folder),
      });
      if (outcome === "skipped") {
        throw skippedFolder
          ? new UnverifiedConversationFolderError(skippedFolder)
          : new Error("Mirrored Library folder could not be verified or cleared.");
      }
      for (const folder of keyLeft) left.add(folder);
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
        deps.logAmbiguousOrphans,
        (folder) => left.add(folder),
      )),
    );
  }
  if (errors.length === 0) await deps.state.clear();
  // Each press says what is still there, never that all is gone while it isn't (#4392).
  errors.push(...(await leftBehind(left)));
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to clear one or more mirrored Library folders.");
  }
}

/**
 * Evicts a single conversation key after rechecking protection at every async boundary (#4392):
 * returns true only when mirrored files were removed or already absent (never on a safety skip).
 */
export async function evictOneConversationKey(
  deps: ClearOneDeps & { readonly bump: (key: string) => number },
  key: string,
  expectedLastUsedAt: number | undefined,
  isProtected: () => boolean,
  logAmbiguousOrphans?: boolean,
): Promise<boolean> {
  if (isProtected()) return false;
  const latest = await deps.state.get(key);
  if (!latest || isProtected()) return false;
  if (
    expectedLastUsedAt !== undefined &&
    !latest.pendingClear &&
    (latest.lastUsedAt ?? 0) > expectedLastUsedAt
  ) {
    return false;
  }
  const root = await deps.currentRoot();
  const ownFolder = deps.knownFolders.get(key) ?? (await deps.folderOf(key));
  if (isProtected()) return false;
  deps.bump(key);
  const outcome = await clearOneConversationFolder(deps, key, {
    preloadedRecord: latest,
    preloadedRoot: root,
    preloadedOwnFolder: ownFolder,
    shouldAbort: isProtected,
    keepRecordOnSkip: true,
    logAmbiguousOrphans,
  });
  return outcome === "removed" || outcome === "already-absent";
}

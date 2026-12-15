import type { Dirent } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Logger } from "../core/adapters";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
import {
  errorCode,
  fileMatchesManifest,
  type ManifestData,
  toSafeSegments,
} from "./conversationFilesIo";
import {
  isCandidateMirroredDir,
  isStrictlyInside,
  type MirrorRemovalResult,
  type SafeDirCheck,
} from "./conversationFilesSafe";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";

/** Consecutive safety-skip failures before an un-clearable record (e.g. symlink) is dropped (#4392). */
export const MAX_UNSAFE_RECORD_SKIPS = 3;

/** Creates a FIFO async queue keyed by string id or canonical folder path (#4392). */
export function createKeyedQueue() {
  const chains = new Map<string, Promise<void>>();
  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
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
}

/** Resolves a stable canonical folder key even before the leaf directory is created (#4392). */
export async function canonicalFolderKey(folder: string): Promise<string> {
  const existing = await realpath(folder).catch(() => null);
  if (existing) return existing;
  const parent = await realpath(dirname(folder)).catch(() => null);
  return parent ? join(parent, basename(folder)) : folder;
}

/**
 * Updates or drops an un-clearable tracked record after a safety skip (#4392): drops at once when
 * `recorded.folder` is outside the current `root`, and after `MAX_UNSAFE_RECORD_SKIPS` consecutive
 * failures for other unsafe states (such as a symbolic link left in place).
 */
export async function settleUnsafeRecordedSkip(
  deps: {
    readonly state: ConversationFilesState;
    readonly knownKeys: Set<string>;
    readonly knownFolders: Map<string, string>;
    readonly log?: Logger;
  },
  params: {
    readonly key: string;
    readonly recorded: RecordedConversationDir;
    readonly root: string | null;
    readonly dirCheck?: SafeDirCheck;
    readonly reasonOverride?: string;
    readonly alreadyDeleted?: boolean;
    readonly anyRemoved: boolean;
  },
): Promise<MirrorRemovalResult> {
  const { state, knownKeys, knownFolders, log } = deps;
  const { key, recorded, root, dirCheck, anyRemoved } = params;
  if (root && dirCheck && !dirCheck.ok && dirCheck.reason === "outside-root") {
    if (!params.alreadyDeleted) await state.delete(key);
    knownKeys.delete(key);
    knownFolders.delete(key);
    log?.warn("agents.conversationFiles.droppedUnsafeRecord", { reason: "outside-root" });
    return "skipped";
  }
  const nextSkips = (recorded.unsafeSkipCount ?? 0) + 1;
  if (nextSkips >= MAX_UNSAFE_RECORD_SKIPS) {
    if (!params.alreadyDeleted) await state.delete(key);
    knownKeys.delete(key);
    knownFolders.delete(key);
    log?.warn("agents.conversationFiles.droppedUnsafeRecord", {
      reason:
        params.reasonOverride ?? (dirCheck && !dirCheck.ok ? dirCheck.reason : "outside-expected"),
    });
    return anyRemoved ? "removed" : "already-absent";
  }
  await state.set(key, { ...recorded, unsafeSkipCount: nextSkips });
  return "skipped";
}

/** Re-marks `pendingClear` after a folder-removal failure if the subfolder still exists (#4392). */
export async function markPendingClearIfStillPresent(
  state: ConversationFilesState,
  key: string,
  ownFolder: string,
  libraryDir: string,
  readLibraryDir: () => Promise<string | undefined>,
): Promise<void> {
  const dirName = libraryDir || (await readLibraryDir());
  if (!dirName) return;
  const stillExists = await lstat(join(ownFolder, dirName))
    .then(() => true)
    .catch(() => false);
  if (stillExists) {
    await state
      .markPendingClear(key, { folder: ownFolder, libraryDir: dirName })
      .catch(() => undefined);
  }
}

/**
 * Verifies that an unrecorded in-folder manifest genuinely owns the mirrored subfolder before
 * removing it without an app-data record (#4392): requires a candidate mirrored directory name,
 * a real non-symlink directory strictly inside `folder`, a matching `INDEX.txt` entry, and that
 * every file and subdirectory inside matches what the manifest lists.
 */
export async function verifyManifestOwnsDir(
  folder: string,
  manifest: ManifestData,
): Promise<boolean> {
  if (!isCandidateMirroredDir(manifest.libraryDir)) return false;
  if (!manifest.index) return false;
  const target = join(folder, manifest.libraryDir);
  let targetInfo: Awaited<ReturnType<typeof lstat>>;
  try {
    targetInfo = await lstat(target);
  } catch {
    return false;
  }
  if (targetInfo.isSymbolicLink() || !targetInfo.isDirectory()) return false;
  let realFolder: string;
  let realTarget: string;
  try {
    realFolder = await realpath(folder);
    realTarget = await realpath(target);
  } catch {
    return false;
  }
  if (!isStrictlyInside(realFolder, realTarget)) return false;

  const indexPath = join(target, CONVERSATION_INDEX_FILE);
  if (!(await fileMatchesManifest(indexPath, manifest.index.contentKey, manifest.index))) {
    return false;
  }

  const allowedDirs = new Set<string>();
  const normalizedFiles = new Map<string, (typeof manifest.files)[string]>();
  for (const [relPath, entry] of Object.entries(manifest.files)) {
    let segments: string[];
    try {
      segments = toSafeSegments(relPath);
    } catch {
      return false;
    }
    const norm = segments.join("/");
    normalizedFiles.set(norm, entry);
    for (let i = 1; i < segments.length; i += 1) {
      allowedDirs.add(segments.slice(0, i).join("/"));
    }
  }

  const walk = async (absDir: string, relPrefix: string): Promise<boolean> => {
    let entries: Dirent[];
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch (error: unknown) {
      return errorCode(error) === "ENOENT";
    }
    for (const entry of entries) {
      const name = String(entry.name);
      const rel = relPrefix === "" ? name : `${relPrefix}/${name}`;
      const abs = join(absDir, name);
      if (entry.isSymbolicLink()) return false;
      if (entry.isDirectory()) {
        if (!allowedDirs.has(rel)) return false;
        if (!(await walk(abs, rel))) return false;
        continue;
      }
      if (!entry.isFile()) return false;
      if (rel === CONVERSATION_INDEX_FILE) continue;
      const expected = normalizedFiles.get(rel);
      if (!expected) return false;
      if (!(await fileMatchesManifest(abs, expected.contentKey, expected))) return false;
    }
    return true;
  };

  return walk(target, "");
}

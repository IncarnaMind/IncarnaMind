import { chmod, lstat, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Logger } from "../core/adapters";
import type { ConversationFileSyncItem } from "../core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../core/agents/conversationFilesFormat";
import { clearOurCopies } from "./conversationFilesAdopt";
import { batchToWrite, writeCopy } from "./conversationFilesCopyText";
import {
  ensureOwnerDir,
  errorCode,
  fileMatchesManifest,
  isSafeSingleSegment,
  MANIFEST_FILE,
  type ManifestData,
  type ManifestEntry,
  mergeManifest,
  parseManifest,
  readOwnerFileStatus,
  SYNC_CONCURRENCY,
  toSafeSegments,
} from "./conversationFilesIo";

export { targetBindingsOf } from "../core/agents/conversationFilesPaths";

import {
  canSafelyClearDir,
  type ManifestLookupResult,
  type MirrorRemovalResult,
  removeManifestFile,
  removeMirroredFolder as removeMirroredFolderSafe,
  removeOwnedSubfolder,
  verifySafeConversationDir,
  verifySyncConversationDir,
} from "./conversationFilesSafe";
import {
  manifestReadLimit,
  type RecordedConversationDir,
  removeLeftoverTemps,
  writeOwnerFileAtomic,
} from "./conversationFilesState";
import {
  removeVerifiedSubfolder,
  verifyManifestOwnsDirWithIds,
} from "./conversationFilesVerifiedRemove";

export {
  canSafelyClearDir,
  type MirrorRemovalResult,
  removeManifestFile,
  removeOwnedSubfolder,
  verifySafeConversationDir,
  verifySyncConversationDir,
};

export const STAT_BATCH_SIZE = 32;
export const WRITE_CONCURRENCY = 8;

export type ManifestRead =
  | { readonly kind: "ok"; readonly manifest: ManifestData }
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | { readonly kind: "error"; readonly error: Error };

/** Reads the file list with the limit its record sizes: entries, and bytes as last written. */
export async function readManifestStatus(
  folder: string,
  recorded?: { readonly fileCount: number; readonly manifestBytes?: number } | null,
): Promise<ManifestRead> {
  const read = await readOwnerFileStatus(
    join(folder, MANIFEST_FILE),
    manifestReadLimit(recorded?.fileCount ?? 0, recorded?.manifestBytes),
  );
  if (read.kind !== "ok") return read;
  const manifest = parseManifest(read.text);
  return manifest ? { kind: "ok", manifest } : { kind: "invalid" };
}

/**
 * The library a manifest names, when every file in it is a copy the manifest lists: a record made
 * from it lets the next start remove that library without checking it again (#4510).
 */
export async function wholeLibraryOf(folder: string): Promise<string | undefined> {
  const read = await readManifestStatus(folder);
  if (read.kind !== "ok") return undefined;
  return (await verifyManifestOwnsDirWithIds(folder, read.manifest))
    ? read.manifest.libraryDir
    : undefined;
}

export async function writeManifest(
  folder: string,
  manifest: ManifestData,
  prev?: ManifestData | null,
): Promise<number> {
  const text = JSON.stringify(mergeManifest(prev, manifest));
  await writeOwnerFileAtomic(join(folder, MANIFEST_FILE), text);
  return Buffer.byteLength(text, "utf8");
}

export async function removeMirroredFolder(
  folder: string,
  recorded?: RecordedConversationDir | null,
  options?: {
    readonly root?: string | null;
    readonly expectedFolder?: string | null;
    readonly manifestOnly?: boolean;
    readonly shouldAbort?: () => boolean;
    readonly loggedUnverifiedFolders?: Set<string>;
    readonly logAmbiguousOrphans?: boolean;
    readonly log?: Logger;
    readonly onLeft?: (folder: string) => void;
  },
): Promise<MirrorRemovalResult> {
  const outcome = await removeMirroredFolderSafe(
    folder,
    recorded,
    async (dir): Promise<ManifestLookupResult> => {
      const read = await readManifestStatus(dir, recorded);
      if (read.kind === "ok") {
        if (
          options?.expectedFolder &&
          recorded?.folder === dir &&
          recorded.libraryDir === read.manifest.libraryDir
        ) {
          return { kind: "ok", libraryDir: read.manifest.libraryDir, verifiedForUnrecorded: true };
        }
        const verified = await verifyManifestOwnsDirWithIds(dir, read.manifest);
        return {
          kind: "ok",
          libraryDir: read.manifest.libraryDir,
          verifiedForUnrecorded: verified !== null,
          ...(verified
            ? { removeVerified: () => removeVerifiedSubfolder(dir, verified) }
            : { removeOurs: () => clearOurCopies(dir, read.manifest, options?.log) }),
        };
      }
      return { kind: read.kind };
    },
    options,
  );
  if (outcome === "removed") await removeLeftoverTemps(join(folder, MANIFEST_FILE), options?.log);
  return outcome;
}

export async function runBatched<T>(
  items: readonly T[],
  run: (item: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += SYNC_CONCURRENCY) {
    // Wait for every writer in the batch to finish before rethrowing so clear cannot race them (#4392).
    const settled = await Promise.allSettled(items.slice(i, i + SYNC_CONCURRENCY).map(run));
    const failed = settled.find((each) => each.status === "rejected");
    if (failed) throw failed.reason;
  }
}

/** Runs every item in batches, continuing after failures and returning all rejection reasons (#4392). */
export async function runBatchedAll<T>(
  items: readonly T[],
  run: (item: T) => Promise<void>,
): Promise<unknown[]> {
  const errors: unknown[] = [];
  for (let i = 0; i < items.length; i += SYNC_CONCURRENCY) {
    const settled = await Promise.allSettled(items.slice(i, i + SYNC_CONCURRENCY).map(run));
    for (const each of settled) {
      if (each.status === "rejected") errors.push(each.reason);
    }
  }
  return errors;
}

/** Checks unchanged files and writes dirty ones in yielded slices so large syncs never block the event loop. */
export async function syncFilesSliced(params: {
  readonly preparedItems: ReadonlyArray<{
    readonly item: ConversationFileSyncItem;
    readonly normRel: string;
    readonly absPath: string;
  }>;
  readonly prevFiles: Readonly<Record<string, ManifestEntry>> | undefined;
  readonly ensured: Set<string>;
  readonly isStale: () => boolean;
  readonly maybeYield: () => Promise<void>;
  readonly readable?: () => (relPath: string) => boolean;
}): Promise<{
  readonly nextFiles: Record<string, ManifestEntry>;
  readonly dirty: boolean;
  /** Files whose copy before could not be replaced, kept with its entry (see `writeCopy`). */
  readonly kept: ReadonlySet<string>;
}> {
  const nextFiles: Record<string, ManifestEntry> = {};
  const kept = new Set<string>();
  const toWrite: Array<{
    readonly item: ConversationFileSyncItem;
    readonly normRel: string;
    readonly absPath: string;
  }> = [];

  for (let i = 0; i < params.preparedItems.length; i += STAT_BATCH_SIZE) {
    if (params.isStale()) return { nextFiles, dirty: false, kept };
    const batch = params.preparedItems.slice(i, i + STAT_BATCH_SIZE);
    await Promise.all(
      batch.map(async (entry) => {
        if (params.isStale()) return;
        const prevEntry = params.prevFiles?.[entry.normRel];
        if (await fileMatchesManifest(entry.absPath, entry.item.contentKey, prevEntry)) {
          if (prevEntry) nextFiles[entry.normRel] = prevEntry;
        } else {
          toWrite.push(entry);
        }
      }),
    );
    await params.maybeYield();
  }

  const dirty = toWrite.length > 0;
  for (let i = 0; i < toWrite.length; i += WRITE_CONCURRENCY) {
    if (params.isStale()) return { nextFiles, dirty, kept };
    const batch = toWrite.slice(i, i + WRITE_CONCURRENCY);
    const writing = await batchToWrite(batch, params);
    if (writing === null) return { nextFiles, dirty, kept };
    if (params.isStale()) return { nextFiles, dirty, kept };
    const settled = await Promise.allSettled(
      writing.map(async (entry) => {
        if (params.isStale()) return;
        await ensureOwnerDir(dirname(entry.absPath), params.ensured);
        const written = await writeCopy(entry, params);
        const before = params.prevFiles?.[entry.normRel];
        if (written === "kept") {
          kept.add(entry.normRel);
          if (before) nextFiles[entry.normRel] = before;
        } else if (written) nextFiles[entry.normRel] = written;
      }),
    );
    const failed = settled.find((each) => each.status === "rejected");
    if (failed) throw failed.reason;
    await params.maybeYield();
  }
  return { nextFiles, dirty, kept };
}

/** Chooses our mirrored subfolder name without touching any pre-existing unowned `library/` (#4392). */
export async function chooseLibraryDir(
  folder: string,
  prevManifest: ManifestData | null,
): Promise<string> {
  if (prevManifest) return prevManifest.libraryDir;
  const existsAt = async (name: string): Promise<boolean> => {
    try {
      await lstat(join(folder, name));
      return true;
    } catch (error: unknown) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
  };
  if (!(await existsAt(CONVERSATION_LIBRARY_DIR))) return CONVERSATION_LIBRARY_DIR;
  if (!(await existsAt(CONVERSATION_LIBRARY_FALLBACK_DIR))) {
    return CONVERSATION_LIBRARY_FALLBACK_DIR;
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${CONVERSATION_LIBRARY_FALLBACK_DIR}-${n}`;
    if (!(await existsAt(candidate))) return candidate;
  }
}

/** Claims a brand-new mirrored subfolder via exclusive `mkdir` so a concurrent User folder is never taken over (#4392). */
export async function claimNewLibraryDir(folder: string, preferredDir?: string): Promise<string> {
  const tryCreate = async (name: string): Promise<boolean> => {
    const full = join(folder, name);
    try {
      await mkdir(full, { recursive: false, mode: 0o700 });
      if (process.platform !== "win32") await chmod(full, 0o700).catch(() => undefined);
      return true;
    } catch (error: unknown) {
      if (errorCode(error) === "EEXIST") return false;
      throw error;
    }
  };
  const first: string[] = [];
  if (preferredDir && isSafeSingleSegment(preferredDir)) first.push(preferredDir);
  if (!first.includes(CONVERSATION_LIBRARY_DIR)) first.push(CONVERSATION_LIBRARY_DIR);
  if (!first.includes(CONVERSATION_LIBRARY_FALLBACK_DIR)) {
    first.push(CONVERSATION_LIBRARY_FALLBACK_DIR);
  }
  for (const name of first) {
    if (await tryCreate(name)) return name;
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${CONVERSATION_LIBRARY_FALLBACK_DIR}-${n}`;
    if (await tryCreate(candidate)) return candidate;
  }
}

/** Validates sync item paths and collects expected file and directory sets under `libraryPath`. */
export function prepareSyncItems(items: readonly ConversationFileSyncItem[], libraryPath: string) {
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
  return { wantedFiles, wantedDirs, preparedItems };
}

/** True when `--conversation-files` or `INCARNAMIND_CONVERSATION_FILES=1` enables mirrored Library files (#4392). */
export function isConversationFilesEnabled(
  argv: readonly string[] = process.argv,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return argv.includes("--conversation-files") || env.INCARNAMIND_CONVERSATION_FILES === "1";
}

import { lstat, realpath, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  ConversationFilesAdapter,
  ConversationFolderListingItem,
  LaidOutConversationRecord,
} from "../core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
import { type AsideBin, foldersToMoveAside, holdsOnly } from "./conversationFilesAside";
import {
  errorCode,
  MANIFEST_FILE,
  parseManifest,
  readOwnerFileStatus,
  toSafeSegments,
  writeOwnerFile,
} from "./conversationFilesIo";
import { sha256 } from "./conversationFilesListings";
import { isStrictlyInside, verifySyncConversationDir } from "./conversationFilesSafe";
import {
  type ConversationFilesState,
  manifestReadLimit,
  writeOwnerFileAtomic,
} from "./conversationFilesState";
import { canonicalFolderKey } from "./conversationFilesVerify";

const UNLINK_BATCH = 64;

const ignoreGone = (error: unknown) => {
  const code = errorCode(error);
  if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ENOTEMPTY" && code !== "EEXIST") {
    throw error;
  }
};

/**
 * Removes the copies a conversation's program may no longer read, and only those its record lists
 * as ours, then rewrites the index and the record: the kept copies are not looked at again, so
 * this stays quick for thousands of copies (#4392). Fields of the record this version does not
 * know are kept. Throws when the folder is not as recorded, so the caller clears it whole.
 */
export async function removeConversationCopies(params: {
  readonly key: string;
  readonly folder: string;
  readonly root: string | null;
  readonly libraryDir: string;
  readonly relPaths: readonly string[];
  readonly listings: readonly ConversationFolderListingItem[];
  readonly renderIndex: (sizes: ReadonlyMap<string, number>) => string;
  readonly usedAt: number | undefined;
  readonly state: ConversationFilesState;
  readonly aside?: AsideBin;
  /** True once a later write or a clear of this conversation was asked for. */
  readonly isStale?: () => boolean;
}): Promise<void> {
  const realFolder = await verifySyncConversationDir(params.folder, params.root);
  if (!realFolder) return;
  const recorded = await params.state.get(params.key);
  const manifestPath = join(params.folder, MANIFEST_FILE);
  const read = await readOwnerFileStatus(
    manifestPath,
    manifestReadLimit(recorded?.fileCount ?? params.relPaths.length),
  );
  const manifest = read.kind === "ok" ? parseManifest(read.text) : null;
  if (read.kind !== "ok" || !manifest || manifest.libraryDir !== params.libraryDir) {
    throw new Error("Mirrored Library record is not as laid out.");
  }
  const raw = JSON.parse(read.text) as Record<string, unknown> & {
    files: Record<string, unknown>;
  };
  const libraryPath = join(params.folder, params.libraryDir);
  const libraryInfo = await lstat(libraryPath);
  const realLibrary = await realpath(libraryPath);
  if (libraryInfo.isSymbolicLink() || !isStrictlyInside(realFolder, realLibrary)) {
    throw new Error("Mirrored Library folder is not ours.");
  }
  const dirs = new Set<string>();
  const insideLibrary = new Map<string, Promise<boolean>>();
  const isInside = (dir: string) => {
    let known = insideLibrary.get(dir);
    if (!known) {
      known = realpath(dir).then(
        (real) => real === realLibrary || isStrictlyInside(realLibrary, real),
        () => false,
      );
      insideLibrary.set(dir, known);
    }
    return known;
  };
  const ours = params.relPaths.filter((rel) => manifest.files[rel]);
  const going = new Set(ours);
  const movedAside = await moveFoldersAside({
    aside: params.aside,
    root: params.root,
    libraryPath,
    gone: ours,
    kept: [
      ...Object.keys(manifest.files).filter((rel) => !going.has(rel)),
      ...params.listings.map((listing) => listing.relPath),
    ],
    isInside,
  });
  const oneByOne = ours.filter((rel) => !movedAside.some((dir) => rel.startsWith(`${dir}/`)));
  let failed: unknown = null;
  for (let at = 0; at < oneByOne.length; at += UNLINK_BATCH) {
    // Every copy is tried before a failure is thrown, so the clear that follows never races one.
    const settled = await Promise.allSettled(
      oneByOne.slice(at, at + UNLINK_BATCH).map(async (rel) => {
        const full = join(libraryPath, ...toSafeSegments(rel));
        const parent = dirname(full);
        if (!(await isInside(parent))) return;
        await unlink(full).catch(async (error: unknown) => {
          const code = errorCode(error);
          // unlink never follows a link; a directory where a copy was recorded is left alone.
          if (code === "EPERM" || code === "EISDIR") {
            if ((await lstat(full).catch(() => null))?.isDirectory()) return;
            throw error;
          }
          ignoreGone(error);
        });
        for (let dir = parent; dir !== libraryPath && dir.startsWith(libraryPath); ) {
          dirs.add(dir);
          dir = dirname(dir);
        }
      }),
    );
    failed ??= settled.find((each) => each.status === "rejected")?.reason ?? null;
  }
  if (failed !== null) throw failed;
  for (const rel of ours) {
    delete raw.files[rel];
    delete manifest.files[rel];
  }
  const sizes = new Map<string, number>();
  for (const [rel, entry] of Object.entries(manifest.files)) sizes.set(rel, entry.size);
  for (const listing of params.listings) {
    const full = join(libraryPath, ...toSafeSegments(listing.relPath));
    if (!(await isInside(dirname(full)))) throw new Error("Mirrored Library folder is not ours.");
    const text = listing.render(sizes);
    const entry = await writeOwnerFile(full, text, sha256(text));
    raw.files[listing.relPath] = entry;
    manifest.files[listing.relPath] = entry;
  }
  // A Folder's name stays on disk only while a copy is filed under it.
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    await rmdir(dir).catch(ignoreGone);
  }
  let totalBytes = 0;
  for (const entry of Object.values(manifest.files)) totalBytes += entry.size;
  const indexText = params.renderIndex(sizes);
  raw.index = await writeOwnerFile(
    join(libraryPath, CONVERSATION_INDEX_FILE),
    indexText,
    sha256(indexText),
  );
  totalBytes += (raw.index as { size: number }).size;
  await writeOwnerFileAtomic(manifestPath, JSON.stringify(raw));
  // A clear marked while this ran must outlive it, or the next start lays the copies out again.
  await params.state.set(
    params.key,
    {
      folder: params.folder,
      libraryDir: params.libraryDir,
      fileCount: Object.keys(manifest.files).length,
      totalBytes,
      ...((params.usedAt ?? recorded?.lastUsedAt) !== undefined && {
        lastUsedAt: params.usedAt ?? recorded?.lastUsedAt,
      }),
      ...(recorded?.pendingClear === true && { pendingClear: true }),
    },
    { shouldSkip: () => params.isStale?.() === true },
  );
}

/**
 * Takes each folder of the library whose copies all go out of reach in one rename each, before
 * any copy is deleted one by one, so taking away a whole Folder or everything costs a step per
 * folder rather than per copy (#4392). Returns the folders moved; the rest are left in place.
 */
async function moveFoldersAside(params: {
  readonly aside: AsideBin | undefined;
  readonly root: string | null;
  readonly libraryPath: string;
  readonly gone: readonly string[];
  readonly kept: readonly string[];
  readonly isInside: (dir: string) => Promise<boolean>;
}): Promise<string[]> {
  const { aside, root } = params;
  if (!aside || !root) return [];
  const gone = new Set(params.gone);
  const moved = await Promise.all(
    foldersToMoveAside(params.gone, params.kept).map(async (dir) => {
      const full = join(params.libraryPath, ...toSafeSegments(dir));
      if (!(await params.isInside(dirname(full)))) return null;
      const info = await lstat(full).catch(() => null);
      if (!info?.isDirectory() || info.isSymbolicLink()) return null;
      if (!(await holdsOnly(full, dir, gone))) return null;
      return (await aside.moveAside(full, root)) ? dir : null;
    }),
  );
  return moved.filter((dir): dir is string => dir !== null);
}

type KeyedQueue = <T>(key: string, task: () => Promise<T>) => Promise<T>;

/** The store's `remove`, queued behind the conversation's and its folder's other writes (#4392). */
export function createCopiesRemover(deps: {
  readonly generations: ReadonlyMap<string, number>;
  readonly enqueue: KeyedQueue;
  readonly enqueueFolder: KeyedQueue;
  readonly resolveFolder: (key: string) => Promise<string | null>;
  readonly currentRoot: () => Promise<string | null>;
  readonly state: ConversationFilesState;
  readonly aside?: AsideBin;
}): NonNullable<ConversationFilesAdapter["remove"]> {
  return (key, relPaths, listings, renderIndex, libraryDir, usedAt) => {
    const genAtCall = deps.generations.get(key) ?? 0;
    const isStale = () => (deps.generations.get(key) ?? 0) !== genAtCall;
    return deps.enqueue(key, async () => {
      if (isStale()) return;
      const folder = await deps.resolveFolder(key);
      if (!folder || isStale()) return;
      await deps.enqueueFolder(await canonicalFolderKey(folder), async () => {
        if (isStale()) return;
        const root = await deps.currentRoot();
        await removeConversationCopies({
          key,
          folder,
          root,
          libraryDir,
          relPaths,
          listings,
          renderIndex,
          usedAt,
          state: deps.state,
          aside: deps.aside,
          isStale,
        });
      });
    });
  };
}

/** Every conversation the record lists, for the pass at the next start (#4392). */
export async function laidOutRecords(
  state: ConversationFilesState,
): Promise<LaidOutConversationRecord[]> {
  return (await state.all()).map(({ key, entry }) => ({
    key,
    ...(entry.lastUsedAt !== undefined && { lastUsedAt: entry.lastUsedAt }),
    pendingClear: entry.pendingClear === true,
  }));
}

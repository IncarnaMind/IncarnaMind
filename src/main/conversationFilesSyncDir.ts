import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/adapters";
import type { ConversationFilePathBinding } from "../core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_FILE } from "../core/agents/conversationFilesFormat";
import { resolveSerializedBindings } from "../core/agents/conversationFilesPaths";
import {
  canSafelyClearDir,
  claimNewLibraryDir,
  readManifestStatus,
  removeManifestFile,
  removeMirroredFolder,
  removeOwnedSubfolder,
  writeManifest,
} from "./conversationFilesDirs";
import {
  ensureOwnerDir,
  fileMatchesManifest,
  MANIFEST_FILE,
  type ManifestData,
  type ManifestEntry,
  writeOwnerFile,
} from "./conversationFilesIo";
import type { ConversationFilesState, RecordedConversationDir } from "./conversationFilesState";

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

/** Resolves or claims our owned subfolder for a sync, clearing stale records safely (#4392). */
export async function prepareSyncLibraryDir(params: {
  readonly conversationKey: string;
  readonly folder: string;
  readonly realFolder: string;
  readonly root: string | null;
  readonly requestedDir: string | undefined;
  readonly itemCount: number;
  readonly usedAt: number;
  readonly ensured: Set<string>;
  readonly state: ConversationFilesState;
  readonly isStale?: () => boolean;
  readonly loggedUnverifiedFolders?: Set<string>;
  readonly log?: Logger;
}): Promise<
  | { readonly kind: "aborted" }
  | { readonly kind: "mismatch"; readonly libraryDir: string }
  | {
      readonly kind: "ready";
      readonly libraryDir: string;
      readonly prevManifest: ManifestData | null;
      readonly readBudget: number;
    }
> {
  if (params.isStale?.()) return { kind: "aborted" };
  const recorded = await params.state.get(params.conversationKey);
  if (params.isStale?.()) return { kind: "aborted" };
  const recordedMatches = recorded !== null && recorded.folder === params.folder;
  const readBudget = Math.max(params.itemCount, recorded?.fileCount ?? 0);
  const read = await readManifestStatus(params.folder, {
    fileCount: readBudget,
    ...(recorded?.manifestBytes !== undefined && { manifestBytes: recorded.manifestBytes }),
  });
  if (params.isStale?.()) return { kind: "aborted" };
  if (!recordedMatches && read.kind === "error") throw read.error;
  const prevManifest = read.kind === "ok" ? read.manifest : null;
  let libraryDir: string;
  if (prevManifest) {
    libraryDir = prevManifest.libraryDir;
    if (params.requestedDir && libraryDir !== params.requestedDir) {
      return { kind: "mismatch", libraryDir };
    }
    await ensureOwnerDir(join(params.folder, libraryDir), params.ensured);
  } else if (recordedMatches) {
    await removeOwnedSubfolder(params.folder, recorded.libraryDir, params.realFolder);
    await removeManifestFile(params.folder);
    libraryDir = recorded.libraryDir;
    if (params.requestedDir && libraryDir !== params.requestedDir) {
      return { kind: "mismatch", libraryDir };
    }
    await ensureOwnerDir(join(params.folder, libraryDir), params.ensured);
    await writeManifest(params.folder, {
      version: 1,
      libraryDir,
      conversationKey: params.conversationKey,
      files: {},
    });
  } else {
    if (recorded) {
      await removeMirroredFolder(recorded.folder, recorded, {
        root: params.root,
        expectedFolder: params.folder,
        loggedUnverifiedFolders: params.loggedUnverifiedFolders,
        log: params.log,
      });
    }
    if (params.isStale?.()) return { kind: "aborted" };
    libraryDir = await claimNewLibraryDir(params.folder, params.requestedDir);
    params.ensured.add(join(params.folder, libraryDir));
    await params.state.set(
      params.conversationKey,
      {
        folder: params.folder,
        libraryDir,
        fileCount: readBudget,
        totalBytes: 0,
        lastUsedAt: params.usedAt,
      },
      { shouldSkip: params.isStale },
    );
    if (params.isStale?.()) {
      await removeOwnedSubfolder(params.folder, libraryDir, params.realFolder).catch(
        () => undefined,
      );
      return { kind: "aborted" };
    }
    await writeManifest(params.folder, {
      version: 1,
      libraryDir,
      conversationKey: params.conversationKey,
      files: {},
    });
    if (params.requestedDir && libraryDir !== params.requestedDir) {
      return { kind: "mismatch", libraryDir };
    }
  }
  if (!recordedMatches || recorded.fileCount < readBudget) {
    await params.state.set(
      params.conversationKey,
      {
        folder: params.folder,
        libraryDir,
        fileCount: readBudget,
        totalBytes: recorded?.totalBytes ?? 0,
        ...(recordedMatches &&
          recorded.manifestBytes !== undefined && { manifestBytes: recorded.manifestBytes }),
        lastUsedAt: params.usedAt,
      },
      { shouldSkip: params.isStale },
    );
  }
  if (params.isStale?.()) return { kind: "aborted" };
  return { kind: "ready", libraryDir, prevManifest, readBudget };
}

/** Writes `INDEX.txt` and the updated manifest (preserving unknown fields from `prevManifest`). */
export async function finalizeSyncManifest(params: {
  readonly folder: string;
  readonly libraryPath: string;
  readonly libraryDir: string;
  readonly conversationKey: string;
  readonly nextFiles: Record<string, ManifestEntry>;
  readonly prevManifest: ManifestData | null;
  readonly renderIndex: string | ((sizes: ReadonlyMap<string, number>) => string);
  readonly dirty: boolean;
  readonly bindings?: Readonly<Record<string, ConversationFilePathBinding>>;
  readonly abortIfStale: () => Promise<boolean>;
  readonly maybeYield: () => Promise<void>;
}): Promise<
  | { readonly kind: "aborted" }
  | {
      readonly kind: "ok";
      /** What the record keeps of the sizes just written. */
      readonly sizes: Pick<RecordedConversationDir, "fileCount" | "totalBytes" | "manifestBytes">;
    }
> {
  const sizes = new Map<string, number>();
  let totalBytes = 0;
  for (const [rel, entry] of Object.entries(params.nextFiles)) {
    sizes.set(rel, entry.size);
    totalBytes += entry.size;
  }
  const indexText =
    typeof params.renderIndex === "function" ? params.renderIndex(sizes) : params.renderIndex;
  const indexKey = sha256(indexText);
  const indexPath = join(params.libraryPath, CONVERSATION_INDEX_FILE);
  let dirty = params.dirty;
  let nextIndex = params.prevManifest?.index;
  if (!(await fileMatchesManifest(indexPath, indexKey, nextIndex))) {
    dirty = true;
    nextIndex = await writeOwnerFile(indexPath, indexText, indexKey);
  }
  if (nextIndex) totalBytes += nextIndex.size;

  if (await params.abortIfStale()) return { kind: "aborted" };
  await params.maybeYield();

  const prevSerialized = resolveSerializedBindings(params.prevManifest, undefined);
  const nextSerialized = resolveSerializedBindings(params.prevManifest, params.bindings);
  if (JSON.stringify(nextSerialized ?? null) !== JSON.stringify(prevSerialized ?? null)) {
    dirty = true;
  }

  const manifestBytes = dirty
    ? await writeManifest(
        params.folder,
        {
          version: 1,
          libraryDir: params.libraryDir,
          conversationKey: params.conversationKey,
          ...(nextIndex && { index: nextIndex }),
          files: params.nextFiles,
          ...(params.bindings !== undefined && { bindings: { ...params.bindings } }),
        },
        params.prevManifest,
      )
    : await stat(join(params.folder, MANIFEST_FILE)).then(
        (info) => info.size,
        () => undefined,
      );
  const fileCount = Math.max(
    Object.keys(params.nextFiles).length,
    params.bindings ? Object.keys(params.bindings).length : 0,
  );
  return {
    kind: "ok",
    sizes: { fileCount, totalBytes, ...(manifestBytes !== undefined && { manifestBytes }) },
  };
}

/**
 * Lists what a write a removal stopped has on disk, so the next layout keeps it instead of writing
 * it again; the index and the bindings stay those last published (#4392).
 */
export async function keepStoppedWrite(
  params: Pick<StaleWrite, "folder" | "libraryDir" | "conversationKey" | "state" | "isStale"> & {
    readonly prevManifest: ManifestData | null;
    readonly nextFiles: Record<string, ManifestEntry>;
    readonly wantedFiles: ReadonlySet<string>;
  },
): Promise<void> {
  const files: Record<string, ManifestEntry> = {};
  for (const [rel, entry] of Object.entries(params.prevManifest?.files ?? {})) {
    if (params.wantedFiles.has(rel)) files[rel] = entry;
  }
  Object.assign(files, params.nextFiles);
  if (params.isStale()) return;
  const manifestBytes = await writeManifest(
    params.folder,
    {
      version: 1,
      libraryDir: params.libraryDir,
      conversationKey: params.conversationKey,
      ...(params.prevManifest?.index && { index: params.prevManifest.index }),
      files,
    },
    params.prevManifest,
  );
  const recorded = await params.state.get(params.conversationKey);
  if (!recorded || params.isStale()) return;
  await params.state.set(
    params.conversationKey,
    {
      ...recorded,
      fileCount: Math.max(recorded.fileCount, Object.keys(files).length),
      manifestBytes,
    },
    { shouldSkip: params.isStale },
  );
}

/** A write under way in a conversation's folder, and what removing it once it is stale needs. */
export interface StaleWrite {
  readonly folder: string;
  readonly root: string | null;
  readonly libraryDir: string;
  readonly readBudget: number;
  readonly conversationKey: string;
  readonly state: ConversationFilesState;
  readonly isStale: () => boolean;
  readonly closed: () => boolean;
  readonly loggedUnverifiedFolders: Set<string>;
  readonly logAmbiguousOrphans?: boolean;
  readonly log?: Logger;
}

/** Removes what a write a clear overtook put down, keeping the record a pending clear needs. */
export async function removeStaleWrite(write: StaleWrite): Promise<boolean> {
  const { folder, root, conversationKey, state } = write;
  if (!write.isStale()) return false;
  // Closing: what it has written stays, and the conversation's next layout finishes it (#1741).
  if (write.closed()) return true;
  const existing = await state.get(conversationKey).catch(() => null);
  if (!(await canSafelyClearDir(folder, root, folder))) return true;
  if (!existing?.pendingClear) await state.delete(conversationKey);
  const outcome = await removeMirroredFolder(
    folder,
    { folder, libraryDir: write.libraryDir, fileCount: write.readBudget },
    {
      root,
      expectedFolder: folder,
      loggedUnverifiedFolders: write.loggedUnverifiedFolders,
      logAmbiguousOrphans: write.logAmbiguousOrphans,
      log: write.log,
    },
  );
  if (existing?.pendingClear && outcome !== "skipped") {
    await state.delete(conversationKey);
  } else if (!existing?.pendingClear && outcome === "skipped" && existing) {
    await state.set(conversationKey, existing);
  }
  return true;
}

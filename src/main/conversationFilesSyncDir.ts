import { join } from "node:path";
import type { Logger } from "../core/adapters";
import {
  claimNewLibraryDir,
  readManifestStatus,
  removeManifestFile,
  removeMirroredFolder,
  removeOwnedSubfolder,
  writeManifest,
} from "./conversationFilesDirs";
import { ensureOwnerDir, type ManifestData } from "./conversationFilesIo";
import type { ConversationFilesState } from "./conversationFilesState";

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
  const read = await readManifestStatus(params.folder, readBudget);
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
        lastUsedAt: params.usedAt,
      },
      { shouldSkip: params.isStale },
    );
  }
  if (params.isStale?.()) return { kind: "aborted" };
  return { kind: "ready", libraryDir, prevManifest, readBudget };
}

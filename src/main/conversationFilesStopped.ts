import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { writeManifest } from "./conversationFilesDirs";
import {
  errorCode,
  type ManifestData,
  type ManifestEntry,
  toSafeSegments,
} from "./conversationFilesIo";
import type { StaleWrite } from "./conversationFilesSyncDir";

/**
 * Lists what a write a removal stopped has on disk, so the next layout keeps it instead of writing
 * it again; the index and the bindings stay those last published (#4392). A file the program may
 * no longer read is deleted now and left out: the removal works from the copies last published,
 * and the next layout may be slow to come.
 */
export async function keepStoppedWrite(
  params: Pick<
    StaleWrite,
    "folder" | "libraryDir" | "conversationKey" | "state" | "isStale" | "log"
  > & {
    readonly prevManifest: ManifestData | null;
    readonly nextFiles: Record<string, ManifestEntry>;
    readonly wantedFiles: ReadonlySet<string>;
    readonly readable?: () => (relPath: string) => boolean;
  },
): Promise<void> {
  const files: Record<string, ManifestEntry> = {};
  for (const [rel, entry] of Object.entries(params.prevManifest?.files ?? {})) {
    if (params.wantedFiles.has(rel)) files[rel] = entry;
  }
  Object.assign(files, params.nextFiles);
  await deleteUnreadable(params, files);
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

/** A file that could not be deleted stays listed, so the removal or the next layout takes it. */
async function deleteUnreadable(
  params: Pick<StaleWrite, "folder" | "libraryDir" | "log"> & {
    readonly readable?: () => (relPath: string) => boolean;
  },
  files: Record<string, ManifestEntry>,
): Promise<void> {
  const mayRead = params.readable?.();
  if (!mayRead) return;
  const libraryPath = join(params.folder, params.libraryDir);
  await Promise.all(
    Object.keys(files)
      .filter((rel) => !mayRead(rel))
      .map(async (rel) => {
        try {
          await unlink(join(libraryPath, ...toSafeSegments(rel)));
        } catch (error) {
          if (errorCode(error) !== "ENOENT") {
            params.log?.warn("conversationFiles.stoppedWriteRemoveFailed", {
              code: errorCode(error),
            });
            return;
          }
        }
        delete files[rel];
      }),
  );
}

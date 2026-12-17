import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { UnverifiedConversationFolderError } from "../core/agents/conversationFilesAdapter";
import type { MirrorRemovalResult } from "./conversationFilesDirs";
import { hasOurIndexHeader, noticeFolderPath } from "./conversationFilesVerify";

async function holdsAnyFile(dir: string): Promise<boolean> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || (await holdsAnyFile(join(dir, entry.name)))) return true;
  }
  return false;
}

/**
 * Whether a library folder still holds anything, its index alone included, once its manifest or
 * its index's header shows it is ours: a clear the User asked for then names its folder (#4392).
 */
export async function holdsOurFiles(
  library: string,
  byManifest: boolean,
  realFolder: string,
): Promise<boolean> {
  if (!byManifest && !(await hasOurIndexHeader(library, realFolder))) return false;
  return holdsAnyFile(library);
}

/** Throws for a clear that left its folder untouched: the folder it names, else a plain error. */
export function throwIfSkipped(
  outcome: MirrorRemovalResult,
  skippedFolder: string | undefined,
): void {
  if (outcome !== "skipped") return;
  throw skippedFolder
    ? new UnverifiedConversationFolderError(skippedFolder)
    : new Error("Mirrored Library folder could not be verified or cleared.");
}

/**
 * Ends a clear the User asked for: throws its errors together with each folder it left holding
 * files of ours, so no press says all is gone while one still holds them (#4392).
 */
export async function throwWithLeftBehind(
  errors: readonly unknown[],
  left: ReadonlySet<string>,
): Promise<void> {
  const told = await Promise.all(
    [...left].map(
      async (folder) => new UnverifiedConversationFolderError(await noticeFolderPath(folder)),
    ),
  );
  const all = [...errors, ...told];
  if (all.length === 1) throw all[0];
  if (all.length > 1) {
    throw new AggregateError(all, "Failed to clear one or more mirrored Library folders.");
  }
}

import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type { ConversationFileSyncItem } from "../core/agents/conversationFilesAdapter";
import {
  ensureOwnerDir,
  fileMatchesManifest,
  type ManifestEntry,
  writeOwnerFile,
} from "./conversationFilesIo";

export const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

interface PreparedItem {
  readonly item: ConversationFileSyncItem;
  readonly normRel: string;
  readonly absPath: string;
}

/**
 * Writes each Folder's own INDEX.txt once the other files are laid out, from their sizes in
 * `nextFiles`, and records it there like any other file so clean-up proves the folder ours
 * (#4392). Returns whether any was written.
 */
export async function syncListings(params: {
  readonly listings: readonly PreparedItem[];
  readonly prevFiles: Readonly<Record<string, ManifestEntry>> | undefined;
  readonly nextFiles: Record<string, ManifestEntry>;
  readonly ensured: Set<string>;
  readonly isStale: () => boolean;
}): Promise<boolean> {
  const sizes = new Map<string, number>();
  for (const [rel, entry] of Object.entries(params.nextFiles)) sizes.set(rel, entry.size);
  let dirty = false;
  for (const { item, normRel, absPath } of params.listings) {
    if (params.isStale()) return dirty;
    const text = item.listing ? item.listing(sizes) : item.readContent();
    const key = sha256(text);
    const prev = params.prevFiles?.[normRel];
    if (await fileMatchesManifest(absPath, key, prev)) {
      if (prev) params.nextFiles[normRel] = prev;
      continue;
    }
    await ensureOwnerDir(dirname(absPath), params.ensured);
    params.nextFiles[normRel] = await writeOwnerFile(absPath, text, key);
    dirty = true;
  }
  return dirty;
}

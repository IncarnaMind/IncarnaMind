import { rm } from "node:fs/promises";
import type { ConversationFileSyncItem } from "../core/agents/conversationFilesAdapter";

/**
 * The text a file is to be written with, a Document's copy larger than one part read a part at a
 * time (#4392); null when none is to be written. A copy whose Document went while it was read, or left the program's
 * reach, is removed, so no copy of it from before stays; one whose reading was stopped is left as
 * it was, for the removal that stopped it.
 */
export async function textToWrite(
  entry: { readonly item: ConversationFileSyncItem; readonly absPath: string },
  write: {
    readonly maybeYield: () => Promise<void>;
    readonly isStale: () => boolean;
    readonly readable?: () => (relPath: string) => boolean;
  },
): Promise<string | null> {
  if (!entry.item.readContentInPages) return entry.item.readContent();
  let yielded = false;
  const text = await entry.item.readContentInPages({
    yieldNow: () => {
      yielded = true;
      return write.maybeYield();
    },
    stopped: write.isStale,
  });
  if (write.isStale()) return null;
  if (text === undefined) return entry.item.readContent();
  // Read over several turns, it may have left reach meanwhile, before the removal stops this write.
  // Asked only then: the reach is one query, too much for each of 2,000 small Documents.
  const gone = text === null || (yielded && write.readable?.()(entry.item.relPath) === false);
  if (!gone) return text;
  await rm(entry.absPath, { force: true });
  return null;
}

import { rm } from "node:fs/promises";
import type { ConversationFileSyncItem } from "../core/agents/conversationFilesAdapter";
import type { UnitsReadPace } from "../core/documents/unitsInPages";

/**
 * The text a file is to be written with, a Document's copy read a part at a time (#4392); null
 * when none is to be written. A copy whose Document went while it was read is removed, so no
 * copy of it from before stays; one whose reading was stopped is left as it was.
 */
export async function textToWrite(
  entry: { readonly item: ConversationFileSyncItem; readonly absPath: string },
  pace: UnitsReadPace,
): Promise<string | null> {
  if (!entry.item.readContentInPages) return entry.item.readContent();
  const text = await entry.item.readContentInPages(pace);
  if (text === null && !pace.stopped?.()) await rm(entry.absPath, { force: true });
  return text;
}

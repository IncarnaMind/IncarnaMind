import type { UnitText } from "../../shared/units";
import { NotFoundError } from "../errors";
import type { ConversationReachSnapshot } from "./conversationFilesGather";
import type { ConversationFileEntry } from "./conversationFilesPlan";

/** Whether a planned copy's Document or Note left the program's reach since the plan (#4392). */
export function leftReach(
  entries: readonly ConversationFileEntry[],
  planned: ConversationReachSnapshot,
  now: ConversationReachSnapshot,
): boolean {
  return entries.some((entry) => entryLeft(entry, planned, now));
}

export function entryLeft(
  entry: ConversationFileEntry,
  planned: ConversationReachSnapshot,
  now: ConversationReachSnapshot,
): boolean {
  return entry.kind === "document"
    ? planned.documentIds.has(entry.documentId) && !now.documentIds.has(entry.documentId)
    : planned.mindIds.has(entry.mindId) && !now.mindIds.has(entry.mindId);
}

/** A Document's units for its copy; none once it is deleted, as its copy is then taken away. */
export function unitsUnlessDeleted(read: () => readonly UnitText[]): readonly UnitText[] {
  try {
    return read();
  } catch (error) {
    // Deleted while its copy was being written: the reach watcher takes the copy away (#4392).
    if (error instanceof NotFoundError) return [];
    throw error;
  }
}

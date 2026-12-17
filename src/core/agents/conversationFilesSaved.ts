import type { SavedConversationPlan } from "./conversationFilesGather";

/** The laid-out file of a Document's current version, as its path in the conversation's folder. */
export function savedFileOf(
  saved: Pick<SavedConversationPlan, "plan"> | undefined,
  documentId: string,
): string | null {
  for (const entry of saved?.plan.byPath.values() ?? []) {
    if (entry.kind === "document" && entry.documentId === documentId) return entry.fullRelPath;
  }
  return null;
}

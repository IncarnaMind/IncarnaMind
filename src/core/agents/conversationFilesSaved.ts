import type { HeldLayout as SavedConversationPlan } from "./conversationFilesPublish";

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

/** Every Document the conversation has had laid out, as it was named then. */
export function savedDocuments(
  saved: Pick<SavedConversationPlan, "bindings"> | undefined,
): { documentId: string; name: string }[] {
  const byId = new Map<string, string>();
  for (const { binding } of saved?.bindings.values() ?? [])
    byId.set(binding.documentId, binding.name);
  return [...byId].map(([documentId, name]) => ({ documentId, name }));
}

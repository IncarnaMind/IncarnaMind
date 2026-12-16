import type { Logger } from "../adapters";
import type { Database } from "../storage";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";

/**
 * After a restart, removes the files of conversations that were only typed into (#4392): they have
 * no row, and the reservation a Send would have taken them over with ended with the last launch,
 * so nothing can use them and no clear by Note or program would find them.
 */
export async function removeTypedOnlyAtStart(deps: {
  readonly store: ConversationFilesAdapter;
  readonly db: Database;
  clearMany(conversationIds: readonly string[]): Promise<void>;
  readonly log?: Logger;
}): Promise<void> {
  try {
    const recorded = (await deps.store.recorded?.()) ?? [];
    if (recorded.length === 0) return;
    const rows = new Set(
      deps.db.all<{ id: string }>("SELECT id FROM own_ai_conversations").map((row) => row.id),
    );
    const typedOnly = recorded.filter((id) => !rows.has(id));
    if (typedOnly.length > 0) await deps.clearMany(typedOnly);
  } catch (error) {
    deps.log?.warn("agents.conversationFiles.clearTypedOnlyAtStartFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
}

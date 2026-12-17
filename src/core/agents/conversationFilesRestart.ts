import type { Logger } from "../adapters";
import type { Database } from "../storage";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";

/**
 * After a restart, removes the files of conversations that were only typed into (#4392): they have
 * no row, and the reservation a Send would have taken them over with ended with the last launch,
 * so nothing can use them and no clear by Note or program would find them. Each is decided in its
 * own lane when its turn comes, so one typed into or sent since start keeps its files.
 */
export async function removeTypedOnlyAtStart(
  store: ConversationFilesAdapter,
  db: Database,
  sync: { clearUnclaimed(ids: readonly string[], hasRow: (id: string) => boolean): Promise<void> },
  log: Logger | undefined,
): Promise<void> {
  const deps = { store, db, clearUnclaimed: sync.clearUnclaimed, log };
  try {
    const recorded = (await deps.store.recorded?.()) ?? [];
    if (recorded.length === 0) return;
    const hasRow = (id: string) =>
      deps.db.get<{ id: string }>("SELECT id FROM own_ai_conversations WHERE id = ?", [id]) !==
      undefined;
    await deps.clearUnclaimed(recorded, hasRow);
  } catch (error) {
    deps.log?.warn("agents.conversationFiles.clearTypedOnlyAtStartFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
}

import type { Database } from "../storage";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";

/** A conversation laid out in an earlier run, as the next start finds it (#4392). */
export interface LaidOutConversation {
  readonly conversationId: string;
  /** The Note and program it belongs to; null once the conversation is gone. */
  readonly owner: { readonly pairingId: string; readonly mindId: string } | null;
  readonly lastUsedAt: number | undefined;
}

export async function laidOutConversations(
  db: Database,
  store: ConversationFilesAdapter | undefined,
  lifetime?: AbortSignal,
): Promise<LaidOutConversation[]> {
  const records = (await store?.laidOut?.()) ?? [];
  // The database may have closed while the records were read (#1741).
  if (lifetime?.aborted) return [];
  return records.map((record) => {
    // Its Note, and every other Note it was asked from, must still be there: a deletion whose
    // clear was cut short leaves the conversation's row live (#4392).
    const row = record.pendingClear
      ? undefined
      : db.get<{ pairing_id: string; mind_id: string }>(
          `SELECT c.pairing_id, c.mind_id FROM own_ai_conversations c
           JOIN minds m ON m.id = c.mind_id AND m.deleted_at IS NULL
           WHERE c.id = ? AND c.deleted_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM own_ai_conversation_notes n
               LEFT JOIN minds o ON o.id = n.mind_id
               WHERE n.conversation_id = c.id AND n.deleted_at IS NULL
                 AND (o.id IS NULL OR o.deleted_at IS NOT NULL)
             )`,
          [record.key],
        );
    return {
      conversationId: record.key,
      owner: row ? { pairingId: row.pairing_id, mindId: row.mind_id } : null,
      lastUsedAt: record.lastUsedAt,
    };
  });
}

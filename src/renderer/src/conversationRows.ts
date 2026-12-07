import type { Mind, NoteConversationSummary } from "../../core/api";
import { mindName } from "../../shared/naming";

export interface ConversationRow {
  conversation: NoteConversationSummary;
  /** The Note it belongs to: the one it touched last that is still there. */
  mindId: string;
  name: string;
}

/**
 * The sidebar's Conversations (#4169): each conversation whose Note is still there, newest first
 * by its last request, named by the name the User gave it, else its Note's title, else its first
 * request while the Note has none.
 */
export function conversationRows(
  list: readonly NoteConversationSummary[],
  minds: readonly Pick<Mind, "id" | "title" | "autoTitle">[],
  fallback: string,
): ConversationRow[] {
  const byId = new Map(minds.map((mind) => [mind.id, mind]));
  return list
    .flatMap((conversation) => {
      const note = conversation.notes.find((each) => !each.deleted);
      if (!note) return [];
      const mind = byId.get(note.mindId);
      const name =
        conversation.title?.trim() ||
        (mind ? mindName(mind).trim() : "") ||
        conversation.firstRequest.trim() ||
        fallback;
      return [{ conversation, mindId: note.mindId, name }];
    })
    .sort((a, b) => b.conversation.updatedAt.localeCompare(a.conversation.updatedAt));
}

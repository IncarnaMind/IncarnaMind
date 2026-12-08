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

/** Minimal scrollTop that keeps `index` fully inside a viewport of height `clientHeight`. */
export function scrollTopForRow(
  index: number,
  rowHeight: number,
  scrollTop: number,
  clientHeight: number,
): number {
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  if (top < scrollTop) return top;
  if (clientHeight > 0 && bottom > scrollTop + clientHeight) {
    return Math.max(0, bottom - clientHeight);
  }
  return scrollTop;
}

/** Windowed indices `[from, to)` plus `pinned` if it sits outside the current window. */
export function drawnConversationIndices(
  from: number,
  to: number,
  count: number,
  pinned: number | null,
): number[] {
  const indices: number[] = [];
  for (let i = from; i < to; i++) indices.push(i);
  if (pinned !== null && pinned >= 0 && pinned < count && (pinned < from || pinned >= to)) {
    indices.push(pinned);
  }
  return indices;
}

import type { LayoutTab, Mind, NoteConversationSummary } from "../../core/api";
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

/** Sorted, unique windowed indices `[from, to)` plus any pinned indices inside `[0, count)`. */
export function drawnConversationIndices(
  from: number,
  to: number,
  count: number,
  pinned: number | null | readonly (number | null)[],
): number[] {
  const set = new Set<number>();
  for (let i = from; i < to; i++) set.add(i);
  const extras = Array.isArray(pinned) ? pinned : [pinned];
  for (const index of extras) {
    if (index !== null && index >= 0 && index < count) set.add(index);
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * The quiet sign on a conversation whose request ended while its Note wasn't in front (#4603), as
 * the core keeps it until the Note it was asked in is opened; none while that Note, or the row's
 * own, is in front here.
 */
export function endedSignOf(
  conversation: Pick<NoteConversationSummary, "ended" | "endedIn">,
  mindId: string,
  layout: {
    groups: readonly {
      activeTabId: string | null;
      tabs: readonly Pick<LayoutTab, "id" | "item">[];
    }[];
  } | null,
): "landed" | "failed" | null {
  if (!conversation.ended) return null;
  const inFront = layout?.groups.some((group) => {
    const active = group.tabs.find((tab) => tab.id === group.activeTabId);
    return (
      active?.item.kind === "mind" &&
      (active.item.mindId === mindId || active.item.mindId === conversation.endedIn)
    );
  });
  return inFront ? null : conversation.ended;
}

import { realpath } from "node:fs/promises";
import { isStrictlyInside } from "./conversationFilesIo";
import type { ConversationFilesState } from "./conversationFilesState";

/**
 * Counts a conversation's idle time from its latest Send, when that Send laid nothing out (#4392);
 * false when nothing usable is recorded for it any more.
 */
export async function touchRecorded(
  state: ConversationFilesState,
  conversationKey: string,
  nowMs: number,
): Promise<boolean> {
  const entry = await state.get(conversationKey);
  if (!entry || entry.pendingClear) return false;
  if ((entry.lastUsedAt ?? 0) < nowMs)
    await state.set(conversationKey, { ...entry, lastUsedAt: nowMs });
  return true;
}

/** The conversations recorded in a folder inside the conversations folder; no other is ours to remove. */
export async function recordedInside(
  state: ConversationFilesState,
  root: string | null,
): Promise<string[]> {
  if (!root) return [];
  const roots = [root, await realpath(root).catch(() => root)];
  return (await state.all())
    .filter(({ entry }) => roots.some((each) => isStrictlyInside(each, entry.folder)))
    .map(({ key }) => key);
}

/** The store's `touch` and `recorded`; a touch waits its turn in the conversation's queue. */
export function recordedMethods(
  state: ConversationFilesState,
  enqueue: <T>(key: string, run: () => Promise<T>) => Promise<T>,
  currentRoot: () => Promise<string | null>,
) {
  return {
    touch: (conversationKey: string, nowMs: number) =>
      enqueue(conversationKey, () => touchRecorded(state, conversationKey, nowMs)),
    recorded: async () => recordedInside(state, await currentRoot()),
  };
}

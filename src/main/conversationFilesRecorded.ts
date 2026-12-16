import { realpath } from "node:fs/promises";
import { isStrictlyInside } from "./conversationFilesIo";
import type { ConversationFilesState } from "./conversationFilesState";

/** Counts a conversation's idle time from its latest Send, when that Send laid nothing out (#4392). */
export async function touchRecorded(
  state: ConversationFilesState,
  conversationKey: string,
  nowMs: number,
): Promise<void> {
  const entry = await state.get(conversationKey);
  if (!entry || entry.pendingClear || (entry.lastUsedAt ?? 0) >= nowMs) return;
  await state.set(conversationKey, { ...entry, lastUsedAt: nowMs });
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

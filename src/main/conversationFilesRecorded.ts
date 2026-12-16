import { readdir, realpath } from "node:fs/promises";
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

/** Every conversation recorded anywhere, and every folder in the conversations folder, by name. */
export async function onDiskKeys(
  state: ConversationFilesState,
  root: string | null,
): Promise<string[]> {
  const keys = new Set((await state.all()).map(({ key }) => key));
  const entries = root ? await readdir(root, { withFileTypes: true }).catch(() => []) : [];
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) keys.add(entry.name);
  }
  return [...keys];
}

/** The store's `touch`, `recorded` and `onDisk`; a touch waits its turn in the conversation's queue. */
export function recordedMethods(
  state: ConversationFilesState,
  enqueue: <T>(key: string, run: () => Promise<T>) => Promise<T>,
  currentRoot: () => Promise<string | null>,
) {
  return {
    touch: (conversationKey: string, nowMs: number) =>
      enqueue(conversationKey, () => touchRecorded(state, conversationKey, nowMs)),
    recorded: async () => recordedInside(state, await currentRoot()),
    onDisk: async () => onDiskKeys(state, await currentRoot()),
  };
}

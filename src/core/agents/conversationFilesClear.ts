/**
 * Bounded-concurrency folder clearing and cleaner wiring shared by `conversationFilesHooks` and
 * `conversationFilesSync` (#4392).
 */

import type { ConversationFilesAdapter } from "./conversationFilesAdapter";
import type {
  ConversationFilesCleaner,
  ConversationFilesTurnHooks,
} from "./conversationFilesReply";

export const CLEAR_CONCURRENCY = 8;

/** Runs `clearOne` with bounded concurrency, never stopping on failure and reporting every failed id. */
export async function clearManyCollectingFailures(
  conversationIds: readonly string[],
  clearOne: (id: string) => Promise<void>,
  concurrency = CLEAR_CONCURRENCY,
): Promise<{ readonly failedIds: string[]; readonly errors: unknown[] }> {
  const failedIds: string[] = [];
  const errors: unknown[] = [];
  if (conversationIds.length === 0) return { failedIds, errors };
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), conversationIds.length);
  const runWorker = async () => {
    while (cursor < conversationIds.length) {
      const id = conversationIds[cursor];
      cursor += 1;
      if (id === undefined) continue;
      try {
        await clearOne(id);
      } catch (error) {
        failedIds.push(id);
        errors.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return { failedIds, errors };
}

export async function clearManySettled(
  conversationIds: readonly string[],
  clearOne: (id: string) => Promise<void>,
  concurrency = CLEAR_CONCURRENCY,
): Promise<void> {
  const { errors } = await clearManyCollectingFailures(conversationIds, clearOne, concurrency);
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to clear one or more mirrored Library folders.");
  }
}

/** Builds a cleaner wired even when the switch is off so earlier mirrored files are still removed (#4392). */
export function createConversationFilesCleaner(
  store: ConversationFilesAdapter | undefined,
  active: ConversationFilesTurnHooks | undefined,
  onClearFailed?: (pairingId: string, folderPaths?: readonly string[]) => void,
  onClearLeftBehind?: (folderPaths: readonly string[]) => void,
): ConversationFilesCleaner | undefined {
  if (active) {
    return onClearFailed || onClearLeftBehind
      ? {
          ...active,
          ...(onClearFailed && { onClearFailed }),
          ...(onClearLeftBehind && { onClearLeftBehind }),
        }
      : active;
  }
  if (!store) return undefined;
  return {
    clear: (id) => store.clear(id),
    clearMany: (ids) => clearManySettled(ids, (id) => store.clear(id)),
    clearAll: () => store.clearAll(),
    ...(store.markPendingClear && {
      markPendingClear: (id: string) => store.markPendingClear?.(id) ?? Promise.resolve(),
    }),
    ...(onClearFailed && { onClearFailed }),
    ...(onClearLeftBehind && { onClearLeftBehind }),
  };
}

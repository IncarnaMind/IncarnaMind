import type { ConversationFilesAdapter } from "./conversationFilesAdapter";
import {
  CLEAR_CONCURRENCY,
  clearManyCollectingFailures,
  clearManySettled,
} from "./conversationFilesClearMany";
import type {
  ConversationFilesCleaner,
  ConversationFilesTurnHooks,
} from "./conversationFilesReply";

export { CLEAR_CONCURRENCY, clearManyCollectingFailures, clearManySettled };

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

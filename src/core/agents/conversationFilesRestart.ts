import type { Logger } from "../adapters";
import type { SearchScope } from "../api";
import type { Database } from "../storage";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";

const canonicalScopeKey = (scope: SearchScope): string =>
  `${[...scope.folderIds].sort().join(",")}|${[...scope.documentIds].sort().join(",")}|${[...scope.tagIds].sort().join(",")}`;

const hasScope = (s: SearchScope) =>
  s.folderIds.length > 0 || s.documentIds.length > 0 || s.tagIds.length > 0;

/** Key for caching a conversation's effective mirrored-file scope (#4392). */
export function conversationScopeKey(
  deps: {
    mindScope(mindId: string): SearchScope | null;
    askScope(pairingId: string, mindId: string): { documentIds: readonly string[] } | null;
    mindFolderId(mindId: string): string;
  },
  pairingId: string,
  mindId: string,
  explicitScope?: SearchScope,
  allDocuments?: boolean,
): string {
  if (allDocuments === true) return "widened:all";
  if (explicitScope && hasScope(explicitScope))
    return `explicit:${canonicalScopeKey(explicitScope)}`;
  const chosen = deps.mindScope(mindId);
  if (chosen !== null) return `saved:${canonicalScopeKey(chosen)}`;
  if (!deps.askScope(pairingId, mindId)) return "default:all";
  return `default:scoped:${deps.mindFolderId(mindId)}`;
}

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
  closing?: AbortSignal,
): Promise<void> {
  const deps = { store, db, clearUnclaimed: sync.clearUnclaimed, log };
  try {
    if (closing?.aborted) return;
    const recorded = (await deps.store.recorded?.()) ?? [];
    if (closing?.aborted || recorded.length === 0) return;
    const hasRow = (id: string) =>
      !closing?.aborted &&
      deps.db.get<{ id: string }>("SELECT id FROM own_ai_conversations WHERE id = ?", [id]) !==
        undefined;
    await deps.clearUnclaimed(recorded, hasRow);
  } catch (error) {
    if (closing?.aborted) return;
    deps.log?.warn("agents.conversationFiles.clearTypedOnlyAtStartFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
}

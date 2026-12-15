import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { Document, Mind, SearchScope } from "../api";
import type { Footnote } from "../mindText";
import type { Database } from "../storage";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";
import type { ConversationFileFolderMeta } from "./conversationFilesPlan";
import type {
  ConversationFilesCleaner,
  ConversationFilesTurnHooks,
} from "./conversationFilesReply";
import {
  type ConversationReachSnapshot,
  createConversationFilesSync,
} from "./conversationFilesSync";

export async function clearManySettled(
  conversationIds: readonly string[],
  clearOne: (id: string) => Promise<void>,
): Promise<void> {
  const settled = await Promise.allSettled(conversationIds.map(clearOne));
  const errors = settled
    .filter((each): each is PromiseRejectedResult => each.status === "rejected")
    .map((each) => each.reason);
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to clear one or more mirrored Library folders.");
  }
}

const canonicalScopeKey = (scope: SearchScope): string =>
  `${[...scope.folderIds].sort().join(",")}|${[...scope.documentIds].sort().join(",")}|${[...scope.tagIds].sort().join(",")}`;

/** Builds a cleaner wired even when the switch is off so earlier mirrored files are still removed (#4392). */
export function createConversationFilesCleaner(
  store: ConversationFilesAdapter | undefined,
  active: ConversationFilesTurnHooks | undefined,
  onClearFailed?: (pairingId: string) => void,
): ConversationFilesCleaner | undefined {
  if (active) return onClearFailed ? { ...active, onClearFailed } : active;
  if (!store) return undefined;
  return {
    clear: (id) => store.clear(id),
    clearMany: (ids) => clearManySettled(ids, (id) => store.clear(id)),
    clearAll: () => store.clearAll(),
    ...(onClearFailed && { onClearFailed }),
  };
}

/** Builds the `ConversationFilesTurnHooks` wired from `core.ts` into `createOwnAiConversations` (#4392). */
export function createCoreConversationFilesHooks(deps: {
  adapters: {
    conversationFiles?: boolean;
    conversationFilesStore?: ConversationFilesAdapter;
    log?: Logger;
  };
  db: Database;
  agents: {
    conversationReach(
      pairingId: string,
      mindId: string,
      chosenScope?: SearchScope | null,
      explicitScopeDocs?: readonly string[] | null,
    ): ConversationReachSnapshot;
    recordFileRead(pairingId: string, documentId: string, name: string): void;
  };
  mindScope(mindId: string): SearchScope | null;
  askScope(
    pairingId: string,
    mindId: string,
    explicitScope?: SearchScope,
  ): { documentIds: readonly string[]; explicit: boolean } | null;
  library: { folders(): readonly ConversationFileFolderMeta[] };
  documents: {
    list(): readonly Document[];
    readUnits(documentId: string): { units: readonly UnitText[] };
    passagesCovering(
      documentId: string,
      from: number | null,
      to: number | null,
    ): readonly { page?: number | null; text: string }[];
  };
  minds: { list(): readonly Mind[] };
  mindMarkdown(mindId: string, footnote: (attributes: Record<string, unknown>) => Footnote): string;
}): ConversationFilesTurnHooks | undefined {
  if (deps.adapters.conversationFiles !== true) return undefined;
  const hasScope = (s: SearchScope) =>
    s.folderIds.length > 0 || s.documentIds.length > 0 || s.tagIds.length > 0;
  const folderByDocument = (): ReadonlyMap<string, string> => {
    const rows = deps.db.all<{ document_id: string; group_id: string }>(
      `SELECT a.document_id, a.group_id
         FROM document_groups a
         JOIN library_groups g ON g.id = a.group_id
        WHERE g.deleted_at IS NULL AND a.deleted_at IS NULL AND a.group_id IS NOT NULL`,
    );
    const out = new Map<string, string>();
    for (const row of rows) out.set(row.document_id, row.group_id);
    return out;
  };
  const scopeKey = (pairingId: string, mindId: string, explicitScope?: SearchScope): string => {
    if (explicitScope && hasScope(explicitScope)) {
      return `explicit:${canonicalScopeKey(explicitScope)}`;
    }
    const chosen = deps.mindScope(mindId);
    if (chosen !== null) return `saved:${canonicalScopeKey(chosen)}`;
    const effective = deps.askScope(pairingId, mindId);
    if (!effective) return "default:all";
    const folderId = deps.minds.list().find((m) => m.id === mindId)?.folderId ?? "";
    return `default:scoped:${folderId}`;
  };
  const sync = deps.adapters.conversationFilesStore
    ? createConversationFilesSync({
        store: deps.adapters.conversationFilesStore,
        reach: (pairingId, mindId, scope) => {
          const effective = deps.askScope(pairingId, mindId, scope);
          return deps.agents.conversationReach(
            pairingId,
            mindId,
            scope ?? deps.mindScope(mindId),
            effective ? effective.documentIds : null,
          );
        },
        folders: () => deps.library.folders(),
        folderByDocument,
        documents: () => deps.documents.list(),
        minds: () => deps.minds.list(),
        readUnits: (documentId) => deps.documents.readUnits(documentId).units,
        readFallbackPassages: (documentId) =>
          deps.documents.passagesCovering(documentId, null, null),
        readNoteText: (mindId) =>
          deps.mindMarkdown(mindId, () => ({ source: "", unverified: false })),
        log: deps.adapters.log,
      })
    : null;
  return {
    prepare: async (conversationId, pairingId, mindId, scope) =>
      sync ? sync.prepare(conversationId, pairingId, mindId, scope) : null,
    libraryDir: (conversationId) => sync?.libraryDir(conversationId) ?? null,
    lookup: (conversationId, rawPath, options) =>
      sync?.lookup(conversationId, rawPath, options) ?? null,
    scopeKey,
    clear: (conversationId) => (sync ? sync.clear(conversationId) : Promise.resolve()),
    clearMany: (conversationIds) => (sync ? sync.clearMany(conversationIds) : Promise.resolve()),
    clearAll: () => (sync ? sync.clearAll() : Promise.resolve()),
    recordFileRead: deps.agents.recordFileRead,
  };
}

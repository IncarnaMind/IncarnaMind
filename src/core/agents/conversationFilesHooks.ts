import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { DocumentFileStatus, DocumentKind, DocumentStatus, Mind, SearchScope } from "../api";
import type { Footnote } from "../mindText";
import type { Database } from "../storage";
import {
  CONVERSATION_FILES_MAX_TOTAL_BYTES,
  type ConversationFilesAdapter,
} from "./conversationFilesAdapter";
import type { ConversationFileFolderMeta } from "./conversationFilesPlan";
import type {
  ConversationFilesCleaner,
  ConversationFilesTurnHooks,
} from "./conversationFilesReply";
import {
  type ConversationReachSnapshot,
  createConversationFilesSync,
} from "./conversationFilesSync";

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

const canonicalScopeKey = (scope: SearchScope): string =>
  `${[...scope.folderIds].sort().join(",")}|${[...scope.documentIds].sort().join(",")}|${[...scope.tagIds].sort().join(",")}`;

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
    rows(): readonly {
      readonly id: string;
      readonly name: string;
      readonly kind: DocumentKind;
      readonly contentHash: string;
      readonly status: DocumentStatus;
      readonly fileStatus: DocumentFileStatus;
    }[];
    readUnits(documentId: string): { units: readonly UnitText[] };
    passagesCovering(
      documentId: string,
      from: number | null,
      to: number | null,
    ): readonly { page?: number | null; text: string }[];
    unreadPartial?(
      documentIds?: readonly string[],
    ): readonly { readonly id: string; readonly name: string; readonly notRead: string }[];
  };
  minds: { list(): readonly Mind[] };
  mindMarkdown(mindId: string, footnote: (attributes: Record<string, unknown>) => Footnote): string;
  nowMs?: () => number;
  activeConversationIds?: () => ReadonlySet<string>;
  lifetime?: AbortSignal;
}): (ConversationFilesTurnHooks & { forgetPlan(conversationId: string): void }) | undefined {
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
  const store = deps.adapters.conversationFilesStore;
  const maxTotalBytes = store?.bounds?.maxTotalBytes ?? CONVERSATION_FILES_MAX_TOTAL_BYTES;
  let sync: ReturnType<typeof createConversationFilesSync> | null = null;
  const currentProtected = (justLaidOut?: string): Set<string> => {
    const set = new Set<string>(deps.activeConversationIds?.() ?? []);
    if (sync) {
      for (const id of sync.inFlightIds()) set.add(id);
    }
    if (justLaidOut) set.add(justLaidOut);
    return set;
  };
  sync = store
    ? createConversationFilesSync({
        store,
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
        documents: () => {
          const metaById = new Map(
            deps.db
              .all<{
                id: string;
                folder_id: string | null;
                updated_at: string;
                failure_reason: string | null;
              }>(
                "SELECT id, folder_id, updated_at, failure_reason FROM documents WHERE deleted_at IS NULL",
              )
              .map((row) => [row.id, row]),
          );
          const notReadById = new Map(
            (deps.documents.unreadPartial?.() ?? []).map((each) => [each.id, each.notRead]),
          );
          return deps.documents.rows().map((row) => {
            const meta = metaById.get(row.id);
            return {
              id: row.id,
              name: row.name,
              kind: row.kind,
              folderId: meta?.folder_id ?? null,
              contentHash: row.contentHash,
              updatedAt: meta?.updated_at ?? "",
              status: row.status,
              fileStatus: row.fileStatus,
              failureReason: meta?.failure_reason ?? null,
              notRead: notReadById.get(row.id) ?? null,
            };
          });
        },
        minds: () => deps.minds.list(),
        readUnits: (documentId) => deps.documents.readUnits(documentId).units,
        readFallbackPassages: (documentId) =>
          deps.documents.passagesCovering(documentId, null, null),
        readNoteText: (mindId) =>
          deps.mindMarkdown(mindId, () => ({ source: "", unverified: false })),
        nowMs: deps.nowMs,
        afterLayout: async (conversationId) => {
          if (!store.evict || deps.lifetime?.aborted) return;
          try {
            await store.evict({
              nowMs: deps.nowMs?.() ?? Date.now(),
              maxTotalBytes,
              protectKeys: currentProtected(conversationId),
              isProtected: (key) =>
                key === conversationId ||
                deps.activeConversationIds?.().has(key) === true ||
                sync?.inFlightIds().has(key) === true,
              onEvicted: (key) => sync?.forgetPlan(key),
            });
          } catch (error) {
            deps.adapters.log?.warn("agents.conversationFiles.boundSweepFailed", {
              error: error instanceof Error ? error.name : "unknown",
            });
          }
        },
        log: deps.adapters.log,
      })
    : null;
  return {
    prepare: async (conversationId, pairingId, mindId, scope, stillAllowed) =>
      sync ? sync.prepare(conversationId, pairingId, mindId, scope, stillAllowed) : null,
    libraryDir: (conversationId) => sync?.libraryDir(conversationId) ?? null,
    lookup: (conversationId, rawPath, options) =>
      sync?.lookup(conversationId, rawPath, options) ?? null,
    forgetPlan: (conversationId) => sync?.forgetPlan(conversationId),
    scopeKey,
    clear: (conversationId) => (sync ? sync.clear(conversationId) : Promise.resolve()),
    clearMany: (conversationIds) => (sync ? sync.clearMany(conversationIds) : Promise.resolve()),
    clearAll: () => (sync ? sync.clearAll() : Promise.resolve()),
    ...(store?.markPendingClear && {
      markPendingClear: (conversationId: string) =>
        store.markPendingClear?.(conversationId) ?? Promise.resolve(),
    }),
    recordFileRead: deps.agents.recordFileRead,
  };
}

/** Wires mirrored-file turn hooks, cleaner, and clock helper for `createCore` (#4392). */
export function createCoreConversationFiles(
  deps: Omit<Parameters<typeof createCoreConversationFilesHooks>[0], "nowMs" | "adapters"> & {
    adapters: Parameters<typeof createCoreConversationFilesHooks>[0]["adapters"] & {
      now?(): Date;
    };
    agents: Parameters<typeof createCoreConversationFilesHooks>[0]["agents"] & {
      recordFilesClearFailed(pairingId: string, folderPath?: string): void;
    };
    onClearLeftBehind?: (path: string) => void;
    lifetime: AbortSignal;
  },
) {
  const nowMs = () => (deps.adapters.now?.() ?? new Date()).getTime();
  const conversationFiles = createCoreConversationFilesHooks({ ...deps, nowMs });
  const reportedLeftBehind = new Set<string>();
  const reportClearLeftBehind = (folderPaths: readonly string[]): void => {
    if (!conversationFiles || deps.lifetime.aborted) return;
    for (const raw of folderPaths) {
      const path = raw.trim();
      if (!path || reportedLeftBehind.has(path)) continue;
      reportedLeftBehind.add(path);
      deps.onClearLeftBehind?.(path);
    }
  };
  const conversationFilesClear = createConversationFilesCleaner(
    deps.adapters.conversationFilesStore,
    conversationFiles,
    (id, folderPaths) => {
      if (deps.lifetime.aborted) return;
      if (conversationFiles && folderPaths && folderPaths.length > 0) {
        for (const path of folderPaths) deps.agents.recordFilesClearFailed(id, path);
        return;
      }
      deps.agents.recordFilesClearFailed(id);
    },
    conversationFiles ? reportClearLeftBehind : undefined,
  );
  return { conversationFiles, conversationFilesClear, reportClearLeftBehind, nowMs };
}

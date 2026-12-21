import { holdsText } from "../../shared/searchScope";
import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { Document, Mind, SearchScope, TranscriptSpeakers } from "../api";
import type { UnitsInPages, UnitsReadPace } from "../documents/unitsInPages";
import type { Footnote } from "../mindText";
import type { Database } from "../storage";
import {
  CONVERSATION_FILES_MAX_TOTAL_BYTES,
  type ConversationFilesAdapter,
  unverifiedFolderPathsOf,
} from "./conversationFilesAdapter";
import {
  CLEAR_CONCURRENCY,
  clearManyCollectingFailures,
  clearManySettled,
  createConversationFilesCleaner,
} from "./conversationFilesCleaner";
import {
  type ConversationFileSourceDoc,
  readConversationSourceDocs,
  readFolderByDocument,
} from "./conversationFilesGather";
import { laidOutConversations } from "./conversationFilesLaidOut";
import type { LiveMeetingTranscript } from "./conversationFilesMeeting";
import type { ConversationFileFolderMeta } from "./conversationFilesPlan";
import type { ConversationReachOptions } from "./conversationFilesReach";
import {
  type ConversationFilesReachWatch,
  createConversationFilesReachWatch,
  type ReachEvents,
  wireReachWatch,
} from "./conversationFilesReachWatch";
import type { ConversationFilesTurnHooks } from "./conversationFilesReply";
import { removeTypedOnlyAtStart } from "./conversationFilesRestart";
import {
  type ConversationFilesSyncDeps,
  type ConversationReachSnapshot,
  createConversationFilesSync,
} from "./conversationFilesSync";
import { unitsUnlessDeleted } from "./conversationFilesTakenAway";
import type { FilesWork } from "./conversationFilesWork";

export {
  CLEAR_CONCURRENCY,
  clearManyCollectingFailures,
  clearManySettled,
  createConversationFilesCleaner,
};

const canonicalScopeKey = (scope: SearchScope): string =>
  `${[...scope.folderIds].sort().join(",")}|${[...scope.documentIds].sort().join(",")}|${[...scope.tagIds].sort().join(",")}`;

/** Builds the `ConversationFilesTurnHooks` wired from `core.ts` into `createOwnAiConversations` (#4392). */
export function createCoreConversationFilesHooks(deps: {
  adapters: {
    conversationFilesStore?: ConversationFilesAdapter;
    log?: Logger;
  };
  db: Database;
  agents: {
    conversationReach(
      pairingId: string,
      mindId: string,
      options?: ConversationReachOptions,
    ): ConversationReachSnapshot;
    recordFileRead(pairingId: string, documentId: string, name: string): void;
  };
  mindScope(mindId: string): SearchScope | null;
  resolveScope(scope: SearchScope, mindId: string): readonly string[] | null;
  documentWalls?(): Readonly<Record<string, { wallId: string; byUser: boolean }>>;
  askScope(
    pairingId: string,
    mindId: string,
    explicitScope?: SearchScope,
  ): { documentIds: readonly string[]; explicit: boolean } | null;
  library: { folders(): readonly ConversationFileFolderMeta[] };
  documents: {
    list(): readonly Pick<Document, "id" | "status" | "fileStatus" | "failure" | "pageCount">[];
    rows(): readonly Pick<
      ConversationFileSourceDoc,
      "id" | "name" | "kind" | "contentHash" | "status" | "fileStatus"
    >[];
    readUnits(documentId: string): { units: readonly UnitText[] };
    readUnitsInPages?(documentId: string, pace: UnitsReadPace): Promise<UnitsInPages>;
    speakersOf?(documentId: string): TranscriptSpeakers | null;
    passagesCovering(
      documentId: string,
      from: number | null,
      to: number | null,
    ): readonly { page?: number | null; text: string }[];
    unreadPartial?(
      documentIds?: readonly string[],
    ): readonly { readonly id: string; readonly name: string; readonly notRead: string }[];
  };
  liveTranscripts?(): readonly LiveMeetingTranscript[];
  minds: { list(): readonly Mind[] };
  mindMarkdown(mindId: string, footnote: (attributes: Record<string, unknown>) => Footnote): string;
  nowMs?: () => number;
  activeConversationIds?: () => ReadonlySet<string>;
  /** Whether a program may hold copies now: consent given and Local mode off. */
  mayHoldFiles?: (pairingId: string) => boolean;
  /** Copies taken away that a clear and its retry left; the pairing is unknown once it is gone. */
  onClearFailed?: (pairingId: string | undefined, error: unknown) => void;
  lifetime?: AbortSignal;
  /** Aborted once the files start closing, before the core does (#1741). */
  filesClosing?: AbortSignal;
  /** The core's removals followed from their start, which a quit waits for (#1741). */
  filesWork?: FilesWork;
}): ConversationFilesTurnHooks & {
  forgetPlan(conversationId: string): void;
  reachWatch: ConversationFilesReachWatch | null;
} {
  const hasScope = (s: SearchScope) =>
    s.folderIds.length > 0 || s.documentIds.length > 0 || s.tagIds.length > 0;
  const folderByDocument = () => readFolderByDocument(deps.db);
  const scopeKey = (
    pairingId: string,
    mindId: string,
    explicitScope?: SearchScope,
    allDocuments?: boolean,
  ): string => {
    if (allDocuments === true) return "widened:all";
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
  const syncDeps: ConversationFilesSyncDeps | null = store
    ? {
        store,
        reach: (pairingId, mindId, scope, allDocuments) => {
          const docWalls = deps.documentWalls?.();
          return deps.agents.conversationReach(pairingId, mindId, {
            chosenScope: deps.mindScope(mindId),
            explicitScope: scope ?? null,
            ...(allDocuments && { allDocuments: true }),
            resolveScopeDocs: deps.resolveScope,
            ...(docWalls && { documentWallOf: (id) => docWalls[id] ?? null }),
            folderHoldsDocument: (folderId) => {
              const ids = new Set(
                deps.resolveScope({ folderIds: [folderId], tagIds: [], documentIds: [] }, mindId) ??
                  [],
              );
              return deps.documents.list().some((doc) => ids.has(doc.id) && holdsText(doc));
            },
          });
        },
        folders: () => deps.library.folders(),
        folderByDocument,
        documents: () =>
          readConversationSourceDocs(
            deps.db,
            deps.documents.rows(),
            deps.documents.unreadPartial?.(),
          ),
        ...(deps.liveTranscripts && { liveTranscripts: deps.liveTranscripts }),
        minds: () => deps.minds.list(),
        readUnits: (documentId) =>
          unitsUnlessDeleted(() => deps.documents.readUnits(documentId).units),
        currentDocumentHash: (documentId) =>
          deps.db.get<{ content_hash: string }>(
            "SELECT content_hash FROM documents WHERE id = ? AND deleted_at IS NULL",
            [documentId],
          )?.content_hash ?? null,
        ...(deps.documents.readUnitsInPages && {
          readUnitsInPages: deps.documents.readUnitsInPages,
        }),
        ...(deps.documents.speakersOf && {
          speakersOf: (documentId: string) => deps.documents.speakersOf?.(documentId) ?? null,
        }),
        readFallbackPassages: (documentId) =>
          deps.documents.passagesCovering(documentId, null, null),
        readNoteText: (mindId) =>
          deps.mindMarkdown(mindId, () => ({ source: "", unverified: false })),
        nowMs: deps.nowMs,
        ...(deps.activeConversationIds && { activeConversationIds: deps.activeConversationIds }),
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
        closing: deps.filesClosing ?? deps.lifetime,
        log: deps.adapters.log,
      }
    : null;
  sync = syncDeps ? createConversationFilesSync(syncDeps) : null;
  const reachWatch =
    sync && syncDeps && createConversationFilesReachWatch({ ...deps, sync, source: syncDeps });
  if (sync && store && !deps.lifetime?.aborted)
    void removeTypedOnlyAtStart(store, deps.db, sync, deps.adapters.log);
  return {
    reachWatch,
    prepare: async (conversationId, pairingId, mindId, scope, stillAllowed, allDocuments) => {
      if (!sync) return null;
      await reachWatch?.ready(conversationId);
      return sync.prepare(conversationId, pairingId, mindId, scope, stillAllowed, { allDocuments });
    },
    warm: (conversationId, pairingId, mindId, allowed) =>
      sync ? sync.warm(conversationId, pairingId, mindId, undefined, allowed) : Promise.resolve(),
    owned: () => sync?.owned() ?? [],
    inFlightIds: () => sync?.inFlightIds() ?? new Set<string>(),
    libraryDir: (conversationId) => sync?.libraryDir(conversationId) ?? null,
    roots: (conversationId) => sync?.saved(conversationId)?.roots ?? [],
    lookup: (conversationId, rawPath, options) =>
      sync?.lookup(conversationId, rawPath, options) ?? null,
    lookupPlace: (conversationId, rawPath, options) =>
      sync?.lookupPlace(conversationId, rawPath, options) ?? null,
    fileOf: (conversationId, documentId) => sync?.fileOf(conversationId, documentId) ?? null,
    documentsLaidOut: (conversationId) => sync?.documentsLaidOut(conversationId) ?? [],
    documentText: (conversationId, documentId, contentHash) =>
      sync?.documentText(conversationId, documentId, contentHash) ?? null,
    forgetPlan: (conversationId) => sync?.forgetPlan(conversationId),
    scopeKey,
    clear: (conversationId) => (sync ? sync.clear(conversationId) : Promise.resolve()),
    clearMany: (conversationIds, inUse) =>
      sync ? sync.clearMany(conversationIds, inUse) : Promise.resolve(),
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
    events: ReachEvents;
  },
) {
  const nowMs = () => (deps.adapters.now?.() ?? new Date()).getTime();
  // Told on every clear, so none says all is gone while a folder still holds files of ours (#4392).
  const reportClearLeftBehind = (folderPaths: readonly string[]): void => {
    if (deps.lifetime.aborted) return;
    for (const path of new Set(folderPaths.map((raw) => raw.trim()))) {
      if (path) deps.onClearLeftBehind?.(path);
    }
  };
  const recordClearFailed = (pairingId: string, folderPaths?: readonly string[]): void => {
    if (deps.lifetime.aborted) return;
    if (folderPaths && folderPaths.length > 0) {
      for (const path of folderPaths) deps.agents.recordFilesClearFailed(pairingId, path);
      return;
    }
    deps.agents.recordFilesClearFailed(pairingId);
  };
  const conversationFiles = createCoreConversationFilesHooks({
    ...deps,
    nowMs,
    onClearFailed: (pairingId, error) => {
      const paths = unverifiedFolderPathsOf(error);
      if (pairingId) recordClearFailed(pairingId, paths);
      reportClearLeftBehind(paths);
    },
  });
  const watch = conversationFiles.reachWatch;
  if (watch) {
    wireReachWatch(watch, deps.events, deps.lifetime, () =>
      laidOutConversations(deps.db, deps.adapters.conversationFilesStore, deps.lifetime),
    );
  }
  const conversationFilesClear = createConversationFilesCleaner(
    deps.adapters.conversationFilesStore,
    conversationFiles,
    recordClearFailed,
    reportClearLeftBehind,
  );
  return { conversationFiles, conversationFilesClear, reportClearLeftBehind, nowMs };
}

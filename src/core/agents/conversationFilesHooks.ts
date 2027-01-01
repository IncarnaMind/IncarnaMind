import { holdsText } from "../../shared/searchScope";
import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { Document, Mind, SearchScope, TranscriptSpeakers } from "../api";
import type { UnitsInPages, UnitsReadPace } from "../documents/unitsInPages";
import type { Footnote } from "../mindText";
import type { Database } from "../storage";
import type { NoteMarkdownCopy } from "./closestPlaces";
import { type ClosestPlacesCoreDeps, wireClosestPlaces } from "./closestPlacesTurn";
import {
  CONVERSATION_FILES_MAX_TOTAL_BYTES,
  type ConversationFilesAdapter,
} from "./conversationFilesAdapter";
import { createConversationCopyNames } from "./conversationFilesCopyNames";
import {
  type ConversationFileSourceDoc,
  readConversationSourceDocs,
  readFolderByDocument,
} from "./conversationFilesGather";
import type { LiveMeetingTranscript } from "./conversationFilesMeeting";
import type { ConversationFileFolderMeta } from "./conversationFilesPlan";
import type { ConversationReachOptions } from "./conversationFilesReach";
import {
  type ConversationFilesReachWatch,
  createConversationFilesReachWatch,
} from "./conversationFilesReachWatch";
import type { ConversationFilesTurnHooks } from "./conversationFilesReply";
import { conversationScopeKey, removeTypedOnlyAtStart } from "./conversationFilesRestart";
import {
  type ConversationFilesSyncDeps,
  type ConversationReachSnapshot,
  createConversationFilesSync,
} from "./conversationFilesSync";
import { unitsUnlessDeleted } from "./conversationFilesTakenAway";
import type { FilesWork } from "./conversationFilesWork";
import { noteTitles } from "./noteTitles";

/** Builds the `ConversationFilesTurnHooks` wired from `core.ts` into `createOwnAiConversations` (#4392). */
export function createCoreConversationFilesHooks(
  deps: ClosestPlacesCoreDeps & {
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
      fileNames?(documentIds: readonly string[]): ReadonlyMap<string, string>;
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
    gatedAutoTitle?(mind: Mind): string;
    mindMarkdown(
      mindId: string,
      footnote: (attributes: Record<string, unknown>) => Footnote,
    ): string;
    mindMarkdownCopy?(
      mindId: string,
      footnote: (attributes: Record<string, unknown>) => Footnote,
    ): NoteMarkdownCopy;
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
  },
): ConversationFilesTurnHooks & {
  forgetPlan(conversationId: string): void;
  reachWatch: ConversationFilesReachWatch | null;
} {
  const folderByDocument = () => readFolderByDocument(deps.db);
  const scopeDeps = {
    mindScope: deps.mindScope,
    askScope: deps.askScope,
    mindFolderId: (id: string) => deps.minds.list().find((m) => m.id === id)?.folderId ?? "",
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
        documents: () => {
          const { gatedAutoTitle } = deps;
          const minds = gatedAutoTitle && deps.minds.list();
          return readConversationSourceDocs(
            deps.db,
            deps.documents.rows(),
            deps.documents.unreadPartial?.(),
            gatedAutoTitle &&
              minds &&
              noteTitles({ minds: () => minds, gatedAutoTitle }).titleForAi,
          );
        },
        ...(deps.liveTranscripts && { liveTranscripts: deps.liveTranscripts }),
        minds: () => deps.minds.list(),
        ...(deps.gatedAutoTitle && { gatedAutoTitle: deps.gatedAutoTitle }),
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
          if (!store.evict || deps.lifetime?.aborted || deps.filesClosing?.aborted) return;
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
        filesWork: deps.filesWork,
        log: deps.adapters.log,
      }
    : null;
  sync = syncDeps ? createConversationFilesSync(syncDeps) : null;
  const reachWatch =
    sync && syncDeps && createConversationFilesReachWatch({ ...deps, sync, source: syncDeps });
  if (sync && store && !deps.lifetime?.aborted) {
    deps.filesWork?.track(
      removeTypedOnlyAtStart(
        store,
        deps.db,
        sync,
        deps.adapters.log,
        deps.filesClosing ?? deps.lifetime,
      ),
    );
  }
  const readNoteCopy = (mindId: string): NoteMarkdownCopy =>
    deps.mindMarkdownCopy
      ? deps.mindMarkdownCopy(mindId, () => ({ source: "", unverified: false }))
      : {
          text: deps.mindMarkdown(mindId, () => ({ source: "", unverified: false })),
          blockRanges: new Map(),
        };
  const copyNames = createConversationCopyNames({
    saved: (conversationId) => sync?.saved(conversationId),
    fileNames: (documentIds) => deps.documents.fileNames?.(documentIds) ?? new Map(),
    asked: (conversationId, words) =>
      deps.db.get(
        "SELECT 1 FROM own_ai_turns WHERE conversation_id = ? AND deleted_at IS NULL AND instr(request, ?) > 0 LIMIT 1",
        [conversationId, words],
      ) !== undefined,
    noteText: (mindId) => deps.mindMarkdown(mindId, () => ({ source: "", unverified: false })),
  });
  const startClosestPlaces = wireClosestPlaces(deps, sync, syncDeps, readNoteCopy);
  return {
    reachWatch,
    ...(startClosestPlaces && { startClosestPlaces }),
    prepare: async (conversationId, pairingId, mindId, scope, stillAllowed, allDocuments) => {
      if (!sync) return null;
      copyNames.forget(conversationId);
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
    copyNames: copyNames.of,
    fileOf: (conversationId, documentId) => sync?.fileOf(conversationId, documentId) ?? null,
    documentsLaidOut: (conversationId) => sync?.documentsLaidOut(conversationId) ?? [],
    documentText: (conversationId, documentId, contentHash) =>
      sync?.documentText(conversationId, documentId, contentHash) ?? null,
    forgetPlan: (conversationId) => {
      copyNames.forget(conversationId);
      sync?.forgetPlan(conversationId);
    },
    scopeKey: (pairingId, mindId, explicitScope, allDocuments) =>
      conversationScopeKey(scopeDeps, pairingId, mindId, explicitScope, allDocuments),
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

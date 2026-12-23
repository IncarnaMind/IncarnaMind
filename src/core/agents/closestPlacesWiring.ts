import type { Logger } from "../adapters";
import type { NoteRequestPurpose, SearchScope } from "../api";
import type { ClosestPassagesResult } from "../documents/closestSearch";
import type { ClosestMindBlocksResult } from "../mindIndexSearch";
import type { Database } from "../storage";
import type { NoteMarkdownCopy } from "./closestPlaces";
import { type ClosestPlacesTurnHandle, createClosestPlacesStarter } from "./closestPlacesTurn";
import type { ConversationFilesSyncDeps, HeldLayout } from "./conversationFilesPublish";
import type { ConversationFilesTurnHooks } from "./conversationFilesReply";
import { looksLikeWholeNoteCheck } from "./noteRequestPrompt";

export interface ClosestPlacesCoreDeps {
  documents: {
    closestPassages?(
      query: string,
      documentIds: readonly string[],
      limit: number,
    ): Promise<ClosestPassagesResult>;
  };
  mindIndex?: {
    searchScoped?(
      query: string,
      mindIds: readonly string[],
      limit: number,
    ): ClosestMindBlocksResult;
  };
}

/** Wires `startClosestPlaces` onto `createCoreConversationFilesHooks` (#4854). */
export function wireClosestPlaces(
  deps: { db: Database; adapters: { log?: Logger } } & ClosestPlacesCoreDeps,
  sync: { saved(conversationId: string): HeldLayout | undefined } | null,
  syncDeps: ConversationFilesSyncDeps | null,
  readNoteCopy?: (mindId: string, inScopeDocumentIds: ReadonlySet<string>) => NoteMarkdownCopy,
) {
  if (!sync || !syncDeps || !deps.documents.closestPassages) return undefined;
  return createClosestPlacesStarter({
    searchDocuments: deps.documents.closestPassages,
    ...(deps.mindIndex?.searchScoped && { searchNotes: deps.mindIndex.searchScoped }),
    readUnits: syncDeps.readUnits,
    ...(syncDeps.speakersOf && { speakersOf: syncDeps.speakersOf }),
    ...(syncDeps.readFallbackPassages && { readFallbackPassages: syncDeps.readFallbackPassages }),
    currentDocumentHash: (documentId) =>
      deps.db.get<{ content_hash: string }>(
        "SELECT content_hash FROM documents WHERE id = ? AND deleted_at IS NULL AND file_status <> 'missing'",
        [documentId],
      )?.content_hash ?? null,
    readNoteCopy:
      readNoteCopy ??
      ((mindId, inScope) => ({
        text: syncDeps.readNoteText(mindId, inScope),
        blockRanges: new Map(),
      })),
    reach: syncDeps.reach,
    savedLayout: (conversationId) => sync.saved(conversationId),
    ...(deps.adapters.log && { log: deps.adapters.log }),
  });
}

/** Starts closest-places search for a steered mid-run follow-up beside its file layout (#4854). */
export function startSentClosestPlaces(
  filesHooks: ConversationFilesTurnHooks,
  conversationId: string,
  pairingId: string,
  entry: {
    mindId: string;
    words?: string;
    scope?: SearchScope;
    purpose?: NoteRequestPurpose;
    narrow?: { allDocuments?: boolean };
    quoteCheck?: unknown;
    closestTurn?: ClosestPlacesTurnHandle;
  },
  allDocuments: boolean,
): void {
  entry.closestTurn?.cancel();
  entry.closestTurn = filesHooks.startClosestPlaces?.({
    conversationId,
    pairingId,
    mindId: entry.mindId,
    query: entry.words ?? "",
    scope: entry.scope,
    allDocuments,
    purpose: entry.purpose,
    quote: "",
    hasNarrowCheck: Boolean(entry.narrow),
    hasQuoteCheck: Boolean(entry.quoteCheck),
    wholeNoteCheck: looksLikeWholeNoteCheck(entry.words ?? ""),
  });
}

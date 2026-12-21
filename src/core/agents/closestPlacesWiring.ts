import type { Logger } from "../adapters";
import type { NoteRequestPurpose, SearchScope } from "../api";
import type { ClosestPassagesResult } from "../documents/closestSearch";
import type { ClosestMindBlocksResult } from "../mindIndexSearch";
import type { Database } from "../storage";
import { formatClosestPlacesLines } from "./closestPlaces";
import { type ClosestPlacesTurnHandle, createClosestPlacesStarter } from "./closestPlacesTurn";
import { wholeNoteCheckForTurn } from "./conversationFilesPrompt";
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
    readNoteText: syncDeps.readNoteText,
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

/** Starts closest-places search for a main turn beside file layout and program start (#4854). */
export function startTurnClosestPlaces(
  filesHooks: ConversationFilesTurnHooks | undefined,
  input: {
    conversationId: string;
    pairingId: string;
    mindId: string;
    request: string;
    scope?: SearchScope;
    allDocuments: boolean;
    purpose?: NoteRequestPurpose;
    quote: string;
    selection: readonly unknown[] | null;
    reviseProposal?: unknown;
    composed?: { kind: string };
    narrow?: unknown;
    quoteCheck?: unknown;
    sealedCheck: boolean;
    noteEmpty: boolean;
  },
): ClosestPlacesTurnHandle | undefined {
  const isCardFollowUp =
    input.reviseProposal !== undefined || input.composed?.kind === "card-followup";
  const quote = isCardFollowUp ? "" : input.quote;
  return filesHooks?.startClosestPlaces?.({
    conversationId: input.conversationId,
    pairingId: input.pairingId,
    mindId: input.mindId,
    query: input.request,
    scope: input.scope,
    allDocuments: input.allDocuments,
    purpose: input.purpose,
    quote,
    hasSelection: !isCardFollowUp && input.selection !== null && input.selection.length > 0,
    hasNarrowCheck: Boolean(input.narrow),
    hasQuoteCheck: Boolean(input.quoteCheck),
    wholeNoteCheck:
      (quote === "" && looksLikeWholeNoteCheck(input.request)) ||
      wholeNoteCheckForTurn(
        input.sealedCheck,
        input.noteEmpty,
        quote,
        input.request,
        input.purpose?.kind === "check",
      ),
  });
}

/** Formats ready closest-places lines for prompt sizing (`record=false`) or delivery (`record=true`). */
export function deliverClosestPlacesLines(
  handle: ClosestPlacesTurnHandle | undefined,
  include: boolean | undefined,
  record: boolean | undefined,
  libraryDir: string | undefined,
): string[] | undefined {
  if (!include || !handle) return undefined;
  const result = record === true ? handle.takeIfReady() : handle.peekIfReady();
  return result ? formatClosestPlacesLines(result, libraryDir) : undefined;
}

/** Closes a turn's closest-places handle after prompt delivery so not-ready/dropped searches settle. */
export function settleClosestPlaces(
  handle: ClosestPlacesTurnHandle | undefined,
  placesReady: boolean,
  placesUsed: boolean,
): void {
  if (!handle) return;
  if (!placesReady) handle.takeIfReady();
  else if (!placesUsed) handle.cancel();
}

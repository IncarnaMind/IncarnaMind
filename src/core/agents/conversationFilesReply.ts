import type { Logger } from "../adapters";
import type { NoteCitation, NoteTurnReading, SearchScope } from "../api";
import type { ClosestPlacesTurnHandle, ClosestPlacesTurnRequest } from "./closestPlacesTurn";
import type { CopyNames } from "./conversationFilesCopyNames";
import { cleanConversationText, replyFileResolver } from "./conversationFilesLinks";
import type { ConversationPlaceLookup } from "./conversationFilesLook";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import {
  type ConversationFilesPromptOptions,
  conversationFilesInstructionsOf,
  conversationFilesPromptOf,
  stripRawHandlesFromReply,
  wholeNoteCheckForTurn,
} from "./conversationFilesPrompt";
import type { AgentNoteSearchScope, OwnAiLiveMeeting } from "./noteRequestPrompt";
import type { PreloadedNotePrompt } from "./preloadedRequest";
import type {
  EarlierReadingState,
  LiveDocumentLookup,
  ReadVersion,
  RunReadTracker,
} from "./readCoverage";

/** Clearing hooks wired so mirrored files are removed on delete, revoke, Local mode, or stop (#4392). */
export interface ConversationFilesCleaner {
  clear(conversationId: string): Promise<void>;
  /** `inUse`: conversations in use when the change began, cleared first with those in use now. */
  clearMany(conversationIds: readonly string[], inUse?: ReadonlySet<string>): Promise<void>;
  clearAll(): Promise<void>;
  markPendingClear?(conversationId: string): Promise<void>;
  /** Every conversation with files laid out or a layout asked for, rows or not, and whose it is. */
  owned?(): readonly { id: string; mindId: string; pairingId: string }[];
  /** Conversations with a layout queued or running. */
  inFlightIds?(): ReadonlySet<string>;
  onClearFailed?(pairingId: string, folderPaths?: readonly string[]): void;
  onClearLeftBehind?(folderPaths: readonly string[]): void;
}

/** Hooks wired from `core.ts` into `ownAiConversations.ts` for mirrored Library files (#4392). */
export interface ConversationFilesTurnHooks extends ConversationFilesCleaner {
  prepare(
    conversationId: string,
    pairingId: string,
    mindId: string,
    scope?: SearchScope,
    stillAllowed?: () => boolean,
    allDocuments?: boolean,
  ): Promise<{ libraryDir: string; documentCount?: number } | null>;
  /**
   * Lays out ahead of a Send the User is typing; `prepare` then waits for it (#4392). Once
   * `allowed` says no, what it wrote is removed.
   */
  warm?(
    conversationId: string,
    pairingId: string,
    mindId: string,
    allowed?: () => boolean,
  ): Promise<unknown>;
  libraryDir(conversationId: string): string | null;
  roots?(conversationId: string): readonly string[];
  lookup(
    conversationId: string,
    rawPath: string,
    options?: { readonly allowRelative?: boolean; readonly includeHistorical?: boolean },
  ): ConversationFileLookup | null;
  lookupPlace?(
    conversationId: string,
    rawPath: string,
    options?: { readonly allowRelative?: boolean },
  ): ConversationPlaceLookup | null;
  /** The copies' names as they stand in text without a path (#5080). */
  copyNames?(conversationId: string, mindId?: string): CopyNames | null;
  scopeKey(pairingId: string, mindId: string, scope?: SearchScope, allDocuments?: boolean): string;
  /** Where a Document's current version is laid out for the conversation, once prepared. */
  fileOf?(conversationId: string, documentId: string): string | null;
  /** Every Document the conversation has had laid out (#4392). */
  documentsLaidOut?(conversationId: string): readonly { documentId: string; name: string }[];
  /** Starts local scoped closest-places search beside file layout and program start (#4854). */
  startClosestPlaces?(request: ClosestPlacesTurnRequest): ClosestPlacesTurnHandle;
  /** Laid-out text of a Document version in the conversation's current plan, or null when unavailable (#4883). */
  documentText?(conversationId: string, documentId: string, contentHash: string): string | null;
  recordFileRead(pairingId: string, documentId: string, name: string): void;
}

export function conversationInstructions(
  language: string | null,
  _files?: ConversationFilesTurnHooks,
  options?: ConversationFilesPromptOptions,
): string {
  return conversationFilesInstructionsOf(language, options);
}

export function conversationPrompt(
  _files: ConversationFilesTurnHooks | undefined,
  title: string,
  mindId: string,
  request: string,
  quote: string,
  caret: string,
  meeting: OwnAiLiveMeeting | null,
  language: string | null,
  checkAsItLands: boolean,
  empty: boolean,
  wholeNoteCheck: boolean,
  preloadedCheckTask: string | undefined,
  scope: AgentNoteSearchScope | null,
  options?: ConversationFilesPromptOptions,
  isCheckPurpose = false,
  preloadedNote?: PreloadedNotePrompt,
  preloadedClosestPlaces?: readonly string[],
): string {
  return conversationFilesPromptOf(
    title,
    mindId,
    request,
    quote,
    caret,
    meeting,
    language,
    checkAsItLands,
    empty,
    wholeNoteCheckForTurn(wholeNoteCheck, empty, quote, request, isCheckPurpose),
    preloadedCheckTask,
    scope,
    options,
    preloadedNote,
    preloadedClosestPlaces,
  );
}

export interface TurnReplySources {
  conversationFiles?: ConversationFilesTurnHooks;
}

export { cleanConversationText, replyFileResolver };

export function resolveTurnReply(
  sources: TurnReplySources,
  raw: string | undefined,
  conversationId?: string,
  rawNewest?: string,
): {
  reply: string;
  citations: NoteCitation[];
  storedCitations: NoteCitation[];
  newest?: string;
} {
  const resolver = replyFileResolver(sources.conversationFiles, conversationId);
  const cleanedNewest =
    rawNewest !== undefined ? stripRawHandlesFromReply(rawNewest, true, resolver).trim() : "";
  return {
    reply: raw ? stripRawHandlesFromReply(raw, true, resolver) : "",
    citations: [],
    storedCitations: [],
    ...(cleanedNewest !== "" && { newest: cleanedNewest }),
  };
}

export function previewTurnReply(
  sources: TurnReplySources,
  raw: string,
  conversationId?: string,
): { reply: string; citations: NoteCitation[] } {
  if (raw.trim() === "") return { reply: "", citations: [] };
  const resolver = replyFileResolver(sources.conversationFiles, conversationId);
  return { reply: stripRawHandlesFromReply(raw, false, resolver), citations: [] };
}

export interface TurnReadingSources {
  askScope?(
    pairingId: string,
    mindId: string,
    scope?: SearchScope,
  ): { documentIds: readonly string[]; explicit: boolean } | null;
  folderDocumentIds?(
    pairingId: string,
    mindId: string,
    folderIds: readonly string[],
  ): readonly string[];
  liveDocuments?(
    pairingId: string,
    mindId: string,
    documentIds: readonly string[],
  ): LiveDocumentLookup;
  log: Logger;
}

export function safeFinalizeTurnReading(
  sources: TurnReadingSources,
  pairingId: string,
  mindId: string,
  input: {
    turnId: string;
    scope?: SearchScope;
    compacted: boolean;
    wroteNote: boolean;
    tracker: RunReadTracker;
    earlier: () => EarlierReadingState | undefined;
    readingFlags: { readingUnknown?: boolean; opaqueActivity?: boolean };
  },
): { reading: NoteTurnReading | null; readVersions: ReadVersion[] } {
  const liveDocs = sources.liveDocuments;
  if (!liveDocs) return { reading: null, readVersions: [] };
  try {
    const scoped = sources.askScope ? sources.askScope(pairingId, mindId, input.scope) : null;
    return input.tracker.finalize({
      appScope: scoped ? scoped.documentIds : null,
      explicitAppScope: scoped?.explicit === true,
      resolveFolderDocuments: (folderIds) =>
        sources.folderDocumentIds?.(pairingId, mindId, folderIds) ?? [],
      liveDocuments: (ids) => liveDocs(pairingId, mindId, ids),
      earlier: input.compacted ? undefined : input.earlier(),
      wroteNote: input.wroteNote,
      ...input.readingFlags,
    });
  } catch (error) {
    sources.log.warn("agents.ownAiConversation.readingFailed", {
      turnId: input.turnId,
      error: error instanceof Error ? error.name : "unknown",
    });
    return { reading: null, readVersions: [] };
  }
}

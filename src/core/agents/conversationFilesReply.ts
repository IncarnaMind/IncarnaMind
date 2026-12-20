import type { Logger } from "../adapters";
import type { Citation, NoteCitation, NoteTurnReading, SearchScope } from "../api";
import type { AgentNoteFolderParts } from "./access";
import type { ConversationFilesReplyResolver } from "./conversationFilesLinks";
import type { ConversationPlaceLookup } from "./conversationFilesLook";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import {
  type ConversationFilesPromptOptions,
  conversationFilesInstructionsOf,
  conversationFilesPromptOf,
  stripRawHandlesFromReply,
  wholeNoteCheckForTurn,
} from "./conversationFilesPrompt";
import { rewriteInlineQuoteTags, trimIncompleteCitationTail } from "./inlineCitations";
import {
  type AgentNoteSearchScope,
  instructionsOf,
  type OwnAiLiveMeeting,
  promptOf,
} from "./noteRequestPrompt";
import type {
  EarlierReadingState,
  LiveDocumentLookup,
  ReadVersion,
  RunReadTracker,
} from "./readCoverage";

/** Clearing hooks always wired so files laid out under a switch-on launch are removed even when off (#4392). */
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

/** Hooks wired from `core.ts` into `ownAiConversations.ts` when `--conversation-files` is on (#4392). */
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
  scopeKey(pairingId: string, mindId: string, scope?: SearchScope, allDocuments?: boolean): string;
  /** Where a Document's current version is laid out for the conversation, once prepared. */
  fileOf?(conversationId: string, documentId: string): string | null;
  /** Every Document the conversation has had laid out (#4392). */
  documentsLaidOut?(conversationId: string): readonly { documentId: string; name: string }[];
  recordFileRead(pairingId: string, documentId: string, name: string): void;
}

export function conversationInstructions(
  language: string | null,
  files: ConversationFilesTurnHooks | undefined,
  options?: ConversationFilesPromptOptions,
): string {
  return files ? conversationFilesInstructionsOf(language, options) : instructionsOf(language);
}

export function conversationPrompt(
  files: ConversationFilesTurnHooks | undefined,
  title: string,
  mindId: string,
  request: string,
  quote: string,
  caret: string,
  meeting: OwnAiLiveMeeting | null,
  language: string | null,
  checkAsItLands: boolean,
  folderParts: AgentNoteFolderParts | null,
  empty: boolean,
  wholeNoteCheck: boolean,
  preloadedCheckTask: string | undefined,
  scope: AgentNoteSearchScope | null,
  options?: ConversationFilesPromptOptions,
  isCheckPurpose = false,
): string {
  return files
    ? conversationFilesPromptOf(
        title,
        mindId,
        request,
        quote,
        caret,
        meeting,
        language,
        checkAsItLands,
        empty,
        wholeNoteCheckForTurn(wholeNoteCheck, true, empty, quote, request, isCheckPurpose),
        preloadedCheckTask,
        scope,
        options,
      )
    : promptOf(
        title,
        mindId,
        request,
        quote,
        caret,
        meeting,
        language,
        checkAsItLands,
        folderParts,
        empty,
        wholeNoteCheck,
        preloadedCheckTask,
        scope,
      );
}

export interface TurnReplySources {
  conversationFiles?: ConversationFilesTurnHooks;
  persistReplyCitations?(
    pairingId: string,
    reply: string,
    mindId?: string,
  ): { reply: string; citations: NoteCitation[] };
  previewReplyCitations?(
    pairingId: string,
    reply: string,
    mindId?: string,
    cache?: Map<string, Citation | null>,
  ): { reply: string; citations: NoteCitation[] };
  citationsOf(
    pairingId: string,
    tokens: readonly string[],
    stored?: ReadonlyMap<string, NoteCitation>,
    mindId?: string,
  ): NoteCitation[];
}

export function replyFileResolver(
  files: ConversationFilesTurnHooks | undefined,
  conversationId: string | undefined,
): ConversationFilesReplyResolver | undefined {
  if (!files || !conversationId) return undefined;
  const libraryDir = files.libraryDir(conversationId);
  if (!libraryDir) return undefined;
  const roots = files.roots?.(conversationId);
  return {
    libraryDir,
    ...(roots && roots.length > 0 && { roots }),
    lookup: (rawPath) =>
      files.lookup(conversationId, rawPath, { allowRelative: true, includeHistorical: true }),
  };
}

export const cleanConversationText = (
  files: ConversationFilesTurnHooks | undefined,
  conversationId: string,
) => {
  return (raw: string, landed: boolean): string =>
    stripRawHandlesFromReply(raw, landed, replyFileResolver(files, conversationId));
};

export function resolveTurnReply(
  sources: TurnReplySources,
  raw: string | undefined,
  pairingId: string,
  mindId: string,
  tokensOfReply: (reply: string) => string[],
  conversationId?: string,
  rawNewest?: string,
): {
  reply: string;
  citations: NoteCitation[];
  storedCitations: NoteCitation[];
  newest?: string;
} {
  if (sources.conversationFiles) {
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
  const persisted =
    raw && sources.persistReplyCitations
      ? sources.persistReplyCitations(pairingId, raw, mindId)
      : {
          reply: raw ? trimIncompleteCitationTail(raw, { landed: true }) : "",
          citations: [] as NoteCitation[],
        };
  const { reply, citations: storedCitations } = persisted;
  const tokens = tokensOfReply(reply);
  const storedMap =
    storedCitations.length > 0
      ? new Map(storedCitations.map((each) => [each.token, each]))
      : undefined;
  const liveCitations =
    tokens.length > 0 ? sources.citationsOf(pairingId, tokens, storedMap, mindId) : [];
  const byToken = new Map(liveCitations.map((each) => [each.token, each]));
  const citations = tokens.flatMap((token) => {
    const cited = byToken.get(token);
    return cited ? [cited] : [];
  });
  return {
    reply,
    citations,
    storedCitations,
    ...(rawNewest !== undefined && { newest: rawNewest }),
  };
}

export function previewTurnReply(
  sources: TurnReplySources,
  raw: string,
  pairingId: string,
  mindId: string,
  cache: Map<string, Citation | null>,
  tokensOfReply: (reply: string) => string[],
  conversationId?: string,
): { reply: string; citations: NoteCitation[] } {
  if (raw.trim() === "") return { reply: "", citations: [] };
  if (sources.conversationFiles) {
    const resolver = replyFileResolver(sources.conversationFiles, conversationId);
    return { reply: stripRawHandlesFromReply(raw, false, resolver), citations: [] };
  }
  if (sources.previewReplyCitations) {
    return sources.previewReplyCitations(pairingId, raw, mindId, cache);
  }
  const safe = trimIncompleteCitationTail(raw);
  const reply =
    safe.includes("[cite:") || safe.includes("[:")
      ? (rewriteInlineQuoteTags([safe], () => null)[0] ?? safe)
      : safe;
  const tokens = tokensOfReply(reply);
  const citations =
    tokens.length > 0 ? sources.citationsOf(pairingId, tokens, undefined, mindId) : [];
  return { reply, citations };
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

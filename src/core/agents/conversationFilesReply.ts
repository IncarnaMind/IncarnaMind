import type { Logger } from "../adapters";
import type { Citation, NoteCitation, NoteTurnReading, SearchScope } from "../api";
import type { Database } from "../storage";
import type { AgentNoteFolderParts } from "./access";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import {
  type ConversationFilesPromptOptions,
  conversationFilesInstructionsOf,
  conversationFilesPromptOf,
  stripRawHandlesFromReply,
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

/** Hooks wired from `core.ts` into `ownAiConversations.ts` when `--conversation-files` is on (#4392). */
export interface ConversationFilesTurnHooks {
  prepare(
    conversationId: string,
    pairingId: string,
    mindId: string,
    scope?: SearchScope,
  ): Promise<{ libraryDir: string } | null>;
  libraryDir(conversationId: string): string | null;
  lookup(
    conversationId: string,
    rawPath: string,
    options?: { readonly allowRelative?: boolean },
  ): ConversationFileLookup | null;
  clear(conversationId: string): Promise<void>;
  clearMany(conversationIds: readonly string[]): Promise<void>;
  clearAll(): Promise<void>;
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
        wholeNoteCheck,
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

export function resolveTurnReply(
  sources: TurnReplySources,
  raw: string | undefined,
  pairingId: string,
  mindId: string,
  tokensOfReply: (reply: string) => string[],
): { reply: string; citations: NoteCitation[]; storedCitations: NoteCitation[] } {
  if (sources.conversationFiles) {
    return {
      reply: raw ? stripRawHandlesFromReply(raw, true) : "",
      citations: [],
      storedCitations: [],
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
  return { reply, citations, storedCitations };
}

export function previewTurnReply(
  sources: TurnReplySources,
  raw: string,
  pairingId: string,
  mindId: string,
  cache: Map<string, Citation | null>,
  tokensOfReply: (reply: string) => string[],
): { reply: string; citations: NoteCitation[] } {
  if (raw.trim() === "") return { reply: "", citations: [] };
  if (sources.conversationFiles) {
    return { reply: stripRawHandlesFromReply(raw, false), citations: [] };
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

export function clearPairingConversationFiles(
  db: Database,
  files: ConversationFilesTurnHooks | undefined,
  pairingId: string,
  aborted = false,
): Promise<void> {
  if (!files || aborted) return Promise.resolve();
  const ids = db
    .all<{ id: string }>("SELECT id FROM own_ai_conversations WHERE pairing_id = ?", [pairingId])
    .map((row) => row.id);
  return files.clearMany(ids);
}

export function conversationFilesCleanup(
  db: Database,
  files: ConversationFilesTurnHooks | undefined,
  lifetime?: AbortSignal,
) {
  return {
    clearConversationFiles: (): Promise<void> => files?.clearAll() ?? Promise.resolve(),
    clearPairingConversationFiles: (pairingId: string): Promise<void> =>
      clearPairingConversationFiles(db, files, pairingId, lifetime?.aborted),
  };
}

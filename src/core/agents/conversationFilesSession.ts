import type { Logger } from "../adapters";
import type { SearchScope } from "../api";
import type { RunGrant } from "./askedChecks";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import type { ConversationFilesPromptOptions } from "./conversationFilesPrompt";
import {
  type ConversationFilesTurnHooks,
  conversationInstructions,
} from "./conversationFilesReply";
import type { NoteRequestPurpose } from "./noteAskPurpose";

/** True when a run grant widens check search scope to all shared Documents (#4392). */
export const allDocumentsOfGrant = (grant: RunGrant | undefined): boolean =>
  (grant?.kind === "conversation" && grant.allDocuments === true) ||
  ((grant?.kind === "check" || grant?.kind === "conversation") &&
    grant.narrow?.allDocuments === true);

export interface ConversationFilesGrantHears {
  allDocuments?: boolean;
  lookupFile?(rawPath: string): ConversationFileLookup | null;
  libraryDir?(): string | null;
}

/** True when a single request explicitly widens mirrored files to all shared Documents (#4392). */
export const isAllDocumentsTurn = (turn: {
  narrow?: { allDocuments?: boolean };
  purpose?: NoteRequestPurpose;
}): boolean =>
  turn.narrow?.allDocuments === true ||
  (turn.purpose?.kind === "check" && turn.purpose.allDocuments === true);

export interface SentFilesEntry {
  mindId: string;
  scope?: SearchScope;
  purpose?: NoteRequestPurpose;
  narrow?: { allDocuments?: boolean };
  filesDir?: string;
  filesUnavailable?: boolean;
}

/** Builds `beforeSend`/`onBeforeSendFailed` hooks for `createSentHanding` when files mode is on. */
export function sentFilesHooks<E extends SentFilesEntry>(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  pairingId: string,
  sameScope?: (entry: SentFilesEntry) => boolean,
): { beforeSend?: (entry: E) => Promise<boolean>; onBeforeSendFailed?: (entry: E) => void } {
  if (!filesHooks) return {};
  return {
    beforeSend: async (entry) => {
      const allow = sameScope ? () => sameScope(entry) : undefined;
      if (allow && !allow()) return false;
      const prepared = await filesHooks.prepare(
        conversationId,
        pairingId,
        entry.mindId,
        entry.scope,
        allow,
        isAllDocumentsTurn(entry),
      );
      if (allow && !allow()) return false;
      if (!prepared) {
        entry.filesDir = undefined;
        entry.filesUnavailable = true;
        return true;
      }
      entry.filesDir = prepared.libraryDir;
      entry.filesUnavailable = false;
      return true;
    },
    onBeforeSendFailed: (entry) => {
      entry.filesDir = undefined;
      entry.filesUnavailable = true;
    },
  };
}

/** Builds the `lookupFile` and `libraryDir` grant hooks for a conversation turn. */
export function filesTurnHears(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
): {
  lookupFile?: (rawPath: string) => ConversationFileLookup | null;
  libraryDir?: () => string | null;
} {
  if (!filesHooks) return {};
  return {
    lookupFile: (rawPath) =>
      filesHooks.lookup(conversationId, rawPath, { includeHistorical: true }),
    libraryDir: () => filesHooks.libraryDir(conversationId),
  };
}

/** Prepares mirrored files before a turn, catching and logging failures so the turn degrades cleanly. */
export async function prepareTurnFiles(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  pairingId: string,
  mindId: string,
  scope: SearchScope | undefined,
  log: Logger,
  allDocuments?: boolean,
): Promise<ConversationFilesPromptOptions> {
  if (!filesHooks) return {};
  try {
    const prepared = await filesHooks.prepare(
      conversationId,
      pairingId,
      mindId,
      scope,
      undefined,
      allDocuments,
    );
    return { libraryDir: prepared?.libraryDir, filesUnavailable: false };
  } catch (error) {
    log.warn("agents.ownAiConversation.filesPrepareFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return { filesUnavailable: true };
  }
}

export function sentFilesPromptOpts(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  entry: SentFilesEntry,
): ConversationFilesPromptOptions {
  return {
    libraryDir: entry.filesDir ?? filesHooks?.libraryDir(conversationId) ?? undefined,
    filesUnavailable: entry.filesUnavailable,
  };
}

/** Holds per-run mirrored-file options (`libraryDir`, `filesUnavailable`) and prepares before turns. */
export function createTurnFilesSession(
  ctx: {
    conversationFiles?: ConversationFilesTurnHooks;
    language?: () => string | null;
    log: Logger;
  },
  conversationId: string,
  pairingId: string,
  initial: SentFilesEntry,
) {
  const filesHooks = ctx.conversationFiles;
  let opts: ConversationFilesPromptOptions = {
    libraryDir: filesHooks?.libraryDir(conversationId) ?? undefined,
    filesUnavailable: false,
  };
  let activeScopeKey =
    filesHooks?.scopeKey(pairingId, initial.mindId, initial.scope, isAllDocumentsTurn(initial)) ??
    null;
  let ended = false;
  return {
    instructions: () => conversationInstructions(ctx.language?.() ?? null, filesHooks, opts),
    opts: () => opts,
    end: () => {
      ended = true;
    },
    sameScope: (entry: SentFilesEntry): boolean =>
      !ended &&
      (!filesHooks ||
        activeScopeKey ===
          filesHooks.scopeKey(pairingId, entry.mindId, entry.scope, isAllDocumentsTurn(entry))),
    async prepare(entry: SentFilesEntry, onUnavailable: () => void) {
      if (!filesHooks) return;
      ended = false;
      const allDocuments = isAllDocumentsTurn(entry);
      activeScopeKey = filesHooks.scopeKey(pairingId, entry.mindId, entry.scope, allDocuments);
      opts = await prepareTurnFiles(
        filesHooks,
        conversationId,
        pairingId,
        entry.mindId,
        entry.scope,
        ctx.log,
        allDocuments,
      );
      if (opts.filesUnavailable) onUnavailable();
    },
  };
}

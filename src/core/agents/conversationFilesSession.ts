import type { Logger } from "../adapters";
import type { SearchScope } from "../api";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import type { ConversationFilesPromptOptions } from "./conversationFilesPrompt";
import {
  type ConversationFilesTurnHooks,
  conversationInstructions,
} from "./conversationFilesReply";

export interface SentFilesEntry {
  mindId: string;
  scope?: SearchScope;
  filesDir?: string;
  filesUnavailable?: boolean;
  documentsReadable?: boolean;
}

/** Builds `beforeSend`/`onBeforeSendFailed` hooks for `createSentHanding` when files mode is on. */
export function sentFilesHooks<E extends SentFilesEntry>(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  pairingId: string,
  sameScope?: (mindId: string, scope: SearchScope | undefined) => boolean,
): { beforeSend?: (entry: E) => Promise<boolean>; onBeforeSendFailed?: (entry: E) => void } {
  if (!filesHooks) return {};
  return {
    beforeSend: async (entry) => {
      const allow = sameScope ? () => sameScope(entry.mindId, entry.scope) : undefined;
      if (allow && !allow()) return false;
      const prepared = await filesHooks.prepare(
        conversationId,
        pairingId,
        entry.mindId,
        entry.scope,
        allow,
      );
      if (allow && !allow()) return false;
      if (!prepared) {
        entry.filesDir = undefined;
        entry.filesUnavailable = true;
        entry.documentsReadable = false;
        return true;
      }
      entry.filesDir = prepared.libraryDir;
      entry.filesUnavailable = false;
      entry.documentsReadable = (prepared.documentCount ?? 0) > 0;
      return true;
    },
    onBeforeSendFailed: (entry) => {
      entry.filesDir = undefined;
      entry.filesUnavailable = true;
      entry.documentsReadable = false;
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
): Promise<ConversationFilesPromptOptions & { documentsReadable?: boolean }> {
  if (!filesHooks) return {};
  try {
    const prepared = await filesHooks.prepare(conversationId, pairingId, mindId, scope);
    // Nothing usable is on disk: the program is not pointed at a folder that isn't there (#4392).
    if (!prepared) return { filesUnavailable: true, documentsReadable: false };
    return {
      libraryDir: prepared.libraryDir,
      filesUnavailable: false,
      documentsReadable: (prepared.documentCount ?? 0) > 0,
    };
  } catch (error) {
    log.warn("agents.ownAiConversation.filesPrepareFailed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return { filesUnavailable: true, documentsReadable: false };
  }
}

export function applySentFiles(
  target: { filesPrepareFailed?: boolean; documentsReadable?: boolean },
  taken: SentFilesEntry | undefined,
): void {
  if (taken?.filesUnavailable) target.filesPrepareFailed = true;
  else if (taken?.documentsReadable) target.documentsReadable = true;
}

export function sentFilesPromptOpts(
  readers: ExamplesLineReaders,
  conversationId: string,
  entry: SentFilesEntry,
  pairingId: string,
  mindId: string,
): ConversationFilesPromptOptions {
  const filesHooks = readers.conversationFiles;
  return withExamplesLine(
    {
      libraryDir: entry.filesDir ?? filesHooks?.libraryDir(conversationId) ?? undefined,
      filesUnavailable: entry.filesUnavailable,
    },
    readers,
    pairingId,
    mindId,
  );
}

interface ExamplesLineReaders {
  conversationFiles?: ConversationFilesTurnHooks;
  examplesNotShared?(pairingId: string, mindId: string): string | null;
  log: Logger;
}

/** `opts` with the line about the built-in examples, where the Library comes as files (#4392). */
export function withExamplesLine(
  opts: ConversationFilesPromptOptions,
  readers: ExamplesLineReaders,
  pairingId: string,
  mindId: string,
): ConversationFilesPromptOptions {
  if (!readers.conversationFiles) return opts;
  let line: string | null | undefined;
  try {
    line = readers.examplesNotShared?.(pairingId, mindId);
  } catch (error) {
    // The line only explains the examples; a request never fails for want of it (#4392).
    readers.log.warn("agents.ownAiConversation.examplesLineFailed", {
      pairingId,
      mindId,
      error: error instanceof Error ? error.name : "unknown",
    });
    return opts;
  }
  return line ? { ...opts, examplesNotShared: line } : opts;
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
  initialMindId: string,
  initialScope: SearchScope | undefined,
) {
  const filesHooks = ctx.conversationFiles;
  let opts: ConversationFilesPromptOptions = {
    libraryDir: filesHooks?.libraryDir(conversationId) ?? undefined,
    filesUnavailable: false,
  };
  let docsReadable = false;
  let activeScopeKey = filesHooks?.scopeKey(pairingId, initialMindId, initialScope) ?? null;
  return {
    instructions: () => conversationInstructions(ctx.language?.() ?? null, filesHooks, opts),
    opts: () => opts,
    documentsReadable: () => docsReadable,
    sameScope: (entryMindId: string, entryScope: SearchScope | undefined): boolean =>
      !filesHooks || activeScopeKey === filesHooks.scopeKey(pairingId, entryMindId, entryScope),
    async prepare(
      mindId: string,
      scope: SearchScope | undefined,
      target: { filesPrepareFailed?: boolean; documentsReadable?: boolean },
    ) {
      if (!filesHooks) return;
      activeScopeKey = filesHooks.scopeKey(pairingId, mindId, scope);
      const prepared = await prepareTurnFiles(
        filesHooks,
        conversationId,
        pairingId,
        mindId,
        scope,
        ctx.log,
      );
      opts = { libraryDir: prepared.libraryDir, filesUnavailable: prepared.filesUnavailable };
      docsReadable = prepared.documentsReadable === true;
      target.filesPrepareFailed = opts.filesUnavailable === true;
    },
    markReadable(
      target: { filesPrepareFailed?: boolean; documentsReadable?: boolean },
      hasRunner: boolean,
    ) {
      target.documentsReadable = Boolean(hasRunner && !target.filesPrepareFailed && docsReadable);
    },
  };
}

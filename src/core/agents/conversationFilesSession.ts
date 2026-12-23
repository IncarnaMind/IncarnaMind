import type { Logger } from "../adapters";
import type { SearchScope } from "../api";
import type { RunGrant } from "./askedChecks";
import type { ClosestPlacesTurnHandle } from "./closestPlacesTurn";
import { cleanConversationText } from "./conversationFilesLinks";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import type { ConversationFilesPromptOptions } from "./conversationFilesPrompt";
import {
  type ConversationFilesTurnHooks,
  conversationInstructions,
} from "./conversationFilesReply";
import type { NoteRequestPurpose } from "./noteAskPurpose";
import { looksLikeWholeNoteCheck } from "./noteRequestPrompt";
import { updateCitationFilesWords } from "./updateCitationFiles";

/** True when a run grant widens check search scope to all shared Documents (#4392). */
export const allDocumentsOfGrant = (grant: RunGrant | undefined): boolean =>
  ((grant?.kind === "conversation" || grant?.kind === "check") && grant.allDocuments === true) ||
  ((grant?.kind === "check" || grant?.kind === "conversation") &&
    grant.narrow?.allDocuments === true);

/** What the AI writes under a grant, cleaned as its conversation cleans it (#5080). */
export const cleanWrittenOf =
  (grant: RunGrant | undefined) =>
  (text: string, mindId?: string): string =>
    (grant?.kind === "conversation" && grant.cleanWritten?.(text, mindId)) || text;

export interface ConversationFilesGrantHears {
  allDocuments?: boolean;
  lookupFile?(rawPath: string): ConversationFileLookup | null;
  libraryDir?(): string | null;
  /** Text the AI writes into `mindId`, or a new Note, without the copies' paths and names (#5080). */
  cleanWritten?(text: string, mindId?: string): string;
  /**
   * Lays the conversation's files out again for the request now running, as its send did, and
   * gives where each of `documentIds` now is (#4392).
   */
  layOutAgain?(documentIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Every Document the conversation has had laid out (#4392). */
  documentsLaidOut?(): readonly { documentId: string; name: string }[];
}

/** What a conversation's files are laid out for: the request now running. */
export interface LaidOutFor {
  pairingId: string;
  mindId: string;
  scope?: SearchScope;
  allDocuments: boolean;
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
  words?: string;
  scope?: SearchScope;
  purpose?: NoteRequestPurpose;
  narrow?: { allDocuments?: boolean };
  quoteCheck?: unknown;
  filesDir?: string;
  filesUnavailable?: boolean;
  documentsReadable?: boolean;
  closestTurn?: ClosestPlacesTurnHandle;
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
      const allDocuments = isAllDocumentsTurn(entry);
      entry.closestTurn?.cancel();
      const words = entry.words ?? "";
      entry.closestTurn = filesHooks.startClosestPlaces?.({
        conversationId,
        pairingId,
        mindId: entry.mindId,
        query: words,
        scope: entry.scope,
        allDocuments,
        purpose: entry.purpose,
        quote: "",
        hasNarrowCheck: Boolean(entry.narrow),
        hasQuoteCheck: Boolean(entry.quoteCheck),
        wholeNoteCheck: looksLikeWholeNoteCheck(words),
      });
      const prepared = await filesHooks.prepare(
        conversationId,
        pairingId,
        entry.mindId,
        entry.scope,
        allow,
        allDocuments,
      );
      if (allow && !allow()) {
        entry.closestTurn?.cancel();
        return false;
      }
      if (!prepared) {
        entry.closestTurn?.cancel();
        entry.filesDir = undefined;
        entry.filesUnavailable = true;
        entry.documentsReadable = false;
        return true;
      }
      entry.closestTurn?.layoutReady();
      entry.filesDir = prepared.libraryDir;
      entry.filesUnavailable = false;
      entry.documentsReadable = (prepared.documentCount ?? 0) > 0;
      return true;
    },
    onBeforeSendFailed: (entry) => {
      entry.closestTurn?.cancel();
      entry.filesDir = undefined;
      entry.filesUnavailable = true;
      entry.documentsReadable = false;
    },
  };
}

/** Builds the `lookupFile`, `libraryDir`, `cleanWritten` and `layOutAgain` grant hooks for a conversation turn. */
export function filesTurnHears(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  laidOutFor?: () => LaidOutFor,
): Pick<
  ConversationFilesGrantHears,
  "lookupFile" | "libraryDir" | "cleanWritten" | "layOutAgain" | "documentsLaidOut"
> {
  if (!filesHooks) return {};
  return {
    lookupFile: (rawPath) =>
      filesHooks.lookup(conversationId, rawPath, { includeHistorical: true }),
    libraryDir: () => filesHooks.libraryDir(conversationId),
    cleanWritten: (text, mindId) =>
      cleanConversationText(filesHooks, conversationId, mindId)?.(text, true) ?? text,
    documentsLaidOut: () => filesHooks.documentsLaidOut?.(conversationId) ?? [],
    ...(laidOutFor && {
      layOutAgain: async (documentIds: readonly string[]) => {
        const turn = laidOutFor();
        await filesHooks.prepare(
          conversationId,
          turn.pairingId,
          turn.mindId,
          turn.scope,
          undefined,
          turn.allDocuments,
        );
        const files = new Map<string, string>();
        for (const id of documentIds) {
          const file = filesHooks.fileOf?.(conversationId, id);
          if (file) files.set(id, file);
        }
        return files;
      },
    }),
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
): Promise<ConversationFilesPromptOptions & { documentsReadable?: boolean }> {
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
  initial: SentFilesEntry,
) {
  const filesHooks = ctx.conversationFiles;
  let opts: ConversationFilesPromptOptions = {
    libraryDir: filesHooks?.libraryDir(conversationId) ?? undefined,
    filesUnavailable: false,
  };
  let docsReadable = false;
  let activeScopeKey =
    filesHooks?.scopeKey(pairingId, initial.mindId, initial.scope, isAllDocumentsTurn(initial)) ??
    null;
  let ended = false;
  return {
    instructions: () => conversationInstructions(ctx.language?.() ?? null, filesHooks, opts),
    opts: () => opts,
    documentsReadable: () => docsReadable,
    end: () => {
      ended = true;
    },
    sameScope: (entry: SentFilesEntry): boolean =>
      !ended &&
      (!filesHooks ||
        activeScopeKey ===
          filesHooks.scopeKey(pairingId, entry.mindId, entry.scope, isAllDocumentsTurn(entry))),
    async prepare(
      entry: SentFilesEntry,
      target: { filesPrepareFailed?: boolean; documentsReadable?: boolean },
    ) {
      if (!filesHooks) return;
      ended = false;
      const allDocuments = isAllDocumentsTurn(entry);
      activeScopeKey = filesHooks.scopeKey(pairingId, entry.mindId, entry.scope, allDocuments);
      const prepared = await prepareTurnFiles(
        filesHooks,
        conversationId,
        pairingId,
        entry.mindId,
        entry.scope,
        ctx.log,
        allDocuments,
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

/** A request's words as sent where Documents are files: Update the sentence names its file (#4392). */
export function filesRequestWords(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  words: string,
  purpose: NoteRequestPurpose | undefined,
): string {
  const fileOf = filesHooks?.fileOf;
  if (!filesHooks || !fileOf) return words;
  return updateCitationFilesWords(
    words,
    purpose,
    (documentId) => {
      const file = fileOf(conversationId, documentId);
      const found = file ? filesHooks.lookup(conversationId, file) : null;
      return found?.kind === "document" ? found.name : null;
    },
    (documentId) => fileOf(conversationId, documentId),
  );
}

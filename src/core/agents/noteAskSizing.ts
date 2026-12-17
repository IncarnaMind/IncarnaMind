import type { AgentPairing, AskedSentence, NoteFixRequest } from "../api";
import { InvalidInputError } from "../errors";
import type { Database } from "../storage";
import type { AgentNoteFolderParts } from "./access";
import { isSealedCheckClient } from "./clients";
import {
  type ConversationFilesTurnHooks,
  conversationInstructions,
  conversationPrompt,
} from "./conversationFilesReply";
import { filesRequestWords } from "./conversationFilesSession";
import { requestBytesFor } from "./hostResultLimits";
import {
  assertFitsHostRequest,
  type HostRequestContext,
  parseComposedRequest,
  parseSelectionQuote,
} from "./noteAskComposed";
import { formatFixRequest, parseFixRequest, syncFixRequestInDb } from "./noteAskFix";
import type { NoteRequestPurpose } from "./noteAskPurpose";
import { type OwnAiLiveMeeting, withMeetingTemplate } from "./noteRequestPrompt";
import { type NoteSearchScopeReader, resolvePromptScope } from "./noteSearchScope";

export type BoundPairing = Pick<AgentPairing, "id" | "name" | "client">;

/** Creates host-bounded fix formatting and request resolution helpers for `ownAiConversations` (#822). */
export function createNoteRequestSizing(deps: {
  db: Database;
  now(): string;
  agentClient?(pairingId: string): string | null | undefined;
  agentName(pairingId: string): string;
  titleOf(mindId: string): string;
  language?(): string | null;
  allowFixQuote?(pairingId: string, mindId: string, sentence: AskedSentence): boolean;
  conversationFiles?: ConversationFilesTurnHooks;
  noteSearchScope?: NoteSearchScopeReader;
  noteFolderParts?(
    pairingId: string,
    mindId: string,
    startedVersion?: string | null,
    deliveryVerified?: boolean,
  ): AgentNoteFolderParts | null;
  liveMeeting?(mindId: string, withTranscript?: boolean): OwnAiLiveMeeting | null;
  checksWritten?(): boolean;
  noteEmpty?(mindId: string): boolean;
  words(value: unknown, max: number): string;
  maxWords: number;
  maxQuote: number;
}) {
  const checkHostBound = (
    pairing: BoundPairing,
    targetMindId: string,
    text: string,
    quoteText: string,
    caretText: string,
    fixAll = false,
    ctx?: HostRequestContext,
  ): void => {
    const client = deps.agentClient?.(pairing.id) ?? pairing.client;
    if (requestBytesFor(client) === undefined) return;
    const languageName = deps.language?.() ?? null;
    const files = deps.conversationFiles;
    const libraryDir =
      files && ctx?.conversationId
        ? (files.libraryDir(ctx.conversationId) ?? undefined)
        : undefined;
    const filesOpts = files && libraryDir ? { libraryDir } : undefined;
    const instructions = conversationInstructions(languageName, files, filesOpts);
    const meeting = withMeetingTemplate(
      deps.liveMeeting?.(targetMindId, ctx?.isMeetingNotes ?? false) ?? null,
      ctx?.meetingTemplate,
    );
    const checkAsItLands = deps.checksWritten?.() ?? false;
    const empty = deps.noteEmpty?.(targetMindId) ?? false;
    const sealed = isSealedCheckClient(client);
    const noteTitle = deps.titleOf(targetMindId);
    const prompts = ([true, false] as const).map((verified) => {
      const s = resolvePromptScope(deps, pairing.id, targetMindId, {}, verified, !files);
      return conversationPrompt(
        files,
        noteTitle,
        targetMindId,
        text,
        quoteText,
        caretText,
        meeting,
        languageName,
        checkAsItLands,
        s.folderParts,
        empty,
        sealed,
        undefined,
        s.searchScope,
        filesOpts,
      );
    });
    assertFitsHostRequest({
      client,
      agentName: deps.agentName(pairing.id),
      instructions,
      prompts,
      fixAll,
    });
  };

  const fixWordsFor = (
    pairing: BoundPairing,
    targetMindId: string,
    fix: NoteFixRequest,
    ctx?: HostRequestContext,
  ): string => {
    const formatted = formatFixRequest(
      fix,
      (each) => deps.allowFixQuote?.(pairing.id, targetMindId, each) === true,
    );
    checkHostBound(pairing, targetMindId, formatted, "", "", fix.sentences.length > 1, ctx);
    return formatted;
  };

  const syncFixRequest = (
    id: string,
    currentWords: string,
    fix: NoteFixRequest | undefined,
    pairing: BoundPairing,
    targetMindId: string,
    onlyWaiting = false,
    ctx?: HostRequestContext,
  ): string =>
    fix
      ? syncFixRequestInDb(
          deps.db,
          deps.now,
          id,
          currentWords,
          fixWordsFor(pairing, targetMindId, fix, ctx),
          onlyWaiting,
        )
      : currentWords;

  /** A request's words at delivery: its fix's sentences as they are now, and where Documents are files, the file Update the sentence reads (#4392). */
  const syncSentRequest = (
    sent: { turnId: string; words: string; fix?: NoteFixRequest; purpose?: NoteRequestPurpose },
    pairing: BoundPairing,
    targetMindId: string,
    conversationId: string,
  ): string => {
    const fixed = syncFixRequest(sent.turnId, sent.words, sent.fix, pairing, targetMindId);
    const files = filesRequestWords(deps.conversationFiles, conversationId, fixed, sent.purpose);
    return syncFixRequestInDb(deps.db, deps.now, sent.turnId, fixed, files);
  };

  const parseIncoming = (input: {
    fix?: unknown;
    composed?: unknown;
    words: unknown;
    quote?: unknown;
  }) => {
    const fixInput = parseFixRequest(input.fix);
    const composedInput =
      fixInput !== null ? null : parseComposedRequest(input.composed, deps.maxWords);
    const request =
      fixInput !== null
        ? ""
        : composedInput !== null
          ? composedInput.words
          : deps.words(input.words, deps.maxWords);
    if (request === "" && fixInput === null) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const quote =
      composedInput?.quote !== undefined
        ? composedInput.quote
        : input.quote === undefined
          ? ""
          : parseSelectionQuote(input.quote, deps.maxQuote);
    const requestFor = (
      pairing: BoundPairing,
      targetMindId: string,
      quoteText: string,
      caretText: string,
      ctx?: HostRequestContext,
    ): string => {
      if (fixInput) return fixWordsFor(pairing, targetMindId, fixInput, ctx);
      checkHostBound(pairing, targetMindId, request, quoteText, caretText, false, ctx);
      return request;
    };
    return { fixInput, request, quote, requestFor };
  };

  /** Checks a restored "Not sent" request against the host bound it was stored under (#822). */
  const checkRestoredBound = (
    pairingId: string,
    mindId: string,
    conversationId: string,
    text: string,
  ): void => {
    const client = deps.agentClient?.(pairingId) ?? null;
    checkHostBound(
      { id: pairingId, name: deps.agentName(pairingId), client },
      mindId,
      text,
      "",
      "",
      false,
      { conversationId },
    );
  };

  return { checkRestoredBound, fixWordsFor, syncFixRequest, syncSentRequest, parseIncoming };
}

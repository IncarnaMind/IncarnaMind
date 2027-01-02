import type { AgentPairing, NoteComposedRequest, NoteFixRequest, NoteQuoteCheck } from "../api";
import { InvalidInputError } from "../errors";
import type { Database } from "../storage";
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
import { parseFixRequest, syncFixRequestInDb } from "./noteAskFix";
import { parseQuoteCheck } from "./noteAskPayload";
import type { NoteRequestPurpose } from "./noteAskPurpose";
import {
  allowEditedFixQuotes,
  formatGatedFixRequest,
  gateComposedSentence,
  gateEditedRequest,
  type NoteRequestGates,
} from "./noteRequestGates";
import { type OwnAiLiveMeeting, withMeetingTemplate } from "./noteRequestPrompt";
import { type NoteSearchScopeReader, resolvePromptScope } from "./noteSearchScope";
import { hasEarlierTurn } from "./saidEarlier";

export type BoundPairing = Pick<AgentPairing, "id" | "name" | "client">;

/** Creates host-bounded fix formatting and request resolution helpers for `ownAiConversations` (#822). */
export function createNoteRequestSizing(
  deps: NoteRequestGates & {
    db: Database;
    now(): string;
    agentClient?(pairingId: string): string | null | undefined;
    agentName(pairingId: string): string;
    titleOf(mindId: string): string;
    titleForAi?(mindId: string): string;
    authorName?(): string | null;
    allowDocumentQuote?(pairingId: string, mindId: string, documentId: string | undefined): boolean;
    conversationFiles?: ConversationFilesTurnHooks;
    noteSearchScope?: NoteSearchScopeReader;
    liveMeeting?(mindId: string, withTranscript?: boolean): OwnAiLiveMeeting | null;
    checksWritten?(): boolean;
    noteEmpty?(mindId: string): boolean;
    words(value: unknown, max: number): string;
    maxWords: number;
    maxQuote: number;
  },
) {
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
    const files = deps.conversationFiles;
    const libraryDir =
      files && ctx?.conversationId
        ? (files.libraryDir(ctx.conversationId) ?? undefined)
        : undefined;
    const hasUserName = ctx?.isMeetingNotes === true && (deps.authorName?.()?.trim() ?? "") !== "";
    const followUp =
      ctx?.conversationId !== undefined && hasEarlierTurn(deps.db, ctx.conversationId);
    const filesOpts = {
      ...(files && libraryDir ? { libraryDir } : {}),
      ...(hasUserName ? { hasUserName: true } : {}),
      ...(followUp ? { followUp: true } : {}),
    };
    const instructions = conversationInstructions(files, filesOpts);
    const meeting = withMeetingTemplate(
      deps.liveMeeting?.(targetMindId, ctx?.isMeetingNotes ?? false) ?? null,
      ctx?.meetingTemplate,
    );
    const checkAsItLands = deps.checksWritten?.() ?? false;
    const empty = deps.noteEmpty?.(targetMindId) ?? false;
    const sealed = isSealedCheckClient(client);
    const noteTitle = (deps.titleForAi ?? deps.titleOf)(targetMindId);
    const s = resolvePromptScope(deps, pairing.id, targetMindId);
    const prompts = [
      conversationPrompt(
        files,
        noteTitle,
        targetMindId,
        text,
        quoteText,
        caretText,
        meeting,
        checkAsItLands,
        empty,
        sealed,
        undefined,
        s.searchScope,
        filesOpts,
      ),
    ];
    assertFitsHostRequest({
      client,
      agentName: deps.agentName(pairing.id),
      instructions,
      prompts,
      fixAll,
    });
  };

  const refuseDocumentNotShared = (pairing: BoundPairing): never => {
    throw new InvalidInputError({
      key: "error.noteAsk.documentNotShared",
      values: { agent: deps.agentName(pairing.id) },
    });
  };

  const checkQuoteCheck = (
    pairing: BoundPairing,
    targetMindId: string,
    quoteCheck: NoteQuoteCheck | undefined,
  ): void => {
    if (!quoteCheck) return;
    if (quoteCheck.kind === "unverifiable") {
      throw new InvalidInputError({ key: "error.noteAsk.quoteUnverifiable" });
    }
    if (quoteCheck.kind === "document") {
      if (deps.allowDocumentQuote?.(pairing.id, targetMindId, quoteCheck.documentId) !== true) {
        refuseDocumentNotShared(pairing);
      }
      return;
    }
    if (!allowEditedFixQuotes(deps, pairing.id, targetMindId, quoteCheck.sentences))
      refuseDocumentNotShared(pairing);
  };

  const composedWordsFor = (
    pairing: BoundPairing,
    targetMindId: string,
    composed: NoteComposedRequest,
  ): string => {
    const safeComposed = gateComposedSentence(deps, pairing.id, targetMindId, composed);
    const parsed = parseComposedRequest(
      safeComposed,
      Number.POSITIVE_INFINITY,
      (documentId) => deps.allowDocumentQuote?.(pairing.id, targetMindId, documentId) === true,
    );
    if (!parsed) throw new InvalidInputError({ key: "error.agent.askRequest" });
    if (parsed.quoteBlocked) refuseDocumentNotShared(pairing);
    return parsed.words;
  };

  const fixWordsFor = (
    pairing: BoundPairing,
    targetMindId: string,
    fix: NoteFixRequest,
    ctx?: HostRequestContext,
  ): string => {
    const formatted = formatGatedFixRequest(deps, pairing.id, targetMindId, fix);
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

  const formatOrCheckTurn = (
    pairing: BoundPairing,
    targetMindId: string,
    wordsText: string,
    fix: NoteFixRequest | undefined,
    ctx?: HostRequestContext,
    quoteText = "",
    caretText = "",
    composed?: NoteComposedRequest,
    quoteCheck?: NoteQuoteCheck,
  ): string => {
    checkQuoteCheck(pairing, targetMindId, quoteCheck);
    if (fix) return fixWordsFor(pairing, targetMindId, fix, ctx);
    const resolvedWords = composed
      ? composedWordsFor(pairing, targetMindId, composed)
      : gateEditedRequest(deps, pairing.id, targetMindId, wordsText, quoteCheck);
    checkHostBound(pairing, targetMindId, resolvedWords, quoteText, caretText, false, ctx);
    return resolvedWords;
  };

  /**
   * A request's words at delivery: checked and formatted as `formatOrCheckTurn` does, and where
   * Documents are files, the file Update the sentence reads (#4392, #822).
   */
  const syncSentRequest = (
    sent: {
      turnId: string;
      words: string;
      fix?: NoteFixRequest;
      composed?: NoteComposedRequest;
      quoteCheck?: NoteQuoteCheck;
      purpose?: NoteRequestPurpose;
    },
    pairing: BoundPairing,
    targetMindId: string,
    conversationId: string,
    ctx?: HostRequestContext,
    quoteText = "",
    caretText = "",
  ): string => {
    const formatted = sent.fix
      ? fixWordsFor(pairing, targetMindId, sent.fix, ctx)
      : formatOrCheckTurn(
          pairing,
          targetMindId,
          sent.words,
          undefined,
          ctx,
          quoteText,
          caretText,
          sent.composed,
          sent.quoteCheck,
        );
    const files = filesRequestWords(
      deps.conversationFiles,
      conversationId,
      formatted,
      sent.purpose,
    );
    return syncFixRequestInDb(deps.db, deps.now, sent.turnId, sent.words, files);
  };

  const parseIncoming = (input: {
    fix?: unknown;
    composed?: unknown;
    quoteCheck?: unknown;
    words: unknown;
    quote?: unknown;
  }) => {
    const fixInput = parseFixRequest(input.fix);
    const composedParsed =
      fixInput !== null ? null : parseComposedRequest(input.composed, deps.maxWords);
    const composedInput = composedParsed?.composed ?? null;
    const quoteCheckInput = parseQuoteCheck(input.quoteCheck);
    const request =
      fixInput !== null
        ? ""
        : composedParsed !== null
          ? composedParsed.words
          : deps.words(input.words, deps.maxWords);
    if (request === "" && fixInput === null) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    const quote =
      composedParsed?.quote !== undefined
        ? composedParsed.quote
        : input.quote === undefined
          ? ""
          : parseSelectionQuote(input.quote, deps.maxQuote);
    const requestFor = (
      pairing: BoundPairing,
      targetMindId: string,
      quoteText: string,
      caretText: string,
      ctx?: HostRequestContext,
      extraQuoteCheck?: NoteQuoteCheck,
    ): string => {
      checkQuoteCheck(pairing, targetMindId, quoteCheckInput ?? extraQuoteCheck);
      if (fixInput) return fixWordsFor(pairing, targetMindId, fixInput, ctx);
      const resolved = composedInput
        ? composedWordsFor(pairing, targetMindId, composedInput)
        : gateEditedRequest(
            deps,
            pairing.id,
            targetMindId,
            request,
            quoteCheckInput ?? extraQuoteCheck,
          );
      checkHostBound(pairing, targetMindId, resolved, quoteText, caretText, false, ctx);
      return resolved;
    };
    return { fixInput, composedInput, quoteCheckInput, request, quote, requestFor };
  };

  return {
    fixWordsFor,
    formatOrCheckTurn,
    syncFixRequest,
    syncSentRequest,
    parseIncoming,
  };
}

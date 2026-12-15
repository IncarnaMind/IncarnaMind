import { updateCitationRequestWords, webSearchRequestWords } from "../../shared/fixRequest";
import { translate } from "../../shared/i18n";
import type { AgentPairing, AskedSentence, NoteComposedRequest, NoteFixRequest } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Language } from "../language";
import type { Database } from "../storage";
import { formatAcpFirstPrompt } from "./acpFirstPrompt";
import { requestBytesFor } from "./hostResultLimits";
import { formatFixRequest, parseFixRequest, syncFixRequestInDb } from "./noteAskFix";
import { instructionsOf, promptOf } from "./noteRequestPrompt";

export type { NoteComposedRequest };

const SELECTION_ACTIONS = ["explain", "improve", "shorten", "translate"] as const;
const utf8 = new TextEncoder();

const parseLanguage = (value: unknown): Language => {
  if (value === "en" || value === "zh-CN") return value;
  throw new InvalidInputError({ key: "error.agent.askRequest" });
};

const nonEmptyString = (value: unknown): string => {
  if (typeof value !== "string" || value.trim() === "") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  return value.trim();
};

/**
 * Parses and formats an app-composed Note request. Only the User's own typed text inside a
 * follow-up (`card-followup.request`) is checked against `maxTypedWords`; app-composed parts stay
 * whole (#822).
 */
export function parseComposedRequest(
  value: unknown,
  maxTypedWords: number,
): { words: string; quote?: string } | null {
  if (value === undefined) return null;
  if (!isRecord(value) || typeof value.kind !== "string") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  switch (value.kind) {
    case "web-search": {
      const language = parseLanguage(value.language);
      const sentence = nonEmptyString(value.sentence);
      return { words: webSearchRequestWords(sentence, language) };
    }
    case "update-citation": {
      const language = parseLanguage(value.language);
      const sentence = nonEmptyString(value.sentence);
      const documentName = nonEmptyString(value.documentName);
      if (value.newQuote !== null && typeof value.newQuote !== "string") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      return {
        words: updateCitationRequestWords(
          { sentence, documentName, newQuote: value.newQuote },
          language,
        ),
      };
    }
    case "meeting-notes": {
      const language = parseLanguage(value.language);
      if (typeof value.memo !== "boolean") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      if (value.memo) {
        return { words: translate(language, "meetings.memo.writeNotesRequest") };
      }
      if (value.templateTitle !== undefined && typeof value.templateTitle !== "string") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const template = value.templateTitle?.trim() ?? "";
      return {
        words:
          template !== ""
            ? translate(language, "meetings.foot.writeNotesRequestWithTemplate", { template })
            : translate(language, "meetings.foot.writeNotesRequest"),
      };
    }
    case "card-followup": {
      const language = parseLanguage(value.language);
      if (typeof value.change !== "string" || typeof value.request !== "string") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const typed = value.request.trim();
      if (typed === "") throw new InvalidInputError({ key: "error.agent.askRequest" });
      if (typed.length > maxTypedWords) {
        throw new InvalidInputError({
          key: "error.noteAsk.tooLong",
          values: { max: maxTypedWords },
        });
      }
      return {
        words: translate(language, "proposal.followup.prompt", {
          change: value.change,
          request: typed,
        }),
        quote: value.change.trim() || typed,
      };
    }
    case "selection": {
      const interfaceLanguage = parseLanguage(value.interfaceLanguage);
      const action = SELECTION_ACTIONS.find((each) => each === value.action);
      if (!action) throw new InvalidInputError({ key: "error.agent.askRequest" });
      if (action === "translate") {
        const target = nonEmptyString(value.language);
        return {
          words: translate(interfaceLanguage, "noteAsk.action.translate", { language: target }),
        };
      }
      return {
        words: translate(interfaceLanguage, `noteAsk.action.${action}` as "noteAsk.action.explain"),
      };
    }
    default:
      throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
}

/**
 * Ensures the request fits inside what the connected AI program takes whole (`requestBytesFor`),
 * refusing before sending with plain words rather than cutting the request (#822).
 */
export function assertFitsHostRequest(params: {
  client: string | null | undefined;
  agentName: string;
  mindId: string;
  noteTitle: string;
  request: string;
  quote: string;
  caret: string;
  languageName: string | null;
  fixAll?: boolean;
}): void {
  const most = requestBytesFor(params.client);
  if (most === undefined) return;
  const instructions = instructionsOf(params.languageName);
  const prompt = promptOf(
    params.noteTitle,
    params.mindId,
    params.request,
    params.quote,
    params.caret,
    null,
    params.languageName,
    false,
    null,
    false,
    false,
  );
  const bytes = utf8.encode(formatAcpFirstPrompt(instructions, prompt)).length;
  if (bytes >= most) {
    throw new InvalidInputError({
      key: params.fixAll
        ? "error.noteAsk.fixAllTooMuchForProgram"
        : "error.noteAsk.tooMuchForProgram",
      values: { agent: params.agentName },
    });
  }
}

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
  ): void => {
    assertFitsHostRequest({
      client: deps.agentClient?.(pairing.id) ?? pairing.client,
      agentName: deps.agentName(pairing.id),
      mindId: targetMindId,
      noteTitle: deps.titleOf(targetMindId),
      request: text,
      quote: quoteText,
      caret: caretText,
      languageName: deps.language?.() ?? null,
      fixAll,
    });
  };

  const fixWordsFor = (
    pairing: BoundPairing,
    targetMindId: string,
    fix: NoteFixRequest,
  ): string => {
    const formatted = formatFixRequest(
      fix,
      (each) => deps.allowFixQuote?.(pairing.id, targetMindId, each) === true,
    );
    checkHostBound(pairing, targetMindId, formatted, "", "", fix.sentences.length > 1);
    return formatted;
  };

  const syncFixRequest = (
    id: string,
    currentWords: string,
    fix: NoteFixRequest | undefined,
    pairing: BoundPairing,
    targetMindId: string,
    onlyWaiting = false,
  ): string =>
    fix
      ? syncFixRequestInDb(
          deps.db,
          deps.now,
          id,
          currentWords,
          fixWordsFor(pairing, targetMindId, fix),
          onlyWaiting,
        )
      : currentWords;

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
          : deps.words(input.quote, deps.maxQuote);
    const requestFor = (
      pairing: BoundPairing,
      targetMindId: string,
      quoteText: string,
      caretText: string,
    ): string => {
      if (fixInput) return fixWordsFor(pairing, targetMindId, fixInput);
      checkHostBound(pairing, targetMindId, request, quoteText, caretText);
      return request;
    };
    return { fixInput, request, quote, requestFor };
  };

  return { fixWordsFor, syncFixRequest, parseIncoming };
}

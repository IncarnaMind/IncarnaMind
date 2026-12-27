import { updateCitationRequestWords, webSearchRequestWords } from "../../shared/fixRequest";
import { translate } from "../../shared/i18n";
import type { NoteComposedRequest } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Language } from "../language";
import { formatAcpFirstPrompt } from "./acpFirstPrompt";
import { requestBytesFor } from "./hostResultLimits";
import type { OwnAiLiveMeeting } from "./noteRequestPrompt";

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
 * whole (#822). Document quotes on `update-citation` are included only when `documentId` is given
 * and `allowDocumentQuote` approves it; otherwise `quoteBlocked` is set and `words` omits the quote.
 */
export function parseComposedRequest(
  value: unknown,
  maxTypedWords: number,
  allowDocumentQuote?: (documentId: string | undefined) => boolean,
): {
  words: string;
  quote?: string;
  quoteBlocked?: true;
  composed: NoteComposedRequest;
} | null {
  if (value === undefined) return null;
  if (!isRecord(value) || typeof value.kind !== "string") {
    throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
  switch (value.kind) {
    case "web-search": {
      const language = parseLanguage(value.language);
      const sentence = nonEmptyString(value.sentence);
      return {
        words: webSearchRequestWords(sentence, language),
        composed: { kind: "web-search", sentence, language },
      };
    }
    case "update-citation": {
      const language = parseLanguage(value.language);
      const sentence = nonEmptyString(value.sentence);
      const documentId =
        value.documentId !== undefined ? nonEmptyString(value.documentId) : undefined;
      const documentName = nonEmptyString(value.documentName);
      if (value.newQuote !== null && typeof value.newQuote !== "string") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const hasQuote = (value.newQuote?.trim() ?? "") !== "";
      const documentBlocked =
        allowDocumentQuote !== undefined &&
        (documentId === undefined || !allowDocumentQuote(documentId));
      const quoteAllowed =
        !hasQuote || (documentId !== undefined && allowDocumentQuote?.(documentId) === true);
      return {
        words: updateCitationRequestWords(
          { sentence, documentName, newQuote: quoteAllowed ? value.newQuote : null },
          language,
        ),
        ...((documentBlocked || (hasQuote && !quoteAllowed)) && { quoteBlocked: true as const }),
        composed: {
          kind: "update-citation",
          sentence,
          ...(documentId !== undefined && { documentId }),
          documentName,
          newQuote: value.newQuote,
          language,
        },
      };
    }
    case "meeting-notes": {
      const language = parseLanguage(value.language);
      if (typeof value.memo !== "boolean") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      if (value.memo) {
        return {
          words: translate(language, "meetings.memo.writeNotesRequest"),
          composed: { kind: "meeting-notes", memo: true, language },
        };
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
        composed: {
          kind: "meeting-notes",
          memo: false,
          ...(template !== "" && { templateTitle: template }),
          language,
        },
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
          values: { max: new Intl.NumberFormat("en").format(maxTypedWords) },
        });
      }
      return {
        words: translate(language, "proposal.followup.prompt", {
          change: value.change,
          request: typed,
        }),
        quote: value.change.trim() || typed,
        composed: { kind: "card-followup", change: value.change, request: typed, language },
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
          composed: {
            kind: "selection",
            action: "translate",
            language: target,
            interfaceLanguage,
          },
        };
      }
      return {
        words: translate(interfaceLanguage, `noteAsk.action.${action}` as "noteAsk.action.explain"),
        composed: { kind: "selection", action, interfaceLanguage },
      };
    }
    default:
      throw new InvalidInputError({ key: "error.agent.askRequest" });
  }
}

export const parseSelectionQuote = (value: unknown, max: number): string => {
  if (typeof value !== "string") throw new InvalidInputError({ key: "error.agent.askRequest" });
  const trimmed = value.trim();
  if (trimmed.length > max) throw new InvalidInputError({ key: "error.agent.selectionTooLong" });
  return trimmed;
};

export interface HostRequestContext {
  readonly isMeetingNotes?: boolean;
  readonly meetingTemplate?: OwnAiLiveMeeting["template"];
  readonly conversationId?: string;
}

/**
 * Ensures the full outgoing request (including folder, scope, meeting, and conversation-files
 * parts) fits inside what the connected AI program takes whole (`requestBytesFor`), refusing
 * before sending with plain words rather than cutting (#822).
 */
export function assertFitsHostRequest(params: {
  client: string | null | undefined;
  agentName: string;
  instructions: string;
  prompts: readonly string[];
  fixAll?: boolean;
}): void {
  const most = requestBytesFor(params.client);
  if (most === undefined) return;
  for (const prompt of params.prompts) {
    if (utf8.encode(formatAcpFirstPrompt(params.instructions, prompt)).length >= most) {
      throw new InvalidInputError({
        key: params.fixAll
          ? "error.noteAsk.fixAllTooMuchForProgram"
          : "error.noteAsk.tooMuchForProgram",
        values: { agent: params.agentName },
      });
    }
  }
}

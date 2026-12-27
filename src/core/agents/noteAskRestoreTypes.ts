import type {
  AgentClientId,
  AskedSentence,
  NoteFixRequest,
  NoteRequestPurpose,
  NoteReviseProposal,
  NoteTurnLimit,
  NoteTurnProblem,
} from "../api";
import type { Language } from "../language";

/**
 * App-composed Note conversation requests carried as structured data so the core builds the words
 * whole instead of measuring app-written framing against the User's typed-text limit (#822).
 */
export type NoteComposedRequest =
  | {
      kind: "web-search";
      sentence: string;
      language: Language;
    }
  | {
      kind: "update-citation";
      sentence: string;
      documentId?: string;
      documentName: string;
      newQuote: string | null;
      language: Language;
    }
  | {
      kind: "meeting-notes";
      memo: boolean;
      templateTitle?: string;
      language: Language;
    }
  | {
      kind: "card-followup";
      change: string;
      request: string;
      language: Language;
    }
  | {
      kind: "selection";
      action: "explain" | "improve" | "shorten" | "translate";
      language?: string;
      interfaceLanguage: Language;
    };

/**
 * Quote-gating record carried when a turn's structured Fix or composed payload is no longer
 * present (edited while held, damaged payload, or pre-193 quoted text), so resending never sends
 * Document quotes without checking live sharing (#822).
 */
export type NoteQuoteCheck =
  | { kind: "fix"; sentences: AskedSentence[] }
  | { kind: "document"; documentId?: string; sentences?: AskedSentence[] }
  | { kind: "unverifiable" };

/** Structured Fix or composed request data stored on a turn so Not sent requests resend whole (#822). */
export interface NoteTurnRequestPayload {
  fix?: NoteFixRequest;
  composed?: NoteComposedRequest;
  fixAsk?: true;
  reviseProposal?: NoteReviseProposal;
  quoteCheck?: NoteQuoteCheck;
}

/** Whole request snapshot restored onto a discarded Not sent turn on Undo (#3815, #822). */
export interface NoteTurnRestoreInput {
  request: string;
  quote?: string;
  purpose?: NoteRequestPurpose;
  payload?: NoteTurnRequestPayload;
  mindTitle?: string;
  problem?: NoteTurnProblem | null;
  agent?: string;
  client?: AgentClientId;
  limit?: NoteTurnLimit;
  versions?: { found: string; lowest: string };
}

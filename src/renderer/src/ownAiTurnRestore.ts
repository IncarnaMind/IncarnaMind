import {
  MAX_ASKED_SENTENCES,
  type NoteComposedRequest,
  type NoteFixRequest,
  type NoteQuoteCheck,
  type NoteRequestPurpose,
  type NoteReviseProposal,
  type NoteSelectionBlock,
  type NoteTurn,
  type NoteTurnProblem,
  type NoteTurnRequestPayload,
  type NoteTurnRestoreInput,
} from "../../core/api";

/** What the User asked, and what it was about: the words selected, if any. */
export interface NoteAsked {
  words: string;
  quote: string;
  selection: NoteSelectionBlock[] | null;
  /** With nothing selected, the opening words of the paragraph the cursor is in; "" for none. */
  caret?: string;
  /** True when the request came from "Ask your AI to fix" on a check result (#4048). */
  fixAsk?: true;
  /** Structured fix request gated in the core against the actual pairing's reach and walls (#4059). */
  fix?: NoteFixRequest;
  /** Structured app-composed request built whole in the core (#822). */
  composed?: NoteComposedRequest;
  /** Waiting proposal being revised from its Change Card (#3655). */
  reviseProposal?: NoteReviseProposal;
  /** Quote-gating record kept after editing a held Fix or reading a damaged/legacy row (#822). */
  quoteCheck?: NoteQuoteCheck;
  /** Explicit purpose carried from the control that sent the request (#4267). */
  purpose?: NoteRequestPurpose;
}

/** Fields stored on a `NoteTurn` that describe how its request was asked (#4267, #822). */
export type StoredTurnAsk = Pick<
  NoteTurn,
  "request" | "quote" | "purpose" | "fix" | "composed" | "fixAsk" | "reviseProposal" | "quoteCheck"
>;

/** Whether Ask again / Send again is offered on a stored turn (whole-Note requests and card follow-ups). */
export const canReaskTurn = (turn: Pick<NoteTurn, "quote" | "composed">): boolean =>
  turn.quote === "" || turn.composed?.kind === "card-followup";

/** True when a request or stored turn holds plain whole-Note words typed by the User. */
export const isPlainWholeNoteAsk = (
  ask: Pick<
    StoredTurnAsk,
    "quote" | "fix" | "composed" | "fixAsk" | "reviseProposal" | "quoteCheck" | "purpose"
  >,
): boolean =>
  ask.quote === "" &&
  !ask.fix &&
  !ask.composed &&
  !ask.fixAsk &&
  !ask.reviseProposal &&
  !ask.quoteCheck &&
  !ask.purpose;

export interface RestoredDraft {
  turnId: string;
  words: string;
  conversationId?: string | null;
  unsent?: true;
}

/** Builds a restored-draft record for a plain whole-Note preflight problem, or null. */
export function unsentDraftToRemember(
  start: { turnId?: string; problem: NoteTurnProblem },
  conversationId: string | null,
  asked: NoteAsked,
  hasQueuedOrTyped: boolean,
): RestoredDraft | null {
  if (
    hasQueuedOrTyped ||
    start.turnId === undefined ||
    isUnsentRowProblem(start.problem) ||
    !isPlainWholeNoteAsk(asked) ||
    asked.words.trim() === ""
  ) {
    return null;
  }
  return { turnId: start.turnId, conversationId, words: asked.words, unsent: true };
}

/**
 * Rebuilds a `NoteAsked` from a stored turn, keeping every stored ask field (`request`, `quote`,
 * `purpose`, `fix`, `composed`, `fixAsk`, `reviseProposal`, `quoteCheck`). Turns asked about
 * selected words keep only the quote, not where they sit in the Note, so they return `null`
 * unless `allowQuoted` is set: `"clear"` for not-sent Send, or `"keep"` for `OtherNoteActivityLine`.
 */
export function askedFromTurn(
  turn: StoredTurnAsk | null | undefined,
  options?: { allowQuoted?: "clear" | "keep" },
): NoteAsked | null {
  if (!turn || turn.request === "") return null;
  if (!options?.allowQuoted && !canReaskTurn(turn)) return null;
  return {
    words: turn.request,
    quote: options?.allowQuoted === "keep" ? turn.quote : "",
    selection: null,
    ...(turn.purpose && { purpose: turn.purpose }),
    ...turnRequestPayload(turn),
  };
}

/** Builds the app-link fallback payload for `askAgainInNote`, or null when quotes cannot be verified. */
export function linkFallbackForAsked(asked: NoteAsked): {
  ask: { kind: "fix"; sentences: NoteFixRequest["sentences"] } | { kind: "question"; text: string };
  opts: { documentId?: string; reportNone: true };
} | null {
  if (asked.quoteCheck) return null;
  const unverifiedUpdateQuote =
    asked.composed?.kind === "update-citation" &&
    (asked.composed.newQuote?.trim() ?? "") !== "" &&
    !asked.composed.documentId;
  if (unverifiedUpdateQuote) return null;
  return {
    ask: asked.fix
      ? { kind: "fix" as const, sentences: asked.fix.sentences.slice(0, MAX_ASKED_SENTENCES) }
      : { kind: "question" as const, text: asked.words },
    opts: {
      ...(asked.composed?.kind === "update-citation" &&
        asked.composed.documentId && { documentId: asked.composed.documentId }),
      reportNone: true,
    },
  };
}

/** Whether an unsent turn's problem renders inline on its own conversation row (#822). */
export const isUnsentRowProblem = (problem: NoteTurnProblem | null | undefined): boolean =>
  problem === "too-much-for-program" ||
  problem === "fix-too-much-for-program" ||
  problem === "document-not-shared" ||
  problem === "quote-unverifiable";

/** Latest unsent turn with a problem that belongs on the input pill (excludes open-column row problems). */
export function storedPreflightTurnOf(
  turns: readonly NoteTurn[] | null | undefined,
  storedRanAt: number,
  shownOpen: boolean,
): NoteTurn | undefined {
  return turns
    ?.slice(storedRanAt + 1)
    .filter(
      (each) =>
        each.outcome === "unsent" &&
        each.problem !== null &&
        (!shownOpen || !isUnsentRowProblem(each.problem)),
    )
    .at(-1);
}

/** Extracts the structured request payload stored on a turn so Undo restores it (#822). */
export function turnRequestPayload(
  turn: Partial<NoteTurnRequestPayload>,
): NoteTurnRequestPayload | undefined {
  if (!turn.fix && !turn.composed && !turn.fixAsk && !turn.reviseProposal && !turn.quoteCheck)
    return undefined;
  return {
    ...(turn.fix && { fix: turn.fix }),
    ...(turn.composed && { composed: turn.composed }),
    ...(turn.fixAsk && { fixAsk: true }),
    ...(turn.reviseProposal && { reviseProposal: turn.reviseProposal }),
    ...(turn.quoteCheck && { quoteCheck: turn.quoteCheck }),
  };
}

/** Snapshot of every Not sent turn field kept in the window so Undo restores the whole row (#822). */
export type DiscardableNoteTurn = Pick<NoteTurn, "id" | "request"> &
  Partial<
    Pick<
      NoteTurn,
      | "quote"
      | "purpose"
      | "fix"
      | "composed"
      | "fixAsk"
      | "reviseProposal"
      | "quoteCheck"
      | "mindTitle"
      | "problem"
      | "agent"
      | "client"
      | "limit"
      | "versions"
    >
  >;

export function turnRestoreInput(turn: Omit<DiscardableNoteTurn, "id">): NoteTurnRestoreInput {
  const payload = turnRequestPayload(turn);
  return {
    request: turn.request,
    ...(turn.quote !== undefined && turn.quote !== "" && { quote: turn.quote }),
    ...(turn.purpose !== undefined && { purpose: turn.purpose }),
    ...(payload !== undefined && { payload }),
    ...(turn.mindTitle !== undefined && turn.mindTitle !== "" && { mindTitle: turn.mindTitle }),
    ...(turn.problem !== undefined && turn.problem !== null && { problem: turn.problem }),
    ...(turn.agent !== undefined && turn.agent !== "" && { agent: turn.agent }),
    ...(turn.client !== undefined && { client: turn.client }),
    ...(turn.limit !== undefined && { limit: turn.limit }),
    ...(turn.versions !== undefined && { versions: turn.versions }),
  };
}

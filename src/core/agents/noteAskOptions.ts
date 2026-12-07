/**
 * Offered permission answers passed verbatim from an ACP program to a Note's approval card (#4049).
 */
import type { NoteAction, NoteSuggested } from "../api";

export type NoteAskOptionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

export interface NoteAskOption {
  /** Exact ACP `optionId` returned to the program when chosen. */
  id: string;
  /** Program's own label, or `""` when the card should show the localized label for `kind`. */
  label: string;
  kind: NoteAskOptionKind;
  /** Optional short warning sent by the program with a lasting option (e.g. Antigravity `_meta`). */
  warning?: string;
}

export const NOTE_OPTION_PREFIX = "option:";

export type NoteOptionAnswer = `${typeof NOTE_OPTION_PREFIX}${string}`;

export type NoteRecordedAnswer = "deny" | "once" | "suggested" | "request";

export type NoteAnswer = NoteRecordedAnswer | NoteOptionAnswer;

/** How a step of the AI's own went with its question: as answered, or ended before it was. */
export type NoteAnswered = NoteRecordedAnswer | "stopped" | "closed" | "refused";

/** What the User's own AI asks before it does something with a tool of its own (#3653). */
export interface NoteQuestion {
  id: string;
  action: NoteAction;
  /** Answers in card order (`"deny"`, `"suggested"`, `"request"`, `"once"`, or ACP `option:<id>`). */
  answers: NoteAnswer[];
  /** Offered ACP options in the program's order, when the program offers its own buttons (#4049). */
  options?: NoteAskOption[];
  /** The answers its own question suggests, all applied by "suggested". */
  suggested: NoteSuggested[];
  /** What "request" allows until the request ends; empty where it isn't offered. */
  forRequest: NoteSuggested[];
}

export const isNoteOptionAnswer = (value: unknown): value is NoteOptionAnswer =>
  typeof value === "string" &&
  value.startsWith(NOTE_OPTION_PREFIX) &&
  value.length > NOTE_OPTION_PREFIX.length;

export const isValidNoteAnswer = (value: unknown): value is NoteRecordedAnswer | NoteOptionAnswer =>
  value === "deny" ||
  value === "once" ||
  value === "suggested" ||
  value === "request" ||
  isNoteOptionAnswer(value);

export const isValidNoteAnswerInput = (
  conversationId: unknown,
  questionId: unknown,
  answer: unknown,
): boolean =>
  typeof conversationId === "string" && typeof questionId === "string" && isValidNoteAnswer(answer);

export const optionAnswerId = (answer: NoteOptionAnswer): string =>
  answer.slice(NOTE_OPTION_PREFIX.length);

export const optionAnswerOf = (optionId: string): NoteOptionAnswer =>
  `${NOTE_OPTION_PREFIX}${optionId}`;

export const isAllowOptionKind = (kind: NoteAskOptionKind): boolean =>
  kind === "allow_once" || kind === "allow_always";

export const isRejectOptionKind = (kind: NoteAskOptionKind): boolean =>
  kind === "reject_once" || kind === "reject_always";

export const isLastingOptionKind = (kind: NoteAskOptionKind): boolean =>
  kind === "allow_always" || kind === "reject_always";

/** Maps a Note answer (including an offered ACP `option:<id>`) to its persisted step outcome. */
export function recordedNoteAnswer(
  answer: NoteRecordedAnswer | NoteOptionAnswer,
  options?: readonly NoteAskOption[],
): NoteRecordedAnswer {
  if (!isNoteOptionAnswer(answer)) return answer;
  const id = optionAnswerId(answer);
  const found = options?.find((each) => each.id === id);
  if (!found) return "deny";
  if (found.kind === "allow_once") return "once";
  if (found.kind === "allow_always") return "suggested";
  return "deny";
}

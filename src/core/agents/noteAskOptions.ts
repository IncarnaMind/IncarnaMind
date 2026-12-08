/**
 * Offered permission answers passed verbatim from an ACP program to a Note's approval card (#4049).
 */
import type { NoteAction, NoteSuggested } from "../api";

export type NoteAskOptionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

export type NoteAskOptionScope =
  | "goose-command"
  | "goose-command-deny"
  | "goose-edit"
  | "goose-edit-deny"
  | "goose-file"
  | "goose-file-deny"
  | "goose-tool"
  | "goose-tool-deny"
  | "opencode-file"
  | "opencode-command"
  | "opencode-action"
  | "kimi-command"
  | "kimi-path"
  | "kimi-action"
  | "qwen-project-command"
  | "qwen-project-command-once"
  | "qwen-project-web"
  | "qwen-project"
  | "qwen-user-command"
  | "qwen-user-web"
  | "qwen-user"
  | "qwen-session-file"
  | "gemini-saved-command"
  | "gemini-saved-file"
  | "gemini-saved-tool"
  | "gemini-session-command"
  | "gemini-session-file"
  | "gemini-session-server"
  | "gemini-session-tool"
  | "copilot-file"
  | "copilot-command"
  | "copilot-path"
  | "copilot-tool"
  | "copilot-web"
  | "copilot-extension"
  | "copilot-action"
  | "session-memory"
  | "program-settings";

export interface NoteAskOption {
  /** Exact ACP `optionId` returned to the program when chosen. */
  id: string;
  /** Program's own label, or `""` when the card should show the localized label for `kind`. */
  label: string;
  kind: NoteAskOptionKind;
  /** Plain-words measured scope shown under a lasting option (#4049). */
  scope?: NoteAskOptionScope;
  /** Optional short warning sent by the program with an option (e.g. Antigravity `_meta`). */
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

const PLAIN_ALLOW_ONCE_IDS = new Set([
  "proceed_once",
  "allow_once",
  "allow",
  "once",
  "approve_once",
]);

/** True when an `allow_once` option also changes the program's mode (e.g. Qwen's switch-to-default). */
export function isModeSwitchAllowOption(option: {
  id: string;
  label?: string;
  name?: string;
}): boolean {
  const id = option.id.toLowerCase();
  if (id.includes("switch_to_") || id.includes("switch_mode") || id.includes("_switch_")) {
    return true;
  }
  const label = (option.label ?? option.name ?? "").toLowerCase();
  return /\bswitch\b.*\bmode\b/.test(label);
}

/**
 * Picks the plain `allow_once` option when a program offers more than one (e.g. Qwen's plain
 * `proceed_once` beside `proceed_once_and_switch_to_default`). Returns `undefined` when no plain
 * `allow_once` option is offered.
 */
export function plainAllowOnceOption<
  T extends { id: string; kind: string; label?: string; name?: string },
>(options: readonly T[]): T | undefined {
  const plain = options.filter(
    (each) => each.kind === "allow_once" && each.id.trim() !== "" && !isModeSwitchAllowOption(each),
  );
  if (plain.length === 0) return undefined;
  return plain.find((each) => PLAIN_ALLOW_ONCE_IDS.has(each.id.toLowerCase())) ?? plain[0];
}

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

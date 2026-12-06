import type { CheckItemState, ConversationAnswer, ConversationMessage, Mind } from "../../core/api";
import { answerBlocks, hasText } from "../../shared/answerBlocks";
import type { NoteHealth } from "./editor/healthCounts";
import type { NoteState } from "./noteState";

export interface HomeAnswer {
  id: string;
  conversationId: string;
  updatedAt: string;
}

export interface HomeNote {
  mind: Mind;
  health: NoteHealth;
  /** The shared reading's state: readiness is the badge's, not a count of Home's own. */
  state?: NoteState | null;
  busy?: boolean;
  problem?: boolean;
}

/** A file handed over to be checked, its check kept with it (#4170). */
export interface HomeFile {
  documentId: string;
  name: string;
  /** When it was handed over or last checked, ISO 8601 UTC. */
  at: string;
  state: CheckItemState;
}

export interface HomeSavedWord {
  mindId: string;
  path: string;
  at: number;
}

export type HomeNextStep =
  | { kind: "add" | "ask" }
  | { kind: "write"; answer: HomeAnswer }
  | { kind: "check" | "look" | "export"; note: HomeNote; count: number }
  | { kind: "check" | "look"; file: HomeFile; count: number }
  | { kind: "exported"; saved: HomeSavedWord };

export const isExampleAnswer = (
  answer: Pick<ConversationAnswer, "id" | "steps">,
  examples: ReadonlySet<string>,
): boolean => answer.steps?.example === true || examples.has(answer.id);

export const ownAnswer = (
  answer: Pick<ConversationAnswer, "id" | "status" | "steps">,
  examples: ReadonlySet<string>,
): boolean => answer.status === "done" && !isExampleAnswer(answer, examples);

/**
 * The Answer Home may offer to write: the User's newest own one with text that no note holds, in
 * the conversation the assistant shows. None while the assistant is folded, or while a newer
 * Answer is on its way, when "the Answer" would mean an older one. Home never writes an Answer the
 * User can't read first (#2291), such as one from before a relaunch, which opens on a new chat.
 */
export function shownAnswer(
  messages: readonly ConversationMessage[],
  {
    folded,
    onItsWay,
    examples,
    filed,
  }: {
    folded: boolean;
    onItsWay: boolean;
    examples: ReadonlySet<string>;
    filed: ReadonlySet<string>;
  },
): HomeAnswer | null {
  if (folded || onItsWay) return null;
  const answers = messages.filter(
    (each): each is ConversationAnswer =>
      each.kind === "answer" && ownAnswer(each, examples) && !filed.has(each.id),
  );
  // Newest first, so the text of only the one offered is read, not every Answer on each token.
  answers.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const answer = answers.find((each) => hasText(answerBlocks(each)));
  return answer
    ? { id: answer.id, conversationId: answer.conversationId, updatedAt: answer.updatedAt }
    : null;
}

/**
 * The one step Home offers, from the newer of the User's latest unfiled Answer and their most
 * recently updated note. After the first export of a note of their own, only the note's check
 * states show, and an export this session stands in until it is opened.
 */
/** A handed-over file's step: Check it, or look at what its check found; none while it runs. */
function fileStepOf(file: HomeFile): HomeNextStep | null {
  const { state } = file;
  if (state.kind === "not-checked") return { kind: "check", file, count: 0 };
  if (state.kind === "checked" && state.look > 0) return { kind: "look", file, count: state.look };
  return null;
}

export function chooseHomeNextStep({
  hasDocuments,
  answers,
  note,
  file = null,
  exported,
  saved,
}: {
  hasDocuments: boolean;
  answers: readonly HomeAnswer[];
  note: HomeNote | null;
  /** The file the User's AI handed over last, when there is one. */
  file?: HomeFile | null;
  exported: boolean;
  saved: HomeSavedWord | null;
}): HomeNextStep | null {
  if (saved) return { kind: "exported", saved };
  const fileStep = file && fileStepOf(file);
  if (!exported) {
    const answer = answers.reduce<HomeAnswer | null>(
      (latest, each) => (!latest || each.updatedAt > latest.updatedAt ? each : latest),
      null,
    );
    if (
      answer &&
      (!note || answer.updatedAt > note.mind.updatedAt) &&
      (!fileStep || !file || answer.updatedAt > file.at)
    ) {
      return { kind: "write", answer };
    }
  }
  if (fileStep && file && (!note || file.at > note.mind.updatedAt)) return fileStep;
  if (!exported && !note) return { kind: hasDocuments ? "ask" : "add" };
  if (!note) return null;
  // A run in flight, or one that gave no marks, has its own line in the note: Home would say it twice.
  if (note.busy || note.problem) return null;
  // Readiness is the shared state's: an unread file in a narrowed check's own scope keeps the
  // note amber even with every claim checked. Without that state, never call the note ready.
  if (note.state === undefined) return { kind: "look", note, count: 0 };
  if (note.state === null) return null;
  if (note.state.kind === "needs-look") return { kind: "look", note, count: note.state.look };
  if (note.state.kind === "not-checked") {
    const count = note.health.toCheck.length;
    return count > 0 ? { kind: "check", note, count } : null;
  }
  // A sentence a change left to check keeps the note from being ready to send, and the count is
  // that one: a sentence a check cannot settle is the badge's caveat, not work Check can do (#2313).
  if (note.state.needsCheck > 0) {
    return { kind: "check", note, count: note.state.needsCheck };
  }
  // Not ready to send while a sentence is Supported, not yet cited: its Add is in the Note (#3019).
  if (note.state.kind === "not-yet-cited") return null;
  return exported ? null : { kind: "export", note, count: 0 };
}

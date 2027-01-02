import type { MindCheckRun } from "../../../core/api";
import type { Language } from "../../../core/language";
import { formatDateTime } from "../../../shared/dates";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import { CHECK_READS } from "../../../shared/mindCheck";
import type { NoteState } from "../noteState";
import { type CheckRow, checkRows, healthSummary, type NoteHealth } from "./healthCounts";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/**
 * Where the Note's check stands, as the card's first line says it (#3840): a run going and how far
 * it has got, in the run's words, or none for sentences being checked with no run counted here;
 * sentences waiting for the Note's first whole check, counted on the line under the head or,
 * beside the results of checks made so far, on their own row (`inRow`); or done, with when, and
 * All supported when nothing is left to look at.
 */
export type CardStage =
  | { kind: "checking"; words: string | null; done: number; total: number }
  | { kind: "not-checked"; sentences: number; inRow: boolean }
  | { kind: "partly-checked"; at: string | null; edited: number; sentences: number }
  | { kind: "done"; at: string | null }
  | { kind: "clean"; at: string | null; sentences: number };

/**
 * Whether the Note's last whole check still speaks for it: one ran to its end, the app's or the
 * User's own AI's, a check's result still holds, and no sentence it read is one the model couldn't
 * decide (#1682), which still waits for the Note's Check. Sentences added or edited since leave it
 * standing: the Note keeps its verdict, and the card offers to check them (#3840).
 */
export const wholeCheckStands = (
  run: MindCheckRun | null,
  health: Pick<NoteHealth, "checkedAt" | "unexamined" | "unchecked">,
): boolean =>
  run !== null &&
  run.stop === null &&
  health.checkedAt !== null &&
  health.unexamined.length === 0 &&
  health.unchecked.length === 0;

const newestCheckAt = (health: Pick<NoteHealth, "checkedAt" | "lastCheckedAt">): string | null => {
  const a = health.checkedAt;
  const b = health.lastCheckedAt ?? null;
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
};

export function cardStageOf({
  progress,
  state,
  wholeCheck,
  health,
  problem,
}: {
  /** A run going now, as the Note's button counts it. */
  progress: { words: string; done: number; total: number } | null;
  state: NoteState | null;
  wholeCheck: boolean;
  health: NoteHealth;
  /** A problem with a check waits in the card. */
  problem: boolean;
}): CardStage | null {
  if (progress) return { kind: "checking", ...progress };
  if (health.checking.length > 0) return { kind: "checking", words: null, done: 0, total: 0 };
  if (state === null) return null;
  const waiting = new Set(checkRows(health).find((each) => each.row === "toCheck")?.places ?? []);
  if ((!wholeCheck || problem) && waiting.size > 0) {
    const hadCheckAt = newestCheckAt(health);
    const editedWaiting = new Set(health.edited.filter((pos) => waiting.has(pos))).size;
    if (hadCheckAt !== null || editedWaiting > 0) {
      return {
        kind: "partly-checked",
        at: hadCheckAt,
        edited: editedWaiting,
        sentences: waiting.size,
      };
    }
    return { kind: "not-checked", sentences: waiting.size, inRow: false };
  }
  // Newest check time across standing and edited sentences (#4863).
  const at = newestCheckAt(health);
  return allSupported(health, state, problem)
    ? { kind: "clean", at, sentences: health.supported }
    : { kind: "done", at };
}

/**
 * "All supported" only where it is true: nothing left, kept as written, a writer's own view or
 * unread.
 */
function allSupported(health: NoteHealth, state: NoteState, problem: boolean): boolean {
  const summary = healthSummary(health, {
    running: false,
    problem,
    unread: state.unreadMatters ? state.unread : 0,
  });
  return (
    summary?.kind === "all" &&
    state.look === 0 &&
    health.notFoundClaims.length === 0 &&
    state.unread === 0 &&
    health.kept.length === 0 &&
    health.keptCharts.length === 0 &&
    health.ownViews.length === 0 &&
    health.worksOut.length === 0
  );
}

/** Whether the last check read less of a Note than a check does now (#5003). */
export const readLess = (run: MindCheckRun | null): boolean => run?.reads !== CHECK_READS;

/**
 * Whether the card shows a row at this stage: never one its head, its line or its foot already
 * counts — the sentences being checked or waiting, or every one supported. `rest`: the foot offers
 * to check the rest, uncounted.
 */
export function rowShownAt(stage: CardStage | null, row: CheckRow, rest = false): boolean {
  switch (stage?.kind) {
    case "checking":
      return row !== "checking" && row !== "toCheck";
    case "not-checked":
      return row !== "toCheck" || stage.inRow;
    case "partly-checked":
      return row !== "toCheck" || stage.edited === 0 || stage.edited < stage.sentences;
    case "done":
      return row !== "toCheck" || rest;
    case "clean":
      return row !== "supported";
    default:
      return true;
  }
}

/** The sentences a press on Check asks about where some are out of date; 0 where none is. */
export const askedAgain = (state: Pick<NoteState, "notChecked" | "outdated"> | null): number =>
  state?.outdated ? state.notChecked + state.outdated.look + (state.outdated.cited ?? 0) : 0;

/**
 * What the card's quiet press offers: the new and edited sentences by their number once the check
 * is done, 0 for Check again, or the rest: what a check left, where the button says what it found
 * and so isn't the Check itself, or what one that read less may never have seen (#5003). With
 * something out of date it is always counted, as All counts it; nothing beside a button that asks
 * those itself, since Check again would ask everything.
 */
export function checkAgainOffer(
  stage: CardStage | null,
  buttonChecks: boolean,
  notChecked: number,
  run: MindCheckRun | null,
  again = 0,
): number | "rest" | { again: number } | null {
  if (again > 0 && stage !== null && stage.kind !== "checking")
    return buttonChecks ? null : { again };
  if (stage?.kind === "done" || stage?.kind === "clean")
    return notChecked > 0 && readLess(run) ? "rest" : notChecked;
  return stage?.kind === "partly-checked" && !buttonChecks ? "rest" : null;
}

/** Whether only sentences edited since the check wait: it read them all, and says Checked. */
export const onlyEdited = (stage: Extract<CardStage, { kind: "partly-checked" }>): boolean =>
  stage.edited > 0 && stage.edited === stage.sentences;

/** Whether the check left sentences no result covers yet: the button and the card say Partly checked. */
export const leftUnchecked = (stage: CardStage | null): boolean =>
  stage?.kind === "partly-checked" && !onlyEdited(stage);

/** The head's words, and what stands at its right end: how far a run has got, or when it ended. */
export function cardHeadWords(
  stage: CardStage,
  t: Translate,
  language: Language,
): { words: string; aside: string | null } {
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  const when = (at: string | null) => (at === null ? null : formatDateTime(at, language));
  switch (stage.kind) {
    case "checking":
      return stage.total > 0
        ? {
            words: t("checkButton.checking.uncounted"),
            aside: t("checks.head.progress", {
              done: format(stage.done),
              total: format(stage.total),
            }),
          }
        : { words: stage.words ?? t("checkButton.checking.uncounted"), aside: null };
    case "not-checked":
      return { words: t("checks.head.notChecked"), aside: null };
    case "partly-checked":
      return {
        words: t(onlyEdited(stage) ? "health.state.checked.noTime" : "checks.head.partly"),
        aside: when(stage.at),
      };
    case "done":
      return { words: t("checks.head.done"), aside: when(stage.at) };
    case "clean":
      return { words: t("health.allSupported"), aside: when(stage.at) };
  }
}

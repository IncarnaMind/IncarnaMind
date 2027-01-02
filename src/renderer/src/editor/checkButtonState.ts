import type { ChatReadiness } from "../../../core/api";
import type { Language } from "../../../core/language";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import { unreadPlacesParts } from "../../../shared/unreadWords";
import type { CheckProblem } from "../checks";
import { noModelSetUp } from "../noModelSetUp";
import { notCheckedWords, outdatedWaiting } from "../notCheckedWords";
import {
  type NoteState,
  type NoteStateMark,
  noteStateParts,
  noteStateShowsUnread,
  noteStateUnreadWords,
} from "../noteState";
import { notFoundButtonView } from "./checkButtonParts";
import { type CardStage, leftUnchecked } from "./checkCardStage";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/**
 * Unified Check control states across Notes, Files, and Canvases:
 * - `check`: primary one-press action (never checked, or out of date after an edit when `outdated` is true)
 * - `checking`: active run with progress and Stop
 * - `checked`: all supported, neutral quiet pill
 * - `look`: some need a look — the count and warning colour always mean what needs a look; while
 *   sentences are left unchecked it reads Partly checked, and its title counts both
 * - `unavailable`: cannot be checked (empty, waiting changes, or unreadable) — stays in place, muted
 * - `failed`: run failed or stopped with a problem — warning pill opening the card
 * - `said`: passive status from an external AI ask while waiting
 */
export type CheckButtonKind =
  | "check"
  | "checking"
  | "look"
  | "checked"
  | "unavailable"
  | "failed"
  | "said";

/** The Check control as drawn in a tab header or viewer toolbar. */
export interface CheckButtonView {
  kind: CheckButtonKind;
  /** The words drawn: "Check", "Check again", "Checking… 1 of 2", "2 need a look", "Checked", "Check failed". */
  words: string;
  /** Never carries an unchecked-sentence count; kept null so a number on Check always means what needs a look. */
  count: string | null;
  /** What stays visible when the row is tight: the count that needs a look, progress, or short failed word. */
  short: string | null;
  /** Tooltip text describing the state and any remaining details. */
  title: string;
  /** Colour is used only for what the check found (all supported = success, needs a look = warning); all other states stay neutral. */
  tone: "neutral" | "success" | "warning";
  mark: NoteStateMark | "check" | "running";
  /** True when a previously checked item has new or edited sentences waiting. */
  outdated?: boolean;
  /** True when the button has nothing actionable (e.g. an empty Note with no sentences yet). */
  disabled?: boolean;
  /** A run is on, or ended since the User last typed: holds its room so nothing beside it shifts. */
  fresh: boolean;
  /** Widest running label, reserved invisibly so starting a run moves nothing beside it (#3765). */
  widest: string;
}

/** Check, muted, on an item with no sentence to check: `title` says why. */
export const nothingToCheckView = (t: Translate, title: string): CheckButtonView => ({
  kind: "unavailable",
  words: t("mindCheck.command"),
  count: null,
  short: null,
  title,
  tone: "neutral",
  mark: "check",
  disabled: true,
  fresh: false,
  widest: t("checkButton.checking.uncounted"),
});

/** Resting Check button when `checkButtonOf` returns null (waiting changes, no claims, app record, or empty). */
export function restingCheckButtonView(
  {
    waitingChanges,
    checkedNoClaims,
    justChecked,
    appRecord,
    meeting,
  }: {
    waitingChanges: number;
    checkedNoClaims: boolean;
    justChecked: boolean;
    appRecord: boolean;
    meeting: boolean;
  },
  t: Translate,
): CheckButtonView {
  if (waitingChanges > 0) {
    return {
      kind: "said",
      words: t("mindCheck.command"),
      count: null,
      short: null,
      title: t(waitingChanges === 1 ? "checks.decideWaiting.one" : "checks.decideWaiting"),
      tone: "neutral",
      mark: "check",
      fresh: false,
      widest: t("checkButton.checking.uncounted"),
    };
  }
  if (checkedNoClaims) {
    return {
      kind: "checked",
      words: t("health.state.checked.noTime"),
      count: null,
      short: null,
      title: t("checks.problem.no-claims"),
      tone: "neutral",
      mark: "notChecked",
      fresh: justChecked,
      widest: t("checkButton.checking.uncounted"),
    };
  }
  if (appRecord) {
    return { ...nothingToCheckView(t, ""), disabled: false };
  }
  return nothingToCheckView(
    t,
    t(meeting ? "checkButton.meetingEmpty" : "checkButton.nothingToCheck"),
  );
}

export interface CheckButtonInput {
  /** The item's resting state; null when no sentence is checkable yet. */
  state: NoteState | null;
  /** A check running now, the app's or the User's own AI's. */
  running: { words: string; done: number; total: number; short?: string } | null;
  /** What the User's own AI was asked and says now, when it is not running a check. */
  asked: { short: string; words: string; failed: boolean } | null;
  /** A problem message from a failed check (app or own AI). */
  failed?: string | null;
  /** A question or a problem waits in the card. */
  waiting: boolean;
  /** A run ended since the User last typed. */
  justChecked: boolean;
  /** The item's last whole check still speaks for it (`wholeCheckStands`). */
  wholeCheck: boolean;
  /** Its last whole check ran to its end, whatever it left unreported. */
  ranToEnd?: boolean;
  /** What its card's head says: the two never disagree on a check that left sentences. */
  stage?: CardStage | null;
  /** Minimum sentence count reserved in `widest` before the file's own count is known (#5269). */
  minWidestSentences?: number;
}

/**
 * Maps an item's check state into the one unified Check control view:
 * 1. Checking (with progress)
 * 2. Failed (warning pill, opens card with plain problem + retry)
 * 3. Never checked (primary Check, no count)
 * 4. Some need a look (warning pill, count = what needs a look)
 * 5. Out of date after an edit (primary Check again, one press re-checks edits)
 * 6. All supported (neutral framed Checked, no colour)
 * 7. Cannot be checked (muted pill, same place and size, explains why)
 */
export function checkButtonOf(
  input: CheckButtonInput,
  t: Translate,
  language: Language,
): CheckButtonView | null {
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  const { state } = input;
  const parts = state ? noteStateParts(state, t, language) : [];
  const titled = (words: string) =>
    [...new Set([words, ...(state ? leftParts(state, t, language) : [])])].join(" · ");
  const base = {
    count: null,
    short: null,
    tone: "neutral" as const,
    fresh: input.justChecked,
    widest: widestRunningWords(
      Math.max(input.running?.total ?? 0, state?.checkable ?? 0, input.minWidestSentences ?? 0),
      t,
      language,
    ),
  };

  if (input.running) {
    const { done, total } = input.running;
    return {
      ...base,
      kind: "checking",
      words:
        input.running.short ??
        (total > 0
          ? t("checkButton.checking", { done: format(done), total: format(total) })
          : t("checkButton.checking.uncounted")),
      title: input.running.words,
      mark: "running",
      fresh: true,
    };
  }

  const failureReason = input.failed ?? (input.asked?.failed ? input.asked.words : null);
  if (failureReason !== null) {
    return {
      ...base,
      kind: "failed",
      words: t("checkButton.failed"),
      short: t("checkButton.failedShort"),
      title: failureReason || t("checkButton.failed"),
      tone: "neutral",
      mark: "unsupported",
    };
  }

  if (input.asked) {
    return {
      ...base,
      kind: "said",
      words: input.asked.short,
      title: input.asked.words,
      tone: "neutral",
      mark: "notChecked",
    };
  }

  if (state === null) return null;

  const look =
    state.look > 0
      ? t(state.look === 1 ? "health.state.look.one" : "health.state.look", {
          count: format(state.look),
        })
      : null;

  // Never checked (first whole check not yet done): one-press primary Check, never showing a number.
  // A check that ended with sentences left unreported says what it found (#4956).
  const foundSome =
    input.ranToEnd === true && (state.kind === "needs-look" || (state.notFound ?? 0) > 0);
  const outdated = state.outdated ?? { all: 0, look: 0 };
  if (state.notChecked > outdatedWaiting(state) && !input.wholeCheck && !foundSome) {
    return {
      ...base,
      kind: "check",
      words: t("mindCheck.command"),
      title: [
        t(state.notChecked === 1 ? "health.toCheck.one" : "health.toCheck", {
          count: format(state.notChecked),
        }),
        ...(look === null ? [] : [look]),
        ...leftParts({ ...state, notChecked: 0 }, t, language),
      ].join(" · "),
      mark: "check",
    };
  }

  // Some need a look: count always means what needs a look; mark matches the margin's worst finding.
  // Where each is out of date, it is asked again first.
  if (state.kind === "needs-look" && look !== null && state.look > outdated.look) {
    const partly = leftUnchecked(input.stage ?? null) ? t("checks.head.partly") : null;
    return {
      ...base,
      kind: "look",
      words: partly ?? look,
      short: format(state.look),
      title: partly === null ? titled(look) : `${partly} · ${titled(look)}`,
      tone: "warning",
      mark: state.mark,
    };
  }

  // Out of date after an edit (previously checked, 0 need a look, new/edited sentences wait), or
  // after a change to a Document the results rest on:
  // one-press primary "Check again" brings the check up to date without lying "Checked".
  // Retryable failed checks from the run itself (e.g. no-evidence) are not edits and do not loop.
  if (outdated.all > 0 || (input.wholeCheck && state.notChecked > (state.unsettledFailed ?? 0))) {
    return {
      ...base,
      kind: "check",
      outdated: true,
      words: t("checkButton.checkAgain"),
      title: [...(look === null ? [] : [look]), ...leftParts(state, t, language)].join(" · "),
      mark: "check",
    };
  }

  // Cannot be checked (only cantCheck / notRecalculated left, nothing supported):
  if (
    state.kind === "checked" &&
    state.cantCheck + state.notRecalculated > 0 &&
    state.checkable <= state.cantCheck + state.notRecalculated &&
    state.unreadPlaces === undefined
  ) {
    return {
      ...base,
      kind: "unavailable",
      words: t("mindCheck.command"),
      title: titled(t("mindCheck.command")),
      disabled: true,
      mark: "check",
    };
  }

  if (state.look === 0 && (state.notFound ?? 0) > 0) {
    return notFoundButtonView(state.notFound ?? 0, input.stage, base, titled, t, language);
  }

  // All supported (green check) or checked with unsettled caveats (neutral mark).
  if (
    state.kind === "checked" ||
    state.kind === "not-yet-cited" ||
    (input.wholeCheck && state.kind === "not-checked")
  ) {
    const unsettled =
      state.kind !== "checked" ||
      state.unreadPlaces !== undefined ||
      state.cantCheck + state.notRecalculated + state.notChecked > 0;
    const words = t("health.state.checked.noTime");
    return {
      ...base,
      kind: "checked",
      words,
      title: titled(words),
      tone: unsettled ? "neutral" : "success",
      mark: state.kind === "not-yet-cited" ? "notYetCited" : unsettled ? "notChecked" : "checked",
    };
  }

  const words = parts[0] ?? t("health.label");
  return {
    ...base,
    kind: "said",
    words,
    title: titled(words),
    tone: state.tone === "warning" || state.tone === "error" ? "warning" : "neutral",
    mark: state.mark,
  };
}

/**
 * Whether a stored not-ready Check problem is now stale: a stored no-provider problem clears as
 * soon as any provider is set up (even while consent is still needed); other stored reasons stay
 * guarded until a model is ready and consented (#4241).
 */
export function isStaleNotReadyProblem(
  problem: CheckProblem | undefined,
  readiness: ChatReadiness | null,
): boolean {
  if (problem?.kind !== "not-ready" || readiness === null) return false;
  if (problem.readiness.reason === "no-provider") return !noModelSetUp(readiness);
  return readiness.ready === true && readiness.consent !== "needed";
}

/** The running words with `sentences` all checked, or the uncounted words when none are counted. */
function widestRunningWords(sentences: number, t: Translate, language: Language): string {
  if (sentences === 0) return t("checkButton.checking.uncounted");
  const count = new Intl.NumberFormat(language).format(sentences);
  return t("checkButton.checking", { done: count, total: count });
}

/**
 * What else the Note's state leaves, for the button's tooltip: never its time or what can be cited,
 * which the card says once (#3840).
 */
function leftParts(state: NoteState, t: Translate, language: Language): string[] {
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  const counted = (count: number, one: MessageKey, many: MessageKey) =>
    count > 0 ? [t(count === 1 ? one : many, { count: format(count) })] : [];
  const unread = noteStateShowsUnread(state) ? noteStateUnreadWords(state, t, language) : null;
  return [
    ...(state.notChecked > 0 ? [notCheckedWords(state, t, language)] : []),
    ...counted(state.cantCheck, "health.state.cantCheck.one", "health.state.cantCheck"),
    ...counted(
      state.notRecalculated,
      "health.state.notRecalculated.one",
      "health.state.notRecalculated",
    ),
    ...(unread === null ? [] : [unread]),
    ...unreadPlacesParts(state, t, language),
  ];
}

// Blink subpixel layout can report `min-width: Npx` as `N + 0.000122px` on fractional split
// panes; `Math.ceil` without tolerance ratchets N -> N+1 -> ... into React error #185.
const SUBPIXEL_TOLERANCE_PX = 0.05;

/** Widest held button width in integer px, ignoring subpixel layout drift above `current`. */
export function nextHeldWidth(current: number | null, measured: number): number | null {
  const now = Math.max(0, Math.ceil(measured - SUBPIXEL_TOLERANCE_PX));
  return now > (current ?? 0) ? now : current;
}

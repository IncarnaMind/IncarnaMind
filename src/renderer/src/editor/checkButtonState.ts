import type { Language } from "../../../core/language";
import type { MessageKey, MessageParams } from "../../../shared/i18n";
import {
  type NoteState,
  type NoteStateMark,
  noteStateParts,
  noteStateShowsUnread,
  noteStateUnreadWords,
} from "../noteState";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/**
 * Unified Check control states across Notes, Files, and Canvases:
 * - `check`: primary one-press action (never checked, or out of date after an edit when `outdated` is true)
 * - `checking`: active run with progress and Stop
 * - `checked`: all supported, neutral quiet pill
 * - `look`: some need a look — the count and warning colour always mean what needs a look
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
  /** Warning colour is used only for what needs a look or a failure; all other states stay neutral. */
  tone: "neutral" | "warning";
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
      Math.max(input.running?.total ?? 0, state?.checkable ?? 0),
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
      short: total > 0 ? `${format(done)}/${format(total)}` : null,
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
  if (state.notChecked > 0 && !input.wholeCheck) {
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

  // Some need a look: the only coloured resting state; count always means what needs a look.
  if (state.kind === "needs-look" && look !== null) {
    return {
      ...base,
      kind: "look",
      words: look,
      short: format(state.look),
      title: titled(look),
      tone: "warning",
      mark: "unsupported",
    };
  }

  // Out of date after an edit (previously checked, 0 need a look, new/edited sentences wait):
  // one-press primary "Check again" brings the check up to date without lying "Checked".
  // Retryable failed checks from the run itself (e.g. no-evidence) are not edits and do not loop.
  if (input.wholeCheck && state.notChecked > (state.unsettledFailed ?? 0)) {
    return {
      ...base,
      kind: "check",
      outdated: true,
      words: t("checkButton.checkAgain"),
      title: [
        t(state.notChecked === 1 ? "checks.row.notChecked.one" : "checks.row.notChecked", {
          count: format(state.notChecked),
        }),
        ...leftParts({ ...state, notChecked: 0 }, t, language),
      ].join(" · "),
      mark: "check",
    };
  }

  // Cannot be checked (only cantCheck / notRecalculated left, nothing supported):
  if (
    state.kind === "checked" &&
    state.cantCheck + state.notRecalculated > 0 &&
    state.checkable <= state.cantCheck + state.notRecalculated
  ) {
    return {
      ...base,
      kind: "unavailable",
      words: t("mindCheck.command"),
      title: titled(t("mindCheck.command")),
      mark: "check",
    };
  }

  // All supported (or checked with sentences that can be cited / non-edit unsettled checks): quiet neutral pill, no colour.
  if (
    state.kind === "checked" ||
    state.kind === "not-yet-cited" ||
    (input.wholeCheck && state.kind === "not-checked")
  ) {
    const unsettled =
      state.kind !== "checked" || state.cantCheck + state.notRecalculated + state.notChecked > 0;
    const words = t("health.state.checked.noTime");
    return {
      ...base,
      kind: "checked",
      words,
      title: titled(words),
      tone: "neutral",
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
    ...counted(state.notChecked, "checks.row.notChecked.one", "checks.row.notChecked"),
    ...counted(state.cantCheck, "health.state.cantCheck.one", "health.state.cantCheck"),
    ...counted(
      state.notRecalculated,
      "health.state.notRecalculated.one",
      "health.state.notRecalculated",
    ),
    ...(unread === null ? [] : [unread]),
  ];
}

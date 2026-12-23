/** What a note's or a file's state says of its sentences no check covers now. */
import type { Language } from "../../core/language";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import type { NoteState } from "./noteState";

export type Translate = (key: MessageKey, params?: MessageParams) => string;

/**
 * The sentences a Note says are not checked yet, the one count Home's row and both Check buttons
 * say (#3986): the card's not-checked row; in a Note not checked whose every sentence left is one
 * a check couldn't settle, those; none while it says the figures not recalculated instead.
 */
export function notCheckedOf(state: NoteState): number {
  if (state.kind !== "not-checked") return state.notChecked;
  if (state.notRecalculated > 0) return 0;
  return state.notChecked > 0 ? state.notChecked : state.toCheck;
}

/** The results out of date that the not-checked row counts: the rest are among those that need a look. */
export const outdatedWaiting = ({ outdated }: Pick<NoteState, "outdated">): number =>
  outdated ? outdated.all - outdated.look - (outdated.cited ?? 0) : 0;

/** Whether the sentences the not-checked row counts are all ones to check again: out of date, none never checked. */
export const allOutdated = (state: NoteState): boolean =>
  state.notChecked > 0 && outdatedWaiting(state) === state.notChecked;

/** That row in words, as every line that names it says it. */
export function notCheckedWords(state: NoteState, t: Translate, language: Language): string {
  const row = allOutdated(state) ? "checks.row.outdated" : "checks.row.notChecked";
  return t(state.notChecked === 1 ? `${row}.one` : row, {
    count: new Intl.NumberFormat(language).format(state.notChecked),
  });
}

/** Check again: `count`, the sentences it asks about; 0, all of them. */
export const checkAgainWords = (
  count: number,
  t: Translate,
  language: Language,
  neutralCount = false,
): string => {
  if (count === 0) return t("claim.checkAgain");
  const key = neutralCount ? "claim.checkAgain.item.count" : "claim.checkAgain.count";
  return t(count === 1 ? `${key}.one` : key, {
    count: new Intl.NumberFormat(language).format(count),
  });
};

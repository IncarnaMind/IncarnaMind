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

/** Whether the sentences the not-checked row counts are all ones to check again: out of date, none never checked. */
export const allOutdated = ({ notChecked, outdated }: NoteState): boolean =>
  notChecked > 0 && outdated !== undefined && outdated.all - outdated.look === notChecked;

/** That row in words, as every line that names it says it. */
export function notCheckedWords(state: NoteState, t: Translate, language: Language): string {
  const row = allOutdated(state) ? "checks.row.outdated" : "checks.row.notChecked";
  return t(state.notChecked === 1 ? `${row}.one` : row, {
    count: new Intl.NumberFormat(language).format(state.notChecked),
  });
}

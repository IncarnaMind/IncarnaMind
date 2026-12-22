import type { CheckedSentence } from "./claimChecks";
import { holdsFigures } from "./figures";
import type { NoteHealth } from "./noteHealth";
import { wordsIn } from "./sentences";
import type { Verification } from "./verification";

/**
 * Whether a title without a result only names its slide: no figure, and at most two words or four characters of
 * Chinese, Japanese or Korean ("Harbour plan", "港口规划"). A longer one may be the slide's claim.
 */
export function onlyNamesASlide(state: CheckedSentence, title: string): boolean {
  if (state.kind !== "to-check" || state.why !== "none") return false;
  const { words, cjk } = wordsIn(title);
  return words * 2 + cjk <= 4 && !holdsFigures(title);
}

/**
 * `health` with the titles that only name a deck's slides left out (#4972), and as it is for any
 * other file: they are read with its claims and most get no result, so counted they would stay
 * "not checked" after its check. Any other line without a result stays: a bullet, and a title that
 * says more. A deck of such titles alone keeps them. `elsewhere`: how many of its lines have a
 * result that `health` doesn't count.
 */
export function withoutTitles(
  health: NoteHealth,
  file: Verification | null,
  elsewhere = 0,
): NoteHealth {
  const look = new Set(health.lookClaims);
  const titles = new Set(health.titles?.filter((pos) => !look.has(pos)));
  if (!file?.slides || titles.size === 0 || titles.size === health.checkable + elsewhere)
    return health;
  const rest = (places: readonly number[]) => places.filter((pos) => !titles.has(pos));
  return {
    ...health,
    titles: [],
    toCheck: rest(health.toCheck),
    unexamined: rest(health.unexamined),
    unchecked: rest(health.unchecked),
    checkable: health.checkable - titles.size,
  };
}

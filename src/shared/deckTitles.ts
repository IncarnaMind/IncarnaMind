import type { NoteHealth } from "./noteHealth";
import type { Verification } from "./verification";

/**
 * `health` with a deck's slides' own titles left out (#4972), and as it is for any other file: they
 * are read with its claims and most get no result, so counted they would stay "not checked" after
 * its check. Any other line without a result stays, "Market leader in northern ports" too, and so
 * does a title that holds a figure. A deck of titles alone keeps them. `elsewhere`: how many of its
 * lines have a result that `health` doesn't count.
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

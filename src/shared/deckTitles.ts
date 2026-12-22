import type { NoteHealth } from "./noteHealth";

/**
 * A deck's health with its titles left out (#4972): they are read with its claims and most get no
 * result, so counted they would stay "not checked" after its check. A deck of titles alone keeps them.
 */
export function withoutTitles(health: NoteHealth): NoteHealth {
  const look = new Set(health.lookClaims);
  const titles = new Set(health.bare?.filter((pos) => !look.has(pos)));
  if (titles.size === 0 || titles.size === health.checkable) return health;
  const rest = (places: readonly number[]) => places.filter((pos) => !titles.has(pos));
  return {
    ...health,
    bare: rest(health.bare ?? []),
    toCheck: rest(health.toCheck),
    unexamined: rest(health.unexamined),
    unchecked: rest(health.unchecked),
    checkable: health.checkable - titles.size,
  };
}

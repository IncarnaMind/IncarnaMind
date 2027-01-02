interface Item {
  id: string;
}

/** `now` with `gone` back in it, all in the order they stood in `before`; what came since is last. */
export function putBackInOrder<T extends Item>(
  now: readonly T[],
  gone: readonly T[],
  before: readonly T[],
): T[] {
  const here = new Set(now.map((each) => each.id));
  const missing = gone.filter((each) => !here.has(each.id));
  if (missing.length === 0) return now as T[];
  const at = new Map(before.map((each, index) => [each.id, index]));
  const placeOf = (item: T) => at.get(item.id) ?? before.length;
  return [...now, ...missing].sort((a, b) => placeOf(a) - placeOf(b));
}

/** `now` with `item` back at `index`, unless it is there already. */
export const putBackAt = <T extends Item>(now: readonly T[], item: T, index: number): T[] =>
  now.some((each) => each.id === item.id) ? (now as T[]) : now.toSpliced(index, 0, item);

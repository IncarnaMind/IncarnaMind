/**
 * The results a press asks for again though they still hold, since a Document was added or changed
 * since them. In memory: a press names them anew, and a result that lands has a new id.
 */
export function createAskedAgain(since: (targetId: string) => ReadonlyMap<string, unknown>) {
  const byTarget = new Map<string, ReadonlySet<string>>();
  return {
    /** A press on a target: with `added` it asks for those too; without, for none. */
    pressed(targetId: string, added: boolean): void {
      if (added) byTarget.set(targetId, new Set(since(targetId).keys()));
      else byTarget.delete(targetId);
    },
    has: (checkId: string): boolean => [...byTarget.values()].some((ids) => ids.has(checkId)),
  };
}

export type AskedAgain = ReturnType<typeof createAskedAgain>;

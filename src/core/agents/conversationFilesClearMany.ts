/** Clears many conversations' copies at once without letting one failure stop the rest (#4392). */
export const CLEAR_CONCURRENCY = 8;

/** Runs `clearOne` with bounded concurrency, never stopping on failure and reporting every failed id. */
export async function clearManyCollectingFailures(
  conversationIds: readonly string[],
  clearOne: (id: string) => Promise<void>,
  concurrency = CLEAR_CONCURRENCY,
): Promise<{ readonly failedIds: string[]; readonly errors: unknown[] }> {
  const failedIds: string[] = [];
  const errors: unknown[] = [];
  if (conversationIds.length === 0) return { failedIds, errors };
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), conversationIds.length);
  const runWorker = async () => {
    while (cursor < conversationIds.length) {
      const id = conversationIds[cursor];
      cursor += 1;
      if (id === undefined) continue;
      try {
        await clearOne(id);
      } catch (error) {
        failedIds.push(id);
        errors.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return { failedIds, errors };
}

export async function clearManySettled(
  conversationIds: readonly string[],
  clearOne: (id: string) => Promise<void>,
  concurrency = CLEAR_CONCURRENCY,
): Promise<void> {
  const { errors } = await clearManyCollectingFailures(conversationIds, clearOne, concurrency);
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to clear one or more mirrored Library folders.");
  }
}

/** Runs at most `size` jobs at a time; a job takes its place in its lane first, then waits here. */
export function createSlots(size = CLEAR_CONCURRENCY) {
  let free = size;
  const waiting: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

/** Throws the one failure, or every failure together (#4392). */
export function throwSettled(results: readonly PromiseSettledResult<unknown>[]): void {
  const errors = results.flatMap((each) => (each.status === "rejected" ? [each.reason] : []));
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to clear one or more mirrored Library folders.");
  }
}

/**
 * Aborts once a request has worked for `ms`, left out the time `waiting` says it waits on the User,
 * on a clock that stands still while the computer sleeps; `reset` starts a fresh budget for the
 * next request (#3815).
 */
export function workingTime(ms: number, waiting: () => boolean) {
  const over = new AbortController();
  let left = ms;
  let at = performance.now();
  const watch = setInterval(
    () => {
      const now = performance.now();
      if (!waiting()) left -= now - at;
      at = now;
      if (left > 0) return;
      clearInterval(watch);
      over.abort();
    },
    Math.min(1_000, ms / 4),
  );
  watch.unref?.();
  return {
    signal: over.signal,
    reset: () => {
      left = ms;
      at = performance.now();
    },
    end: () => clearInterval(watch),
  };
}

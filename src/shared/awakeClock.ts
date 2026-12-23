/**
 * Milliseconds the app has been awake, for a watch that asks at least every `everyMs`.
 * `performance.now()` goes on while the computer sleeps, on a Mac and on Windows, so a longer gap
 * between two calls is counted as two of them at most.
 */
export function awakeClock(everyMs: number): () => number {
  let at = performance.now();
  let awake = 0;
  return () => {
    const now = performance.now();
    awake += Math.min(now - at, 2 * everyMs);
    at = now;
    return awake;
  };
}

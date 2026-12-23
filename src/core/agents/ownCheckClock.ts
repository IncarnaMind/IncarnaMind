/** How long a background check may go without a newly judged sentence or cell (#4232). */
const CHECK_MS = 15 * 60_000;
/** The clock is counted in this many beats. */
const BEATS = 60;

/**
 * Ends a check that gets nowhere: `signal` aborts once none of its runs has judged a sentence or
 * cell for the first time for `ms`. A result reported again doesn't count, so a program going
 * round in circles still ends. Beats that fire are counted, not the time between them, so a
 * computer that slept gives the check the rest of its time as it wakes.
 */
export function createCheckClock(ms = CHECK_MS) {
  const over = new AbortController();
  const judged = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let ended = false;
  const start = () => {
    clearInterval(timer);
    let beats = 0;
    timer = setInterval(() => {
      beats += 1;
      if (beats < BEATS) return;
      clearInterval(timer);
      over.abort();
    }, ms / BEATS);
  };
  start();
  return {
    signal: over.signal,
    /** The sentences or cells a report landed a result for, by their ids. */
    judged(ids: readonly string[]) {
      const before = judged.size;
      for (const id of ids) judged.add(id);
      if (judged.size > before && !ended && !over.signal.aborted) start();
    },
    end() {
      ended = true;
      clearInterval(timer);
    },
  };
}

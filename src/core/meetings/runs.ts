/** One source's samples since its run began: what is saved, and what waits to fill a part. */
export interface Run {
  /** Where the run starts, in the Meeting's time. */
  startMs: number;
  /** Samples in it so far, saved or waiting. */
  samples: number;
  /** How much later than its place here the last of it was captured. */
  behindMs: number;
  saved: number;
  waiting: Int16Array[];
  waitingSamples: number;
}

/** Takes the first `count` samples waiting in a run. */
export function take(run: Run, count: number): Int16Array {
  const out = new Int16Array(count);
  let filled = 0;
  while (filled < count) {
    const first = run.waiting[0] as Int16Array;
    const needed = count - filled;
    if (first.length <= needed) {
      out.set(first, filled);
      filled += first.length;
      run.waiting.shift();
    } else {
      out.set(first.subarray(0, needed), filled);
      run.waiting[0] = first.subarray(needed);
      filled += needed;
    }
  }
  run.waitingSamples -= count;
  return out;
}

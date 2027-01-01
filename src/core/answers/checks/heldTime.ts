/**
 * The time a check's requests wait without the check being slow: behind a reply on their key
 * (./repliesFirst), on a rate limit's stated wait (#2944), or while the computer sleeps. It counts
 * against neither the check's time limit nor its pauses: they count only the time nothing waited.
 */
import type { SleepTracker } from "../../sleepTracker";
import type { PaceTimers } from "../../sources/pace";

export interface HeldTime {
  /** Marks time as held until the returned function is called; a second call does nothing. */
  begin(): () => void;
  /** `base`, whose sleeps leave out the time held. */
  timers: PaceTimers;
  /** The clock the held time is kept by, whose sleeps leave nothing out: for a wait that is the hold itself. */
  base: PaceTimers;
  /** Aborts after `ms` of time nothing was held, unless `until` aborts first. */
  timeout(ms: number, until: AbortSignal): AbortSignal;
}

/** Settles after `ms` on the computer's clock, or rejects once `signal` aborts; never keeps the host up. */
const sleepHere = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    timer.unref?.();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });

export function heldTime(base: PaceTimers, sleep?: SleepTracker): HeldTime {
  let holding = 0;
  let since = 0;
  let held = 0;
  // Monotonic clock for limits held apart from `base`, immune to backward wall-clock jumps.
  let sinceHere = 0;
  let heldHere = 0;
  const resumed = new Set<() => void>();
  const heldSoFar = () => held + (holding > 0 ? Math.max(0, base.now() - since) : 0);
  const heldHereSoFar = () =>
    heldHere + (holding > 0 ? Math.max(0, performance.now() - sinceHere) : 0);

  const free = (signal: AbortSignal) =>
    holding === 0
      ? Promise.resolve()
      : new Promise<void>((resolve, reject) => {
          if (signal.aborted) return reject(signal.reason);
          const resume = () => {
            signal.removeEventListener("abort", stop);
            resolve();
          };
          const stop = () => {
            resumed.delete(resume);
            reject(signal.reason);
          };
          resumed.add(resume);
          signal.addEventListener("abort", stop, { once: true });
        });

  const begin = () => {
    if (holding++ === 0) {
      since = base.now();
      sinceHere = performance.now();
    }
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      if (--holding > 0) return;
      held += Math.max(0, base.now() - since);
      heldHere += Math.max(0, performance.now() - sinceHere);
      for (const resume of [...resumed]) resume();
      resumed.clear();
    };
  };

  const holdDuringSleep = () => {
    let releaseSleep: (() => void) | null = sleep?.sleeping() ? begin() : null;
    const offSleep = sleep?.onSleep(() => {
      releaseSleep ??= begin();
    });
    const offWake = sleep?.onWake(() => {
      releaseSleep?.();
      releaseSleep = null;
    });
    return () => {
      offSleep?.();
      offWake?.();
      releaseSleep?.();
      releaseSleep = null;
    };
  };

  const timers: PaceTimers = {
    now: base.now,
    async sleep(ms, signal) {
      const cleanup = holdDuringSleep();
      try {
        let left = ms;
        while (left > 0) {
          if (holding > 0) await free(signal);
          const started = base.now();
          const from = heldSoFar();
          await base.sleep(left, signal);
          const heldInSleep = heldSoFar() - from;
          const awakeSpent = Math.max(0, base.now() - started - heldInSleep);
          left -= awakeSpent;
          if (holding > 0) await free(signal);
        }
      } finally {
        cleanup();
      }
    },
  };

  return {
    begin,
    timers,
    base,
    timeout(ms, until) {
      const timedOut = new AbortController();
      const cleanup = holdDuringSleep();
      const run = async () => {
        try {
          let left = ms;
          while (left > 0) {
            if (holding > 0) await free(until);
            const started = performance.now();
            const from = heldHereSoFar();
            await sleepHere(left, until);
            const heldInSleep = heldHereSoFar() - from;
            const awakeSpent = Math.max(0, performance.now() - started - heldInSleep);
            left -= awakeSpent;
            if (holding > 0) await free(until);
          }
          timedOut.abort(new DOMException("The check's time limit passed.", "TimeoutError"));
        } finally {
          cleanup();
        }
      };
      run().catch(() => undefined);
      return timedOut.signal;
    },
  };
}

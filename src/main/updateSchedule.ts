/**
 * When the update check runs (#1042): at start, then every six hours and a few random minutes,
 * so copies started together don't all ask at once. A check that is still downloading holds the
 * next one back. A failed check (no network) waits for the next turn and says nothing.
 */
export const CHECK_EVERY_MS = 6 * 60 * 60_000;
export const CHECK_SPREAD_MS = 20 * 60_000;

export interface ScheduleClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** In [0, 1). */
  random(): number;
}

const systemClock: ScheduleClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  random: () => Math.random(),
};

export function scheduleUpdateChecks(options: {
  check(): Promise<void>;
  /** Automatic update checks are on, as the Privacy page says now. */
  enabled(): Promise<boolean>;
  failed(error: unknown): void;
  clock?: ScheduleClock;
}) {
  const clock = options.clock ?? systemClock;
  let last: number | null = null;
  let running = false;
  let timer: unknown = null;

  const plan = () => {
    if (timer !== null) clock.clearTimeout(timer);
    const wait = CHECK_EVERY_MS + Math.floor(clock.random() * CHECK_SPREAD_MS);
    timer = clock.setTimeout(() => {
      timer = null;
      void run();
    }, wait);
  };
  const run = async () => {
    if (running) return;
    running = true;
    try {
      if (!(await options.enabled())) return;
      last = clock.now();
      await options.check();
    } catch (error) {
      options.failed(error);
    } finally {
      running = false;
      plan();
    }
  };

  return {
    start: () => void run(),
    /** After a wake, or automatic checks turned on: checks now if the last is six hours old. */
    due() {
      if (last === null || clock.now() - last >= CHECK_EVERY_MS) void run();
    },
  };
}

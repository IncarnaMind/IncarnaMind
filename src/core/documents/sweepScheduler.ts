/**
 * One shared sweep scheduler for all watched folders in the process (#4407).
 * Folders take turns instead of running independent timers, pacing both full sweeps (for in-place
 * edits) and lightweight directory-mtime checks from measured process CPU so total idle CPU stays
 * inside one budget regardless of folder count, and coalescing rapid focus/activate/wake checks
 * into one round.
 */

export type SweepMode = "light" | "full";

export interface ScheduledSweepTask {
  /** Runs one sweep step; returns whether any change was detected. */
  run(mode: SweepMode): Promise<{ changed: boolean }>;
  /** Minimum active cadence for this watcher (derived from `settleMs`). */
  minSweepMs: number;
  /** Whether the watcher still needs its initial baseline full snapshot. */
  needsBaseline(): boolean;
  /** Whether this watcher recently saw an OS event or disk change. */
  consumeActivity(): boolean;
}

export interface SweepSchedulerConfig {
  /** Max core fraction for idle full sweeps across all folders combined. */
  fullIdleCpuBudget?: number;
  /** Max core fraction for idle light directory checks across all folders combined. */
  lightIdleCpuBudget?: number;
  /** Max core fraction for light checks while folders are actively changing. */
  activeCpuBudget?: number;
  /** Minimum idle interval across one round of full sweeps. */
  fullIdleFloorMs?: number;
  /** Target round interval for light directory checks once idle. */
  lightIdleRoundMs?: number;
  /** Maximum wait between sweeps for very large folders. */
  maxWaitMs?: number;
  /** Window within which repeated focus/activate/wake checks join the just-finished round. */
  focusCoalesceMs?: number;
}

const DEFAULT_FULL_IDLE_CPU_BUDGET = 0.0045;
const DEFAULT_LIGHT_IDLE_CPU_BUDGET = 0.0015;
const DEFAULT_ACTIVE_CPU_BUDGET = 0.015;
const DEFAULT_FULL_IDLE_FLOOR_MS = 15_000;
const DEFAULT_LIGHT_IDLE_ROUND_MS = 4_000;
const DEFAULT_MAX_WAIT_MS = 300_000;
const DEFAULT_FOCUS_COALESCE_MS = 2_500;
const MIN_LIGHT_TURN_MS = 100;

export function createSweepScheduler(config: SweepSchedulerConfig = {}) {
  const fullIdleBudget = config.fullIdleCpuBudget ?? DEFAULT_FULL_IDLE_CPU_BUDGET;
  const lightIdleBudget = config.lightIdleCpuBudget ?? DEFAULT_LIGHT_IDLE_CPU_BUDGET;
  const activeBudget = config.activeCpuBudget ?? DEFAULT_ACTIVE_CPU_BUDGET;
  const fullIdleFloorMs = config.fullIdleFloorMs ?? DEFAULT_FULL_IDLE_FLOOR_MS;
  const lightIdleRoundMs = config.lightIdleRoundMs ?? DEFAULT_LIGHT_IDLE_ROUND_MS;
  const maxWaitMs = config.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const focusCoalesceMs = config.focusCoalesceMs ?? DEFAULT_FOCUS_COALESCE_MS;

  const tasks: ScheduledSweepTask[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let lightCursor = 0;
  const fullHistory = new Map<ScheduledSweepTask, { at: number; cpuMs: number }>();
  let idleRounds = 0;
  let turnsSinceRoundCheck = 0;
  let roundSawChange = false;
  let nextFullAt = 0;
  let focusRunning = false;
  let focusWanted = false;
  let lastFocusFinishedAt = -Infinity;

  const measure = async (work: () => Promise<{ changed: boolean }>) => {
    const cpuBefore = process.cpuUsage();
    const result = await work();
    const cpuDelta = process.cpuUsage(cpuBefore);
    return { changed: result.changed, cpuMs: (cpuDelta.user + cpuDelta.system) / 1000 };
  };

  const clearTimer = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
  };

  const scheduleAfter = (delayMs: number) => {
    clearTimer();
    if (tasks.length === 0 || running) return;
    const wait = Math.max(0, Math.min(maxWaitMs, Math.round(delayMs)));
    timer = setTimeout(() => {
      timer = undefined;
      void tick();
    }, wait);
    timer.unref?.();
  };

  const activeMinCadence = (): number => {
    let min = Infinity;
    for (const task of tasks) min = Math.min(min, task.minSweepMs);
    return Number.isFinite(min) ? min : 1200;
  };

  const perTurnFloor = (activeMin: number): number => {
    const roundFloor =
      idleRounds <= 0
        ? activeMin
        : Math.min(
            Math.max(lightIdleRoundMs, activeMin * 2),
            activeMin * 2 ** Math.min(idleRounds, 3),
          );
    return Math.max(MIN_LIGHT_TURN_MS, Math.round(roundFloor / Math.max(1, tasks.length)));
  };

  const recordFull = (task: ScheduledSweepTask, cpuMs: number): void => {
    if (tasks.includes(task)) fullHistory.set(task, { at: performance.now(), cpuMs });
  };

  const nextFullTask = (): ScheduledSweepTask | undefined =>
    tasks.reduce<ScheduledSweepTask | undefined>((chosen, task) => {
      if (!chosen) return task;
      const candidate = fullHistory.get(task);
      const current = fullHistory.get(chosen);
      if (!candidate || !current) return chosen;
      return candidate.at + candidate.cpuMs < current.at + current.cpuMs ? task : chosen;
    }, undefined);

  const runFocusRound = async (): Promise<void> => {
    if (focusRunning) return;
    focusRunning = true;
    focusWanted = false;
    const snapshot = [...tasks];
    let roundCpuMs = 0;
    let anyChanged = false;
    try {
      for (const task of snapshot) {
        if (!tasks.includes(task)) continue;
        const measured = await measure(() => task.run("full"));
        roundCpuMs += measured.cpuMs;
        recordFull(task, measured.cpuMs);
        if (measured.changed) anyChanged = true;
      }
    } finally {
      focusRunning = false;
      lastFocusFinishedAt = performance.now();
    }
    if (anyChanged) idleRounds = 0;
    const now = performance.now();
    const count = Math.max(1, snapshot.length);
    nextFullAt = Math.max(
      nextFullAt,
      now +
        Math.min(
          maxWaitMs,
          Math.max(fullIdleFloorMs / count, Math.round(roundCpuMs / count / fullIdleBudget)),
        ),
    );
  };

  const tick = async (): Promise<void> => {
    if (running || tasks.length === 0) return;
    running = true;
    let nextDelay = activeMinCadence();
    try {
      if (focusWanted) {
        await runFocusRound();
        nextDelay = perTurnFloor(activeMinCadence());
        return;
      }

      const baseline = tasks.find((task) => task.needsBaseline());
      if (baseline) {
        const measured = await measure(() => baseline.run("full"));
        recordFull(baseline, measured.cpuMs);
        const moreBaselines = tasks.some((task) => task.needsBaseline());
        if (moreBaselines) {
          nextDelay = 0;
        } else {
          const now = performance.now();
          const activeMin = activeMinCadence();
          nextFullAt =
            now +
            Math.min(maxWaitMs, Math.max(activeMin, Math.round(measured.cpuMs / fullIdleBudget)));
          nextDelay = perTurnFloor(activeMin);
        }
        return;
      }

      const now = performance.now();
      let anyActivity = false;
      for (const task of tasks) {
        if (task.consumeActivity()) anyActivity = true;
      }
      if (anyActivity) {
        idleRounds = 0;
        roundSawChange = true;
      }

      const doFull = now >= nextFullAt;
      let task: ScheduledSweepTask | undefined;
      let mode: SweepMode;
      if (doFull) {
        mode = "full";
        task = nextFullTask();
      } else {
        mode = "light";
        lightCursor = lightCursor % tasks.length;
        task = tasks[lightCursor];
        lightCursor = (lightCursor + 1) % tasks.length;
      }
      if (!task) return;

      const measured = await measure(() => task.run(mode));
      if (measured.changed) {
        idleRounds = 0;
        roundSawChange = true;
      }
      turnsSinceRoundCheck += 1;
      if (turnsSinceRoundCheck >= tasks.length) {
        if (!roundSawChange) idleRounds += 1;
        else idleRounds = 0;
        turnsSinceRoundCheck = 0;
        roundSawChange = false;
      }

      const after = performance.now();
      const activeMin = activeMinCadence();
      const turnFloor = perTurnFloor(activeMin);
      if (mode === "full") {
        recordFull(task, measured.cpuMs);
        const fullFloor =
          idleRounds <= 0
            ? activeMin
            : Math.min(fullIdleFloorMs, activeMin * 2 ** Math.min(idleRounds, 4));
        const perFolderFloor = fullFloor / Math.max(1, tasks.length);
        const fullCpuWait = Math.round(measured.cpuMs / fullIdleBudget);
        nextFullAt = after + Math.min(maxWaitMs, Math.max(perFolderFloor, fullCpuWait));
        // Full-sweep CPU is already paced by `nextFullAt`; keep light turns on their own budget.
        nextDelay = turnFloor;
      } else {
        const budget = idleRounds <= 0 ? activeBudget : lightIdleBudget;
        const rawCpuWait = Math.round(measured.cpuMs / budget);
        const cpuWait = idleRounds <= 1 ? Math.min(rawCpuWait, 2_000) : rawCpuWait;
        nextDelay = Math.max(turnFloor, cpuWait);
      }
    } finally {
      running = false;
      if (tasks.length > 0) {
        scheduleAfter(focusWanted ? 0 : nextDelay);
      }
    }
  };

  return {
    add(task: ScheduledSweepTask): void {
      if (tasks.includes(task)) return;
      tasks.push(task);
      fullHistory.set(task, { at: performance.now(), cpuMs: 0 });
      idleRounds = 0;
      if (!running) scheduleAfter(0);
    },

    remove(task: ScheduledSweepTask): void {
      const idx = tasks.indexOf(task);
      if (idx === -1) return;
      tasks.splice(idx, 1);
      fullHistory.delete(task);
      if (tasks.length === 0) {
        clearTimer();
        lightCursor = 0;
        idleRounds = 0;
        turnsSinceRoundCheck = 0;
        roundSawChange = false;
        focusWanted = false;
        lastFocusFinishedAt = -Infinity;
      } else {
        lightCursor = lightCursor % tasks.length;
      }
    },

    notifyActivity(): void {
      idleRounds = 0;
      roundSawChange = true;
    },

    /**
     * Runs one full sweep round across all registered folders. Calls arriving while a focus round
     * is running or within `focusCoalesceMs` of one finishing join it without starting another.
     */
    requestCheckNow(): void {
      if (tasks.length === 0) return;
      if (focusRunning || focusWanted) return;
      if (performance.now() - lastFocusFinishedAt < focusCoalesceMs) return;
      focusWanted = true;
      if (!running) scheduleAfter(0);
    },

    size: () => tasks.length,
  };
}

/** Process-wide shared sweep scheduler so every watched folder shares one CPU budget. */
export const sharedSweepScheduler = createSweepScheduler();

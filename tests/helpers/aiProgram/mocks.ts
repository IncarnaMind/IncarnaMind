/**
 * What the app's own runner is given in place of this computer's processes and long waits (#5179).
 * A silence of minutes is over as soon as the program is known to be silent, so a hang costs a
 * test nothing, and a slow machine never reads as one.
 */
import type { ChildProcess } from "node:child_process";
import type { StallWatch } from "../../../src/main/stallWatch";

type Spawn = (
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string>; replaceEnv?: boolean },
) => Promise<ChildProcess>;

export const computer: { spawn: Spawn; environment: Record<string, string> } = {
  spawn: async () => {
    throw new Error("No program is set up.");
  },
  environment: { PATH: "" },
};

interface Watched {
  busy: () => boolean | undefined;
  stalled: () => void;
  /** Heard since minutes last passed, and how often in a row that was so. */
  heard: boolean;
  held: number;
  /** Given up on, and its run is still ending. */
  ending: boolean;
}
const stalls = new Set<Watched>();
/** So many times three minutes are the longest one request may take. */
const HELD_FOR = 5;
const budgets = new Set<{ waiting: () => boolean; over: AbortController }>();

/** Minutes pass without a word from any program: what gave up on it, or "nothing" when nobody did. */
export function minutesPass(): "stall" | "budget" | "nothing" {
  if ([...stalls].some(({ ending }) => ending)) return "nothing";
  const waiting = [...stalls].filter(({ busy }) => !busy());
  const quiet = waiting.filter(({ heard }) => !heard);
  for (const watch of quiet) {
    watch.ending = true;
    watch.stalled();
  }
  if (quiet.length > 0) return "stall";
  for (const watch of waiting) {
    watch.heard = false;
    watch.held++;
  }
  if (stalls.size === 0 || waiting.some(({ held }) => held < HELD_FOR)) return "nothing";
  const spent = [...budgets].filter(({ waiting }) => !waiting());
  for (const { over } of spent) over.abort();
  return spent.length > 0 ? "budget" : "nothing";
}

export const processes = async (original: () => Promise<object>) => ({
  ...(await original()),
  createLoginShellProcesses: () => ({
    spawn: ((...given) => computer.spawn(...given)) as Spawn,
    environment: async () => computer.environment,
  }),
});

export const stallWatch = () => ({
  stallWatch(
    stallMs: number | undefined,
    busy: () => boolean | undefined,
    stalled: () => void,
  ): StallWatch {
    const watch: Watched = { busy, stalled, heard: false, held: 0, ending: false };
    if (stallMs !== undefined) stalls.add(watch);
    return {
      heard: () => {
        watch.heard = true;
      },
      end: () => void stalls.delete(watch),
    };
  },
});

export const workingTime = async (original: () => Promise<object>) => ({
  ...(await original()),
  workingTime(_ms: number, waiting: () => boolean) {
    const budget = { waiting, over: new AbortController() };
    budgets.add(budget);
    return {
      signal: budget.over.signal,
      reset: () => undefined,
      end: () => void budgets.delete(budget),
    };
  },
});

export const checkClock = () => ({
  createCheckClock() {
    const budget = { waiting: () => false, over: new AbortController() };
    budgets.add(budget);
    return {
      signal: budget.over.signal,
      judged: () => undefined,
      end: () => void budgets.delete(budget),
    };
  },
});

/** The stand-in has no pid, so its tree is itself. */
export const execution = async (original: () => Promise<object>) => ({
  ...(await original()),
  stopProcessTree: (child: ChildProcess) => void child.kill("SIGKILL"),
});

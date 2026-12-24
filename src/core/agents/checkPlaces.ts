/** The most programs all the checks running may use side by side, where the host names no other. */
const MOST_PROGRAMS = 8;
const GIB = 1024 ** 3;

/**
 * The most programs for a computer with this much memory: one takes about 340 MB (Claude Code,
 * measured), and a meeting may be recording beside them (#5048).
 */
export const checkProgramsAtOnce = (memoryBytes: number): number =>
  memoryBytes <= 8 * GIB ? 4 : MOST_PROGRAMS;

/** About as many sentences as one run judges in good time; the most runs one check starts. */
const SENTENCES_A_RUN = 15;
export const MOST_RUNS = 4;
/** The most programs a check runs beside those while one hands on to the next (#4036). */
const MOST_HANDING_ON = 2;

interface PlacedCheck {
  /** Whether another program beside those it runs would help it now: never once it was stopped. */
  helps(): boolean;
  start(): void;
}

export interface CheckPlace {
  /** The check has about `sentences` to judge, so it wants a program for each few of them. */
  needs(sentences: number): void;
  /** Whether one more program may start to go on where another of the check's leaves off. */
  roomToHandOn(): boolean;
  taken(handedOn?: boolean): void;
  given(): void;
  leave(): void;
}

/**
 * The places of the User's AI programs the running checks share (#5048). A check starts its first
 * program without asking, so none waits as a whole; `fill` starts the ones beside it while fewer
 * than `most` run in all, each for the check with the fewest running.
 */
export function createCheckPlaces(most = MOST_PROGRAMS) {
  const checks = new Set<PlacedCheck & { running: number; started: number; wanted: number }>();
  const full = () => [...checks].reduce((sum, each) => sum + each.running, 0) >= most;
  const fill = () => {
    for (;;) {
      if (full()) return;
      const fewestFirst = [...checks].sort((a, b) => a.running - b.running);
      const next = fewestFirst.find((each) => each.started < each.wanted && each.helps());
      if (!next) return;
      next.start();
    }
  };
  return {
    fill,
    join(check: PlacedCheck): CheckPlace {
      const joined = { ...check, running: 0, started: 0, wanted: 0 };
      checks.add(joined);
      return {
        needs(sentences) {
          joined.wanted = Math.min(MOST_RUNS, Math.ceil(sentences / SENTENCES_A_RUN));
          fill();
        },
        roomToHandOn: () => !full() && joined.running < joined.wanted + MOST_HANDING_ON,
        taken(handedOn = false) {
          joined.running += 1;
          if (!handedOn) joined.started += 1;
        },
        given() {
          joined.running -= 1;
        },
        leave() {
          checks.delete(joined);
        },
      };
    },
  };
}

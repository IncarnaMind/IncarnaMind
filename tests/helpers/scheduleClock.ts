import type { ScheduleClock } from "../../src/main/updateSchedule";

const settle = () => new Promise<void>((done) => setImmediate(done));

/** A clock whose time moves only when the test says, firing what falls due. */
export function fakeClock(random = 0) {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: ScheduleClock = {
    now: () => now,
    setTimeout(run, ms) {
      const id = next++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (id) => void timers.delete(id as number),
    random: () => random,
  };
  return {
    clock,
    /** Time passes with the app awake: timers fire. */
    async pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= end);
        if (due.length === 0) break;
        const [id, timer] = due.reduce((a, b) => (b[1].at < a[1].at ? b : a));
        timers.delete(id);
        now = timer.at;
        timer.run();
        await settle();
      }
      now = end;
    },
    /** Time passes asleep: no timer fires until the app wakes. */
    sleep(ms: number) {
      now += ms;
    },
  };
}

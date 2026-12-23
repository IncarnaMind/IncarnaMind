import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { workingTime } from "../../src/main/ownAiWorkingTime";
import { stallWatch } from "../../src/main/stallWatch";

const MINUTE = 60_000;
let clock = 0;

beforeEach(() => {
  clock = 0;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.spyOn(performance, "now").mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const work = (ms: number) => {
  for (let done = 0; done < ms; done += 250) {
    clock += 250;
    vi.advanceTimersByTime(250);
  }
};
/** As on a Mac and on Windows: the clock goes on, and no timer fires until it wakes. */
const sleep = (ms: number) => {
  clock += ms;
};

// protects=an hour's sleep ends no run as stalled, and the silence after it still does; fails_when=the watch counts the time asleep, or never ends a run again after it
it("doesn't take the computer's sleep for a stall", () => {
  const stalled = vi.fn();
  const watch = stallWatch(5 * MINUTE, () => false, stalled);
  work(2 * MINUTE);
  sleep(60 * MINUTE);
  work(2 * MINUTE);
  expect(stalled).not.toHaveBeenCalled();
  work(1.5 * MINUTE);
  expect(stalled).toHaveBeenCalled();
  watch.end();
});

// protects=a word that comes in right after waking starts the count again as any other does; fails_when=the sleep is added to the time it was heard at, so the run could stay silent for as long as the computer slept
it("still ends a run that goes silent after its first word on waking", () => {
  const stalled = vi.fn();
  const watch = stallWatch(5 * MINUTE, () => false, stalled);
  work(MINUTE);
  sleep(60 * MINUTE);
  watch.heard();
  work(4.5 * MINUTE);
  expect(stalled).not.toHaveBeenCalled();
  work(MINUTE);
  expect(stalled).toHaveBeenCalled();
  watch.end();
});

// protects=a request keeps the rest of its working time through a sleep; fails_when=workingTime counts the time asleep and aborts the request on waking
it("doesn't count the computer's sleep as the request's working time", () => {
  const worked = workingTime(10 * MINUTE, () => false);
  work(4 * MINUTE);
  sleep(60 * MINUTE);
  work(5 * MINUTE);
  expect(worked.signal.aborted).toBe(false);
  work(2 * MINUTE);
  expect(worked.signal.aborted).toBe(true);
  worked.end();
});

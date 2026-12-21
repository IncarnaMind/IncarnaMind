import { expect, test, vi } from "vitest";
import {
  CHECK_EVERY_MS,
  CHECK_SPREAD_MS,
  scheduleUpdateChecks,
} from "../../src/main/updateSchedule";
import { fakeClock } from "../helpers/scheduleClock";

const HOUR = 60 * 60_000;

const settle = () => new Promise<void>((done) => setImmediate(done));

function schedule(
  options: { on?: () => boolean; random?: number; check?: () => Promise<void> } = {},
) {
  const time = fakeClock(options.random);
  const check = vi.fn(options.check ?? (async () => undefined));
  const failed = vi.fn();
  const checks = scheduleUpdateChecks({
    check,
    enabled: async () => options.on?.() ?? true,
    failed,
    clock: time.clock,
  });
  return { time, check, failed, checks };
}

test("checks at start, then six hours and a few random minutes later, not sooner", async () => {
  const { time, check, checks } = schedule({ random: 0.5 });
  checks.start();
  await settle();
  expect(check).toHaveBeenCalledTimes(1);
  await time.pass(CHECK_EVERY_MS - 1);
  expect(check).toHaveBeenCalledTimes(1);
  await time.pass(CHECK_SPREAD_MS / 2);
  expect(check).toHaveBeenCalledTimes(1);
  await time.pass(1);
  expect(check).toHaveBeenCalledTimes(2);
  await time.pass(24 * HOUR);
  expect(check).toHaveBeenCalledTimes(5);
});

test("waking after a long sleep checks at once, a short one waits for the next turn", async () => {
  const { time, check, checks } = schedule();
  checks.start();
  await settle();
  time.sleep(2 * HOUR);
  checks.due();
  await settle();
  expect(check).toHaveBeenCalledTimes(1);
  time.sleep(10 * HOUR);
  checks.due();
  checks.due();
  await settle();
  expect(check).toHaveBeenCalledTimes(2);
  await time.pass(CHECK_EVERY_MS - 1);
  expect(check).toHaveBeenCalledTimes(2);
  await time.pass(CHECK_SPREAD_MS + 1);
  expect(check).toHaveBeenCalledTimes(3);
});

test("never two checks at once: one still downloading holds the next back", async () => {
  const download = Promise.withResolvers<void>();
  const { time, check, checks } = schedule({ check: () => download.promise });
  checks.start();
  await settle();
  time.sleep(12 * HOUR);
  checks.due();
  await time.pass(12 * HOUR);
  expect(check).toHaveBeenCalledTimes(1);
  download.resolve();
  await settle();
  await time.pass(CHECK_EVERY_MS + CHECK_SPREAD_MS);
  expect(check).toHaveBeenCalledTimes(2);
});

test("with automatic checks off nothing is checked, also when switched off or on while open", async () => {
  let on = false;
  const { time, check, checks } = schedule({ on: () => on });
  checks.start();
  await time.pass(24 * HOUR);
  checks.due();
  await settle();
  expect(check).not.toHaveBeenCalled();

  on = true;
  checks.due();
  await settle();
  expect(check).toHaveBeenCalledTimes(1);

  on = false;
  await time.pass(24 * HOUR);
  time.sleep(24 * HOUR);
  checks.due();
  await settle();
  expect(check).toHaveBeenCalledTimes(1);
});

test("a failed check says nothing and waits for the next turn", async () => {
  const offline = new Error("getaddrinfo ENOTFOUND github.com");
  let calls = 0;
  const { time, check, failed, checks } = schedule({
    check: async () => {
      calls += 1;
      if (calls === 1) throw offline;
    },
  });
  checks.start();
  await settle();
  expect(failed).toHaveBeenCalledExactlyOnceWith(offline);
  checks.due();
  await time.pass(CHECK_EVERY_MS - 1);
  expect(check).toHaveBeenCalledTimes(1);
  await time.pass(CHECK_SPREAD_MS + 1);
  expect(check).toHaveBeenCalledTimes(2);
  expect(failed).toHaveBeenCalledOnce();
});

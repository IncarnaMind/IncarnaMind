import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createProgressThrottle,
  hasPendingInLinkedFolder,
} from "../../src/core/documents/progressThrottle";
import type { Database } from "../../src/core/storage";

describe("createProgressThrottle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("coalesces repeated schedule calls to intervalMs and flushes immediately on completion", () => {
    let calls = 0;
    const throttle = createProgressThrottle(() => {
      calls++;
    }, 250);

    throttle.schedule();
    throttle.schedule();
    expect(calls).toBe(0);

    vi.advanceTimersByTime(249);
    expect(calls).toBe(0);

    // Final file finishes before the 250 ms throttle expires: flush announces at once and cancels the timer.
    throttle.flush();
    expect(calls).toBe(1);

    vi.advanceTimersByTime(500);
    expect(calls).toBe(1);
  });

  test("cancel drops a scheduled announcement", () => {
    let calls = 0;
    const throttle = createProgressThrottle(() => {
      calls++;
    }, 250);
    throttle.schedule();
    throttle.cancel();
    vi.advanceTimersByTime(500);
    expect(calls).toBe(0);
  });
});

describe("hasPendingInLinkedFolder", () => {
  const fakeDb = (hasRow: boolean) =>
    ({
      get: vi.fn(() => (hasRow ? { 1: 1 } : undefined)),
    }) as unknown as Database;

  test("returns true without querying while files are still pending insertion", () => {
    const db = fakeDb(false);
    expect(hasPendingInLinkedFolder(db, "lf-1", 2, "('ready', 'no-text', 'failed')")).toBe(true);
    expect(db.get).not.toHaveBeenCalled();
  });

  test("returns true while any live non-missing Document is unprocessed and false once all are processed", () => {
    expect(
      hasPendingInLinkedFolder(fakeDb(true), "lf-1", 0, "('ready', 'no-text', 'failed')"),
    ).toBe(true);
    expect(
      hasPendingInLinkedFolder(fakeDb(false), "lf-1", 0, "('ready', 'no-text', 'failed')"),
    ).toBe(false);
  });
});

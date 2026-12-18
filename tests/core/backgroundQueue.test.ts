import { describe, expect, test } from "vitest";
import {
  type BackgroundCall,
  type BackgroundJob,
  createBackgroundQueue,
} from "../../src/core/backgroundQueue";
import { type FlowTag, flowNow, inFlow } from "../../src/core/timing/flows";
import { enableBackgroundTaggingForTests } from "../helpers/core";

enableBackgroundTaggingForTests();

/** Lets every promise chain started so far run to its end. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A job the test ends by hand. Like a model call, a run stops when its signal aborts. */
interface TestJob extends BackgroundJob {
  /** Each run's call, in order. */
  readonly calls: BackgroundCall[];
  /** Ends the run in progress. */
  finish(): void;
  /** Makes the run in progress fail. */
  fail(error: Error): void;
}

/**
 * A job named `name` that writes what happens to it into `log`. `local`: it
 * says at once that its model call goes to a server on this computer.
 */
function testJob(log: string[], kind: string, name: string, { local = false } = {}): TestJob {
  const calls: BackgroundCall[] = [];
  let end: { resolve(): void; reject(error: unknown): void } | null = null;
  return {
    kind,
    calls,
    run(call) {
      calls.push(call);
      log.push(`${name} started`);
      if (local) call.runsLocally();
      return new Promise<void>((resolve, reject) => {
        const aborted = () => {
          log.push(`${name} aborted`);
          reject(call.signal.reason);
        };
        if (call.signal.aborted) {
          aborted();
          return;
        }
        call.signal.addEventListener("abort", aborted, { once: true });
        end = {
          resolve: () => {
            log.push(`${name} done`);
            resolve();
          },
          reject,
        };
      });
    },
    finish: () => end?.resolve(),
    fail: (error) => end?.reject(error),
  };
}

/** A queue that fails the test on any error it reports, unless `errors` collects them. */
function queueFor(errors?: unknown[]) {
  return createBackgroundQueue({
    reportError: (error) => {
      if (!errors) throw error;
      errors.push(error);
    },
  });
}

describe("The background model queue", () => {
  // protects=a job that starts as an Answer ends runs in no flow, so its requests aren't timed as that Answer's (#1624 review: tagging showed under the Answer's flow); fails_when=the job runs in the flow that let it start; no_claim=the timing records, which tests/core/aiTimings.test.ts covers.
  test("a job that starts as an Answer ends isn't that Answer's", async () => {
    const queue = createBackgroundQueue({ reportError: () => {} });
    const seen: (FlowTag | null)[] = [];
    queue.setAnswering(true);
    queue.add({
      kind: "tagging",
      run: async () => {
        seen.push(flowNow());
      },
    });
    inFlow("question", () => queue.setAnswering(false));
    await settle();
    expect(seen).toEqual([null]);
  });

  test("jobs run one at a time, in the order queued, whatever their kind", async () => {
    const log: string[] = [];
    const queue = queueFor();
    const tagA = testJob(log, "tagging", "tag A");
    const classify1 = testJob(log, "classification", "classify 1");
    const tagB = testJob(log, "tagging", "tag B");
    const classify2 = testJob(log, "classification", "classify 2");
    for (const job of [tagA, classify1, tagB, classify2]) queue.add(job);

    expect(log).toEqual(["tag A started"]);
    for (const job of [tagA, classify1, tagB, classify2]) {
      await settle();
      job.finish();
    }
    await settle();

    expect(log).toEqual([
      "tag A started",
      "tag A done",
      "classify 1 started",
      "classify 1 done",
      "tag B started",
      "tag B done",
      "classify 2 started",
      "classify 2 done",
    ]);
  });

  test("a job that fails, or throws, is reported, and the next one runs", async () => {
    const log: string[] = [];
    const errors: unknown[] = [];
    const queue = queueFor(errors);
    const failing = testJob(log, "tagging", "tag A");
    const throwing: BackgroundJob = {
      kind: "classification",
      run: () => {
        throw new Error("Not even started.");
      },
    };
    const next = testJob(log, "tagging", "tag B");
    for (const job of [failing, throwing, next]) queue.add(job);

    failing.fail(new Error("The model is down."));
    await settle();

    expect(errors).toEqual([new Error("The model is down."), new Error("Not even started.")]);
    expect(log).toEqual(["tag A started", "tag B started"]);
  });

  test("while an Answer is being written, no job starts; they run once none is", async () => {
    const log: string[] = [];
    const queue = queueFor();
    queue.setAnswering(true);
    const tagA = testJob(log, "tagging", "tag A", { local: true });
    const classify1 = testJob(log, "classification", "classify 1");
    queue.add(tagA);
    queue.add(classify1);
    await settle();
    expect(log).toEqual([]);

    queue.setAnswering(false);
    await settle();
    expect(log).toEqual(["tag A started"]);
    tagA.finish();
    await settle();
    expect(log).toEqual(["tag A started", "tag A done", "classify 1 started"]);
  });

  test("an Answer starting aborts a job in flight on a local model server; it runs again first once the Answer is done", async () => {
    const log: string[] = [];
    const queue = queueFor();
    const tagA = testJob(log, "tagging", "tag A", { local: true });
    const classify1 = testJob(log, "classification", "classify 1");
    queue.add(tagA);
    queue.add(classify1);

    queue.setAnswering(true);
    await settle();
    expect(log).toEqual(["tag A started", "tag A aborted"]);
    expect(tagA.calls[0]?.gaveWay).toBe(true);

    queue.setAnswering(false);
    await settle();
    // Queued again at the front: before the job that was waiting behind it.
    expect(log).toEqual(["tag A started", "tag A aborted", "tag A started"]);
    expect(tagA.calls[1]?.gaveWay).toBe(false);
    tagA.finish();
    await settle();
    expect(log.slice(3)).toEqual(["tag A done", "classify 1 started"]);
  });

  test("a job in flight on a cloud provider finishes while the Answer is written; the next waits for it", async () => {
    const log: string[] = [];
    const queue = queueFor();
    const tagA = testJob(log, "tagging", "tag A");
    const classify1 = testJob(log, "classification", "classify 1");
    queue.add(tagA);
    queue.add(classify1);

    queue.setAnswering(true);
    await settle();
    expect(tagA.calls[0]?.signal.aborted).toBe(false);
    tagA.finish();
    await settle();
    expect(log).toEqual(["tag A started", "tag A done"]);

    queue.setAnswering(false);
    await settle();
    expect(log).toEqual(["tag A started", "tag A done", "classify 1 started"]);
  });

  test("a job that finds its call goes to a local server while an Answer is written gives way at once", async () => {
    const log: string[] = [];
    const queue = queueFor();
    const tagA = testJob(log, "tagging", "tag A");
    queue.add(tagA);
    queue.setAnswering(true);
    await settle();
    expect(log).toEqual(["tag A started"]);

    // E.g. it was still choosing its model when the Answer started.
    tagA.calls[0]?.runsLocally();
    await settle();
    expect(log).toEqual(["tag A started", "tag A aborted"]);

    queue.setAnswering(false);
    await settle();
    expect(tagA.calls).toHaveLength(2);
  });

  test("while a Meeting records, no job starts and a local one in flight gives way; they go on once it pauses or stops", async () => {
    const log: string[] = [];
    const queue = queueFor();
    const tagA = testJob(log, "tagging", "tag A", { local: true });
    const classify1 = testJob(log, "classification", "classify 1");
    queue.add(tagA);
    queue.add(classify1);

    queue.setRecording(true);
    await settle();
    expect(log).toEqual(["tag A started", "tag A aborted"]);
    // An Answer ending while the Meeting still records starts nothing.
    queue.setAnswering(true);
    queue.setAnswering(false);
    await settle();
    expect(log).toHaveLength(2);

    queue.setRecording(false);
    await settle();
    expect(log).toEqual(["tag A started", "tag A aborted", "tag A started"]);
    tagA.finish();
    await settle();
    expect(log.slice(3)).toEqual(["tag A done", "classify 1 started"]);
  });

  test("closing aborts the job in flight and drops the rest", async () => {
    const log: string[] = [];
    const queue = queueFor();
    const tagA = testJob(log, "tagging", "tag A", { local: true });
    const classify1 = testJob(log, "classification", "classify 1");
    queue.add(tagA);
    queue.add(classify1);

    queue.close();
    queue.setAnswering(true);
    queue.setAnswering(false);
    queue.add(testJob(log, "tagging", "tag B"));
    await settle();

    expect(log).toEqual(["tag A started", "tag A aborted"]);
    expect(tagA.calls[0]?.gaveWay).toBe(false);
  });
});

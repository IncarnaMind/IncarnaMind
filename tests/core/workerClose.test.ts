import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { closeWorkerThread } from "../../src/core/workerClose";
import { createTempDataFolder, startCore } from "../helpers/core";

const EXAMPLES = resolve(__dirname, "../../resources/examples");

afterEach(() => {
  vi.useRealTimers();
});

describe("closeWorkerThread", () => {
  test("asks the worker to close cleanly, unrefs it, and skips terminate once it exits", () => {
    vi.useFakeTimers();
    const emitter = new EventEmitter();
    const messages: unknown[] = [];
    const unref = vi.fn();
    const terminate = vi.fn(async () => 0);

    closeWorkerThread({
      postMessage: (value) => {
        messages.push(value);
      },
      terminate,
      unref,
      once: (event, listener) => emitter.once(event, listener),
    });

    expect(unref).toHaveBeenCalledTimes(1);
    expect(messages).toEqual([{ close: true }]);
    emitter.emit("exit", 0);
    vi.advanceTimersByTime(10_000);
    expect(terminate).not.toHaveBeenCalled();
  });

  test("falls back to terminate if a hung worker never exits", () => {
    vi.useFakeTimers();
    const emitter = new EventEmitter();
    const terminate = vi.fn(async () => 0);

    closeWorkerThread({
      postMessage: () => undefined,
      terminate,
      unref: () => undefined,
      once: (event, listener) => emitter.once(event, listener),
    });

    expect(terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_000);
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  test("falls back to terminate immediately if postMessage throws", () => {
    const emitter = new EventEmitter();
    const terminate = vi.fn(async () => 0);

    closeWorkerThread({
      postMessage: () => {
        throw new Error("port closed");
      },
      terminate,
      unref: () => undefined,
      once: (event, listener) => emitter.once(event, listener),
    });

    expect(terminate).toHaveBeenCalledTimes(1);
  });
});

describe("core.close() while background work is in flight", () => {

  test("closing core mid-processing of example documents exits cleanly", async () => {
    for (let round = 0; round < 3; round += 1) {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir, {
        paths: { dataDir, examples: EXAMPLES },
        systemLanguages: () => ["en-US"],
      });
      await core.createExamples();
      await new Promise((done) => setTimeout(done, 30));
      core.close();
    }
  });
});

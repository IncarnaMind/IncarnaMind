import type { AcpPrewarmRequest, AcpPrewarmResult, AcpSharedServerPool } from "./acpPoolPrograms";

interface SharedStart {
  readonly startedWith: string;
  readonly result: Promise<AcpPrewarmResult>;
  readonly abort: AbortController;
  waiting: number;
  replaced?: boolean;
}

const FAILED: AcpPrewarmResult = { kind: "failed" };

/**
 * A Note's first typed character checks its program, and for a pooled program that check starts
 * the server the Send then uses (#4392). A prewarm asked while another one starts for the same
 * conversation's lease with exactly the same request waits for that start instead of starting a second server;
 * with anything changed, the older start stops and this one starts. A start stops only once every
 * caller waiting for it has stopped, and a caller that joined a start that failed starts once
 * itself, as it would have alone.
 */
export function joinPrewarms<T extends Pick<AcpSharedServerPool, "prewarm">>(pool: T): T {
  const starting = new Map<string, SharedStart>();
  const prewarmAlone = pool.prewarm.bind(pool);

  const stop = (slot: string, start: SharedStart) => {
    start.abort.abort();
    if (starting.get(slot) === start) starting.delete(slot);
  };

  const wait = async (slot: string, start: SharedStart, signal?: AbortSignal) => {
    start.waiting += 1;
    const left = Promise.withResolvers<AcpPrewarmResult>();
    const leave = () => {
      start.waiting -= 1;
      if (start.waiting === 0) stop(slot, start);
      left.resolve(FAILED);
    };
    signal?.addEventListener("abort", leave, { once: true });
    try {
      return await Promise.race([start.result, left.promise]);
    } finally {
      signal?.removeEventListener("abort", leave);
    }
  };

  const prewarm = async (
    request: AcpPrewarmRequest,
    joinedOnce = false,
  ): Promise<AcpPrewarmResult> => {
    const { signal, ...rest } = request;
    if (signal?.aborted) return FAILED;
    const slot = JSON.stringify([rest.client, rest.leaseKey, rest.conversationKey ?? null]);
    const startedWith = JSON.stringify(rest);
    const running = starting.get(slot);
    if (running?.startedWith === startedWith) {
      const joined = await wait(slot, running, signal);
      // A start a newer request replaced did not fail: the newest keeps its start.
      if (joined.kind !== "failed" || signal?.aborted || joinedOnce || running.replaced) {
        return joined;
      }
      return prewarm(request, true);
    }
    if (running) {
      running.replaced = true;
      stop(slot, running);
    }
    const abort = new AbortController();
    const result = prewarmAlone({ ...rest, signal: abort.signal });
    const start: SharedStart = { startedWith, result, abort, waiting: 0 };
    starting.set(slot, start);
    const done = () => {
      if (starting.get(slot) === start) starting.delete(slot);
    };
    void result.then(done, done);
    return wait(slot, start, signal);
  };
  pool.prewarm = (request) => prewarm(request);
  return pool;
}

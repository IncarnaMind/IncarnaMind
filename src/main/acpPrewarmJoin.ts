import type { AcpPrewarmRequest, AcpPrewarmResult, AcpSharedServerPool } from "./acpPoolPrograms";

interface SharedStart {
  readonly result: Promise<AcpPrewarmResult>;
  readonly abort: AbortController;
  waiting: number;
}

/**
 * A Note's first typed character checks its program, and for a pooled program that check starts
 * the server the Send then uses (#4392). A prewarm asked while another one starts with exactly the
 * same request waits for that start instead of starting a second server. The start stops only once
 * every caller waiting for it has stopped, and a caller whose shared start failed starts once
 * itself, as it would have alone.
 */
export function joinPrewarms<T extends Pick<AcpSharedServerPool, "prewarm">>(pool: T): T {
  const starting = new Map<string, SharedStart>();
  const prewarmAlone = pool.prewarm.bind(pool);

  const wait = async (start: SharedStart, signal?: AbortSignal): Promise<AcpPrewarmResult> => {
    start.waiting += 1;
    const left = Promise.withResolvers<AcpPrewarmResult>();
    const leave = () => {
      start.waiting -= 1;
      if (start.waiting === 0) start.abort.abort();
      left.resolve({ kind: "failed" });
    };
    signal?.addEventListener("abort", leave, { once: true });
    try {
      return await Promise.race([start.result, left.promise]);
    } finally {
      signal?.removeEventListener("abort", leave);
    }
  };

  pool.prewarm = async (request: AcpPrewarmRequest): Promise<AcpPrewarmResult> => {
    const { signal, ...startedWith } = request;
    if (signal?.aborted) return { kind: "failed" };
    const key = JSON.stringify(startedWith);
    const running = starting.get(key);
    if (running) {
      const joined = await wait(running, signal);
      if (joined.kind !== "failed" || signal?.aborted) return joined;
    }
    const abort = new AbortController();
    const result = prewarmAlone({ ...startedWith, signal: abort.signal });
    const start: SharedStart = { result, abort, waiting: 0 };
    starting.set(key, start);
    const done = () => {
      if (starting.get(key) === start) starting.delete(key);
    };
    void result.then(done, done);
    return wait(start, signal);
  };
  return pool;
}

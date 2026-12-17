/**
 * A prewarm asked while the typed check's start of the same server is under way joins it (#4392):
 * only with exactly the same request, never ended by the caller that started it, stopped only once
 * nobody waits for it, retried once by a caller whose joined start failed, and stopped with the app.
 */
import { describe, expect, it } from "vitest";
import type { AcpPrewarmRequest, AcpPrewarmResult } from "../../src/main/acpPoolPrograms";
import { joinPrewarms } from "../../src/main/acpPrewarmJoin";

/** A pool whose starts end when told; a start whose signal aborts kills its process and fails. */
function scriptedPool() {
  const starts: {
    request: AcpPrewarmRequest;
    finish: (result: AcpPrewarmResult) => void;
    alive: boolean;
  }[] = [];
  const pool = joinPrewarms({
    prewarm: (request: AcpPrewarmRequest) => {
      const done = Promise.withResolvers<AcpPrewarmResult>();
      const start = { request, finish: done.resolve, alive: true };
      starts.push(start);
      request.signal?.addEventListener("abort", () => {
        start.alive = false;
        done.resolve({ kind: "failed" });
      });
      return done.promise;
    },
  });
  return { pool, starts };
}

const request = (signal?: AbortSignal, changed: Partial<AcpPrewarmRequest> = {}) => ({
  client: "opencode" as const,
  path: "/bin/opencode",
  cwd: "/kept",
  server: { command: "node", args: ["mcp.js"], env: { SHARED: "folder-a" } },
  leaseKey: "lease-1",
  conversationKey: "conversation-1",
  instructions: "Read the files.",
  version: "1.4.0",
  processes: "noted",
  ...(signal && { signal }),
  ...changed,
});

const READY: AcpPrewarmResult = { kind: "ready", version: "1.4.0" };
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a prewarm joining one already starting (#4392)", () => {
  it("joins only exactly the same start: one server for the typed check and the Send", async () => {
    const { pool, starts } = scriptedPool();
    const typed = pool.prewarm(request(new AbortController().signal));
    const send = pool.prewarm(request(new AbortController().signal));
    starts[0]?.finish(READY);

    expect(await typed).toEqual(READY);
    expect(await send).toEqual(READY);
    expect(starts).toHaveLength(1);
  });

  it.each([
    ["the program path", { path: "/opt/opencode" }],
    ["its arguments", { server: { command: "node", args: ["mcp.js", "--new"], env: {} } }],
    ["its environment", { server: { command: "node", args: ["mcp.js"], env: { SHARED: "b" } } }],
    ["its folder", { cwd: "/elsewhere" }],
    ["what it shares", { instructions: "Read the other files." }],
  ])(
    "with %s changed, the Send starts its own server and the older one closes",
    async (_, changed) => {
      const { pool, starts } = scriptedPool();
      const typed = pool.prewarm(request(new AbortController().signal));
      const send = pool.prewarm(request(new AbortController().signal, changed));
      starts[1]?.finish(READY);

      expect(await send).toEqual(READY);
      expect(await typed).toEqual({ kind: "failed" });
      expect(starts).toHaveLength(2);
      expect(starts[0]?.alive).toBe(false);
      expect(starts[1]?.alive).toBe(true);
    },
  );

  it("a start replaced while two callers wait: neither starts it again, and the newest is left", async () => {
    const { pool, starts } = scriptedPool();
    const typed = pool.prewarm(request(new AbortController().signal));
    const send = pool.prewarm(request(new AbortController().signal));
    const moved = pool.prewarm(request(new AbortController().signal, { cwd: "/elsewhere" }));

    expect(await typed).toEqual({ kind: "failed" });
    expect(await send).toEqual({ kind: "failed" });
    await settled();
    starts[1]?.finish(READY);
    expect(await moved).toEqual(READY);
    expect(starts).toHaveLength(2);
    expect(starts.map((each) => each.alive)).toEqual([false, true]);
    expect(starts[1]?.request.cwd).toBe("/elsewhere");
  });

  it("the typed check ending never ends the Send's start; the last to leave stops it", async () => {
    const { pool, starts } = scriptedPool();
    const typedEnds = new AbortController();
    const typed = pool.prewarm(request(typedEnds.signal));
    const sendStops = new AbortController();
    const send = pool.prewarm(request(sendStops.signal));

    typedEnds.abort();
    expect(await typed).toEqual({ kind: "failed" });
    expect(starts[0]?.alive).toBe(true);
    starts[0]?.finish(READY);
    expect(await send).toEqual(READY);

    const { pool: other, starts: otherStarts } = scriptedPool();
    const first = new AbortController();
    const second = new AbortController();
    const both = [other.prewarm(request(first.signal)), other.prewarm(request(second.signal))];
    first.abort();
    await settled();
    expect(otherStarts[0]?.alive).toBe(true);
    second.abort();
    await Promise.all(both);
    expect(otherStarts[0]?.alive).toBe(false);
  });

  it("a shared start that fails: the Send tries once itself and shows what that gives", async () => {
    const { pool, starts } = scriptedPool();
    const typed = pool.prewarm(request(new AbortController().signal));
    const send = pool.prewarm(request(new AbortController().signal));
    const again = pool.prewarm(request(new AbortController().signal));
    starts[0]?.finish({ kind: "failed" });

    expect(await typed).toEqual({ kind: "failed" });
    await settled();
    expect(starts).toHaveLength(2);
    starts[1]?.finish({ kind: "fallback" });
    expect(await send).toEqual({ kind: "fallback" });
    expect(await again).toEqual({ kind: "fallback" });
    expect(starts).toHaveLength(2);

    const { pool: alone, starts: aloneStarts } = scriptedPool();
    const only = alone.prewarm(request(new AbortController().signal));
    aloneStarts[0]?.finish({ kind: "failed" });
    expect(await only).toEqual({ kind: "failed" });
    expect(aloneStarts).toHaveLength(1);
  });

  it("a joiner's Stop returns at once, and a Send after it still gets one working server", async () => {
    const { pool, starts } = scriptedPool();
    const typed = pool.prewarm(request(new AbortController().signal));
    const stop = new AbortController();
    const send = pool.prewarm(request(stop.signal));

    stop.abort();
    expect(await send).toEqual({ kind: "failed" });
    const sendAgain = pool.prewarm(request(new AbortController().signal));
    starts[0]?.finish(READY);

    expect(await sendAgain).toEqual(READY);
    expect(await typed).toEqual(READY);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.alive).toBe(true);
  });

  it("the app closing while a start is joined leaves no process", async () => {
    const { pool, starts } = scriptedPool();
    const lifetime = new AbortController();
    const sendStops = new AbortController();
    const quitting = AbortSignal.any([sendStops.signal, lifetime.signal]);
    const typed = pool.prewarm(request(lifetime.signal));
    const send = pool.prewarm(request(quitting));

    lifetime.abort();

    expect(await Promise.all([typed, send])).toEqual([{ kind: "failed" }, { kind: "failed" }]);
    expect(starts.map((each) => each.alive)).toEqual([false]);
    expect(await pool.prewarm(request(lifetime.signal))).toEqual({ kind: "failed" });
    expect(starts).toHaveLength(1);
  });
});

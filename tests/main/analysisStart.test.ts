/**
 * Bounded-wait Python startup coordinator (#4213) and ACP trace hygiene tests:
 * - Ready in 2 s: single start, resolves ready after 2 s.
 * - Ready at 60 s: first call answers "still-starting" at 45 s without killing the start; second
 *   call joins the same in-flight start and succeeds at 60 s (15 s wait) with zero extra starts.
 * - Never ready: each call is bounded at 45 s, only one process ever starts, no pile of processes.
 * - Process dies at 10 s: first call fails immediately at 10 s with its reason; next call starts fresh.
 * - App quit during a start: terminates the starting handle and wakes waiting calls immediately.
 * - ACP program trace does not double-log `incarnamind_note` MCP calls and ignores stderr when
 *   no JSONL trace store is active.
 */
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { Logger } from "../../src/core";
import { createRequestTraceChannel } from "../../src/core/agents/requestTrace";
import {
  ANALYSIS_START_WAIT_MS,
  type AnalysisStartHandle,
  createAnalysisStartCoordinator,
  runAnalysisUntilStarted,
} from "../../src/main/analysisStart";
import { traceProgram } from "../../src/main/requestProgramTrace";
import { endedBefore, noAnalysisOutput } from "../../src/shared/analysis";
import type { AnalysisReady } from "../../src/shared/analysisWindow";

interface FakeStart {
  id: number;
  closedReasons: string[];
  handle: AnalysisStartHandle<{ id: number }>;
  resolveReady(state: AnalysisReady): void;
}

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();

  const setTimer = (fn: () => void, ms: number) => {
    const id = nextId++;
    timers.set(id, { at: now + ms, fn });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  const clearTimer = (timer: ReturnType<typeof setTimeout>) => {
    timers.delete(timer as unknown as number);
  };
  const advance = async (ms: number) => {
    const target = now + ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestAt = target + 1;
      for (const [id, entry] of timers) {
        if (entry.at <= target && entry.at < earliestAt) {
          earliestAt = entry.at;
          earliestId = id;
        }
      }
      if (earliestId === null) break;
      const entry = timers.get(earliestId);
      timers.delete(earliestId);
      now = earliestAt;
      entry?.fn();
      await Promise.resolve();
    }
    now = target;
    await Promise.resolve();
  };

  return {
    now: () => now,
    setTimer,
    clearTimer,
    advance,
    pendingTimers: () => timers.size,
  };
}

function createStartHarness() {
  const clock = createFakeClock();
  const starts: FakeStart[] = [];
  const infoEvents: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const readyCallbacks: number[] = [];

  const coordinator = createAnalysisStartCoordinator<{ id: number }>({
    waitLimitMs: ANALYSIS_START_WAIT_MS,
    log: {
      info(event, fields) {
        infoEvents.push({ event, fields });
      },
    },
    onReady(handle) {
      readyCallbacks.push(handle.value.id);
    },
    clock: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    start() {
      const id = starts.length + 1;
      const closedReasons: string[] = [];
      let isReady = false;
      let resolveReady: (state: AnalysisReady) => void = () => {};
      const ready = new Promise<AnalysisReady>((resolve) => {
        resolveReady = (state) => {
          if (state.ok) isReady = true;
          resolve(state);
        };
      });
      const fake: FakeStart = {
        id,
        closedReasons,
        resolveReady,
        handle: {
          ready,
          get isReady() {
            return isReady;
          },
          value: { id },
          close(reason) {
            closedReasons.push(reason);
          },
        },
      };
      starts.push(fake);
      return fake.handle;
    },
  });

  return { clock, starts, infoEvents, readyCallbacks, coordinator };
}

describe("Analysis bounded-wait start coordinator (#4213)", () => {
  it("uses a 45 s per-call wait limit", () => {
    expect(ANALYSIS_START_WAIT_MS).toBe(45_000);
  });

  // protects=a fast cold start (2 s) shows Starting Python and resolves ready from a single process (#4213); fails_when=a 2 s start fails, starts twice, or skips onStarting
  it("ready in 2 s: emits starting and resolves ready without extra starts", async () => {
    const h = createStartHarness();
    const phases: string[] = [];
    const call = h.coordinator.acquire(new AbortController().signal, () => phases.push("starting"));

    expect(phases).toEqual(["starting"]);
    expect(h.starts).toHaveLength(1);

    await h.clock.advance(2_000);
    h.starts[0]?.resolveReady({ ok: true });
    const result = await call;

    expect(result.kind).toBe("ready");
    if (result.kind === "ready") expect(result.sandbox.id).toBe(1);
    expect(h.starts).toHaveLength(1);
    expect(h.infoEvents).toEqual([]);
    expect(h.clock.pendingTimers()).toBe(0);
  });

  // protects=a 60 s start answers still-starting at 45 s without killing Python, and a follow-up call joins the same start and succeeds at 60 s (#4213); fails_when=the first call kills the window at 45 s or the second call spawns a second start
  it("ready at 60 s: first call answers still-starting at 45 s, second call succeeds at 60 s with one start", async () => {
    const h = createStartHarness();
    const phases1: string[] = [];
    const call1 = h.coordinator.acquire(new AbortController().signal, () =>
      phases1.push("starting"),
    );

    await h.clock.advance(45_000);
    const result1 = await call1;
    expect(phases1).toEqual(["starting"]);
    expect(result1).toEqual({ kind: "still-starting", elapsedMs: 45_000, waitLimitMs: 45_000 });
    expect(h.starts).toHaveLength(1);
    expect(h.starts[0]?.closedReasons).toEqual([]);
    expect(h.infoEvents).toEqual([
      { event: "analysis.stillStarting", fields: { waitLimitMs: 45_000, elapsedMs: 45_000 } },
    ]);

    // Second call joins the same in-flight start and finishes 15 s later at t = 60 s.
    const phases2: string[] = [];
    const call2 = h.coordinator.acquire(new AbortController().signal, () =>
      phases2.push("starting"),
    );
    expect(phases2).toEqual(["starting"]);
    expect(h.starts).toHaveLength(1);

    await h.clock.advance(15_000);
    h.starts[0]?.resolveReady({ ok: true });
    const result2 = await call2;
    expect(result2.kind).toBe("ready");
    if (result2.kind === "ready") expect(result2.sandbox.id).toBe(1);
    expect(h.starts).toHaveLength(1);
    expect(h.readyCallbacks).toEqual([1]);

    // Third call finds it warm immediately with no starting phase.
    const phases3: string[] = [];
    const result3 = await h.coordinator.acquire(new AbortController().signal, () =>
      phases3.push("starting"),
    );
    expect(result3.kind).toBe("ready");
    expect(phases3).toEqual([]);
    expect(h.starts).toHaveLength(1);
  });

  // protects=a start that never finishes bounds every call at 45 s and never piles up processes (#4213); fails_when=repeated calls hang past 45 s or spawn multiple windows
  it("never ready: every call is bounded at 45 s and only one start ever runs", async () => {
    const h = createStartHarness();

    for (let attempt = 1; attempt <= 3; attempt++) {
      const call = h.coordinator.acquire(new AbortController().signal);
      await h.clock.advance(45_000);
      const result = await call;
      expect(result).toEqual({
        kind: "still-starting",
        elapsedMs: attempt * 45_000,
        waitLimitMs: 45_000,
      });
      expect(h.starts).toHaveLength(1);
      expect(h.starts[0]?.closedReasons).toEqual([]);
    }
    expect(h.clock.pendingTimers()).toBe(0);
  });

  // protects=when the starting process dies at 10 s, the waiting call fails immediately with the reason and the next call starts once more (#4213); fails_when=a dead process waits out 45 s or blocks later calls from retrying
  it("process dies at 10 s: fails immediately and the next call starts once more", async () => {
    const h = createStartHarness();
    const call1 = h.coordinator.acquire(new AbortController().signal);

    await h.clock.advance(10_000);
    h.starts[0]?.resolveReady({ ok: false, message: "The analysis window went (crashed)." });
    const result1 = await call1;

    expect(result1).toEqual({
      kind: "failed",
      message: "The analysis window went (crashed).",
    });
    expect(h.starts).toHaveLength(1);
    expect(h.starts[0]?.closedReasons).toEqual(["closed"]);
    expect(h.clock.pendingTimers()).toBe(0);

    // Next call starts a fresh process and succeeds.
    const call2 = h.coordinator.acquire(new AbortController().signal);
    expect(h.starts).toHaveLength(2);
    await h.clock.advance(3_000);
    h.starts[1]?.resolveReady({ ok: true });
    const result2 = await call2;
    expect(result2.kind).toBe("ready");
    if (result2.kind === "ready") expect(result2.sandbox.id).toBe(2);
  });

  // protects=app quit during a start closes the in-flight window immediately, wakes any waiting call as stopped, and starts nothing after (#4213); fails_when=quit leaks a running window or leaves a call hanging
  it("app quit during a start closes the window and stops waiting calls immediately", async () => {
    const h = createStartHarness();
    const call1 = h.coordinator.acquire(new AbortController().signal);

    await h.clock.advance(5_000);
    h.coordinator.close();
    const result1 = await call1;

    expect(result1).toEqual({ kind: "stopped" });
    expect(h.starts).toHaveLength(1);
    expect(h.starts[0]?.closedReasons).toEqual(["closed"]);
    expect(h.clock.pendingTimers()).toBe(0);

    // Nothing starts after close.
    const afterClose = await h.coordinator.acquire(new AbortController().signal);
    expect(afterClose).toEqual({ kind: "stopped" });
    expect(h.starts).toHaveLength(1);
  });

  // protects=engineCheck waits through "still starting" answers by rejoining the same start until Python finishes, while returning immediately on a real start failure (#4213); fails_when=engineCheck fails on the first 45 s still-starting answer or retries after a real crash
  it("runAnalysisUntilStarted waits through still-starting answers and stops at once on a real failure", async () => {
    let now = 0;
    let calls = 0;
    const slowRuntime = {
      async run() {
        calls += 1;
        now += 45_000;
        if (calls < 3) {
          return endedBefore({
            kind: "unavailable",
            reason: "starting",
            detail: "Python is still starting.",
          });
        }
        return { end: { kind: "done" as const }, output: noAnalysisOutput(), ms: 120 };
      },
    };
    const job = { language: "python" as const, code: "1 + 1", inputs: [] };
    const ok = await runAnalysisUntilStarted(
      slowRuntime,
      job,
      new AbortController().signal,
      4 * 60_000,
      () => now,
    );
    expect(ok.end).toEqual({ kind: "done" });
    expect(calls).toBe(3);

    // Real failure returns immediately without retrying.
    let failedCalls = 0;
    const deadRuntime = {
      async run() {
        failedCalls += 1;
        return endedBefore({
          kind: "unavailable",
          reason: "start",
          detail: "The analysis window went (crashed).",
        });
      },
    };
    const failed = await runAnalysisUntilStarted(
      deadRuntime,
      job,
      new AbortController().signal,
      4 * 60_000,
      () => now,
    );
    expect(failed.end).toMatchObject({ kind: "unavailable", reason: "start" });
    expect(failedCalls).toBe(1);
  });
});

describe("traceProgram ACP & stderr hygiene (#4213)", () => {
  // protects=when timing logs run without a JSONL trace store (e.g. Antigravity), traceProgram does not double-log our MCP server calls as request.program, emits one line per step across streamed chunks, and does not attach stderr listeners (#4213); fails_when=incarnamind_note calls log both request.tool and request.program or stderr attaches without recording
  it("skips incarnamind_note MCP tools in acp() and attaches no stderr listener when recording is false", () => {
    const entries: Array<{ event: string; fields?: Record<string, unknown> }> = [];
    const log: Logger = {
      info(event, fields) {
        entries.push({ event, fields });
      },
      warn() {},
      error() {},
    };
    const stop = new AbortController();
    const channel = createRequestTraceChannel(
      {
        log,
        conversationId: "conv-1",
        program: "antigravity",
        mode: "default",
      },
      "turn-1",
      stop.signal,
    );
    expect(channel.recording).toBe(false);

    const program = traceProgram("acp", channel);
    expect(program).toBeDefined();

    // No stderr buffering attaches when no JSONL trace store is active.
    const fakeStderr = new EventEmitter();
    const fakeChild = { stderr: fakeStderr } as unknown as ChildProcess;
    expect(program?.stderr(fakeChild)).toBeUndefined();
    expect(fakeStderr.listenerCount("data")).toBe(0);

    program?.send({ jsonrpc: "2.0", id: 1, method: "session/prompt", params: {} });

    // Twenty streamed chunks produce only ONE request.firstText and ONE request.model line.
    for (let i = 0; i < 20; i += 1) {
      program?.receive({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "s-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "msg-1",
            content: { type: "text", text: `chunk ${i} secret words` },
          },
        },
      });
    }

    // Our own MCP tool with double-underscore prefix must only call firstTool, never request.program.
    program?.receive({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "mcp__incarnamind_note__run_analysis-1-1",
          name: "mcp__incarnamind_note__run_analysis",
          status: "completed",
        },
      },
    });

    // External tool call logs one request.program line when completed.
    program?.receive({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "ext-1",
          name: "shell",
          status: "in_progress",
        },
      },
    });
    program?.receive({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "ext-1",
          name: "shell",
          status: "completed",
        },
      },
    });

    channel.close("landed");

    expect(entries.filter((e) => e.event === "request.start")).toHaveLength(1);
    expect(entries.filter((e) => e.event === "request.firstText")).toHaveLength(1);
    expect(entries.filter((e) => e.event === "request.firstTool")).toHaveLength(1);
    expect(entries.filter((e) => e.event === "request.model")).toHaveLength(1);
    const programLogs = entries.filter((e) => e.event === "request.program");
    expect(programLogs).toHaveLength(1);
    expect(programLogs[0]?.fields).toMatchObject({ name: "shell", outcome: "ok" });
    expect(entries.filter((e) => e.event === "request.end")).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain("secret words");
  });
});

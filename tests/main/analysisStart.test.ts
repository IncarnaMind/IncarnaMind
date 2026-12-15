import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createRequestTraceChannel } from "../../src/core/agents/requestTrace";
import {
  ANALYSIS_START_COOLDOWN_MS,
  ANALYSIS_START_LIMIT_MS,
  createAnalysisStartCooldown,
} from "../../src/main/analysisStart";
import { traceProgram } from "../../src/main/requestProgramTrace";

describe("Analysis startup timeout, cooldown, and ACP trace logging (#4213)", () => {
  // protects=a failed Python start activates a bounded cooldown so an immediate second run_analysis fails at once instead of stalling a second full timeout, then retries cleanly after cooldown or close (#4213); fails_when=a second call waits again immediately or stays blocked forever after cooldown/clear
  it("fails immediate retries at once during cooldown and retries after cooldown or clear", () => {
    let now = 10_000;
    const cooldown = createAnalysisStartCooldown(ANALYSIS_START_COOLDOWN_MS, () => now);
    expect(cooldown.active()).toBeNull();
    expect(ANALYSIS_START_LIMIT_MS).toBeLessThan(120_000);

    cooldown.recordFailure("Python didn't start in time.");
    expect(cooldown.active()).toEqual({
      message: "Python didn't start in time.",
      retryInMs: ANALYSIS_START_COOLDOWN_MS,
    });

    now += 60_000;
    expect(cooldown.active()).toEqual({
      message: "Python didn't start in time.",
      retryInMs: ANALYSIS_START_COOLDOWN_MS - 60_000,
    });

    // Once cooldown expires, the next call tries starting Python again.
    now += ANALYSIS_START_COOLDOWN_MS;
    expect(cooldown.active()).toBeNull();

    // Closing or a successful start clears an active cooldown immediately.
    cooldown.recordFailure("The analysis page didn't load (-2): ERR_FAILED");
    expect(cooldown.active()?.message).toBe("The analysis page didn't load (-2): ERR_FAILED");
    cooldown.clear();
    expect(cooldown.active()).toBeNull();
  });

  // protects=ACP traceProgram logs one line per step (never per chunk), skips stderr buffering when no JSONL trace store is open, and never double-logs IncarnaMind's own mcp__incarnamind_note__ Tools as program steps (#4213); fails_when=chunks spam log lines, stderr listeners attach without a store, or our own Tools log request.program
  it("traces ACP steps with one log line per step, no stderr listener without a store, and no double-logging of our MCP tools", () => {
    const entries: { event: string; fields: Record<string, unknown> | undefined }[] = [];
    const log = {
      debug: () => undefined,
      info: (event: string, fields?: Record<string, unknown>) => {
        entries.push({ event, fields });
      },
      warn: () => undefined,
      error: () => undefined,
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

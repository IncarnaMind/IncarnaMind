/**
 * Pins the streamed `said` delta contract across every Note-conversation producer (Item 4 of
 * #4426 follow-ups, Part of #4392):
 * - With conversation-files mode ON, every growing `said` item emitted by `createStreamedPart`,
 *   Claude Code (`ownAi.ts`), Codex (`codexConversation.ts`), and ACP (`acpAdapter.ts`) carries a
 *   `delta` and `partId`, so `nextWritingDelta` never reaches its whole-text `startsWith` compare
 *   during streaming.
 * - With conversation-files mode OFF, every producer emits identical `text` sequences with neither
 *   `delta` nor `partId`.
 */
import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiProgress } from "../../src/core/adapters";
import { createActiveReplyWriting, nextWritingDelta } from "../../src/core/agents/replyWritingText";
import { emptyReplyWritingState, type ReplySegment } from "../../src/core/agents/replyWritingTypes";
import { runCodexConversation } from "../../src/main/codexConversation";
import { createOwnAi } from "../../src/main/ownAi";
import { runQwenConversation } from "../../src/main/qwenAcp";
import { createStreamedPart } from "../../src/main/streamedPartText";

type SaidStep = Extract<OwnAiProgress, { kind: "said" }>;

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "" }));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({
    spawn: launch,
    environment: async () => ({ ...shell }),
  }),
}));

afterEach(() => {
  launch.mockReset();
  shell.PATH = "";
  shell.HOME = "";
});

function spawnScript(scriptPath: string) {
  return async (
    _command: string,
    args: readonly string[],
    options: { cwd?: string; env?: Record<string, string | undefined> },
  ) => {
    const child = spawnNode(process.execPath, [scriptPath, ...args], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      detached: process.platform !== "win32",
      stdio: "pipe",
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    return child;
  };
}

function assertDeltaContractAndZeroStartsWith(
  label: string,
  steps: readonly SaidStep[],
  expectedCombined: string,
): void {
  expect(steps.length, `${label}: emitted said count`).toBeGreaterThan(2);
  let growingCount = 0;
  let prevText: string | undefined;
  let prevPartId: string | undefined;

  for (const step of steps) {
    const samePart =
      prevText !== undefined &&
      (step.partId === undefined || prevPartId === undefined || step.partId === prevPartId);
    const isGrowing =
      samePart &&
      prevText !== undefined &&
      step.text.length > prevText.length &&
      step.text.startsWith(prevText);
    if (isGrowing) {
      growingCount += 1;
      expect(typeof step.delta, `${label}: growing item carries delta (${step.text})`).toBe(
        "string",
      );
      expect(step.text, `${label}: prev + delta equals text`).toBe(`${prevText}${step.delta}`);
      expect(step.partId, `${label}: growing item carries partId`).toBeDefined();
    } else if (step.delta === undefined && samePart && prevText !== undefined) {
      // A same-part message without delta may only be an exact final echo (e.g. assistant / item/completed).
      expect(step.text, `${label}: non-delta repeat must match final text`).toBe(prevText);
    }
    prevText = step.text;
    if (step.partId !== undefined) prevPartId = step.partId;
  }
  expect(growingCount, `${label}: exercised growing chunks`).toBeGreaterThanOrEqual(3);

  // Feed the captured producer stream into nextWritingDelta and prove zero startsWith compares.
  const state = emptyReplyWritingState();
  const segment: ReplySegment = { kind: "writing", text: "" };
  const entry = createActiveReplyWriting(
    {
      written: "",
      doing: null,
      activeCalls: [],
      readOnly: false,
      keptYours: false,
      newerVersion: false,
    },
    state,
    {
      callId: "delta-pin",
      mindId: "mind-1",
      paragraph: "¶0+",
      version: "",
      inputVersion: "",
      land: async () => null,
    },
    segment,
  );
  const startsWithSpy = vi.spyOn(String.prototype, "startsWith");
  try {
    for (const step of steps) {
      const next = nextWritingDelta(entry, step.text, step.delta, step.partId);
      if (next !== null && next !== "") entry.chunks.push(next);
    }
    expect(startsWithSpy, `${label}: whole-text startsWith never reached`).not.toHaveBeenCalled();
  } finally {
    startsWithSpy.mockRestore();
  }
  expect(entry.chunks.join(""), `${label}: assembled writing`).toBe(expectedCombined);
}

function assertSwitchOffPayloadParity(
  label: string,
  onSteps: readonly SaidStep[],
  offSteps: readonly SaidStep[],
): void {
  expect(
    offSteps.map((s) => s.text),
    `${label}: identical text stream when switch is off`,
  ).toEqual(onSteps.map((s) => s.text));
  for (const step of offSteps) {
    expect("delta" in step, `${label}: no delta key when switch is off`).toBe(false);
    expect("partId" in step, `${label}: no partId key when switch is off`).toBe(false);
  }
}

describe("Item 4 (#4392): every Note-conversation producer attaches delta on growing said items", () => {
  // protects=Item 4 (#4392): createStreamedPart attaches delta and partId to every growing said item when filesMode is true and omits both when false; fails_when=a growing chunk lacks delta or switch-off leaks delta/partId
  it("createStreamedPart carries delta on every growing chunk with switch on and omits metadata with switch off", () => {
    const runWith = (filesMode: boolean): SaidStep[] => {
      const part = createStreamedPart(filesMode);
      const out: SaidStep[] = [];
      const push = (step: SaidStep | null) => {
        if (step) out.push(step);
      };
      push(part.append("   "));
      push(part.append("Writing"));
      push(part.append(" "));
      push(part.append("paragraph."));
      part.reset();
      push(part.append("Closing"));
      push(part.append(" part one"));
      push(part.append(" and part two."));
      return out;
    };

    const onSteps = runWith(true);
    const offSteps = runWith(false);
    assertDeltaContractAndZeroStartsWith(
      "createStreamedPart",
      onSteps,
      "   Writing paragraph.\n\nClosing part one and part two.",
    );
    assertSwitchOffPayloadParity("createStreamedPart", onSteps, offSteps);
  });

  // protects=Item 4 (#4392): Claude Code (ownAi.ts) attaches delta to every growing text_delta said item in a Note conversation when conversationFiles is on, so nextWritingDelta never hits startsWith, and omits delta/partId when off; fails_when=Claude Code emits a growing said item without delta or alters switch-off payloads
  it("Claude Code (ownAi.ts) carries delta on every growing said item with switch on and omits metadata with switch off", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "delta-cc-")));
    try {
      const bin = join(dir, "claude");
      await writeFile(bin, "#!/bin/sh\nexit 0\n");
      await chmod(bin, 0o755);
      shell.PATH = dir;
      shell.HOME = dir;

      const script = join(dir, "cc.mjs");
      await writeFile(
        script,
        `
import { createInterface } from "node:readline";
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
if (process.argv.includes("--version")) {
  process.stdout.write("2.1.332 (Claude Code)\\n");
  process.exit(0);
}
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    emit({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: msg.request_id,
        response: {
          effective: { disableAllHooks: true },
          sources: [],
          hooks_applied: true,
          hook_on_failure_supported: true,
        },
      },
    });
  } else if (msg.type === "user") {
    emit({ type: "system", subtype: "init", model: "claude-sonnet-5-5", tools: [] });
    emit({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "   " } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Writing" } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " paragraph." } } });
    emit({ type: "stream_event", event: { type: "content_block_stop", index: 0 } });
    emit({ type: "assistant", message: { content: [{ type: "text", text: "   Writing paragraph." }] } });
    emit({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Closing" } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " part one" } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " and part two." } } });
    emit({ type: "stream_event", event: { type: "content_block_stop", index: 1 } });
    emit({ type: "assistant", message: { content: [{ type: "text", text: "Closing part one and part two." }] } });
    emit({ type: "result", subtype: "success", is_error: false, result: "Closing part one and part two." });
    rl.close();
  }
});
`,
      );

      const runOnce = async (conversationFiles: boolean): Promise<SaidStep[]> => {
        launch.mockImplementation(spawnScript(script));
        const steps: SaidStep[] = [];
        const runner = createOwnAi({ command: bin, conversations: join(dir, "convs") });
        const end = await runner.run({
          client: "claude-code",
          server: { command: "node", args: ["server.js"], env: {} },
          tools: "all",
          instructions: "Answer.",
          prompt: "Question.",
          conversationFiles,
          conversation: {
            key: `delta-cc-${conversationFiles ? "on" : "off"}`,
            sessionId: conversationFiles
              ? "22222222-2222-4222-8222-222222222222"
              : "33333333-3333-4333-8333-333333333333",
            resume: false,
          },
          own: { ask: async () => "deny" },
          progress: (step) => {
            if (step.kind === "said") steps.push(step);
          },
          signal: new AbortController().signal,
        });
        expect(end).toEqual({ kind: "finished", reply: "Closing part one and part two." });
        return steps;
      };

      const onSteps = await runOnce(true);
      const offSteps = await runOnce(false);
      assertDeltaContractAndZeroStartsWith(
        "Claude Code",
        onSteps,
        "   Writing paragraph.\n\nClosing part one and part two.",
      );
      assertSwitchOffPayloadParity("Claude Code", onSteps, offSteps);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // protects=Item 4 (#4392): Codex (codexConversation.ts) attaches delta to every growing item/agentMessage/delta said item when filesMode is on, so nextWritingDelta never hits startsWith, and omits delta/partId when off; fails_when=Codex emits a growing said item without delta or alters switch-off payloads
  it("Codex (codexConversation.ts) carries delta on every growing said item with switch on and omits metadata with switch off", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "delta-codex-")));
    shell.PATH = dir;
    shell.HOME = dir;
    try {
      const script = join(dir, "codex.mjs");
      await writeFile(
        script,
        `
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { userAgent: "codex/0.170.0" } });
  } else if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "th-1" } } });
  } else if (msg.method === "thread/memoryMode/set") {
    send({ id: msg.id, result: {} });
  } else if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-1" } } });
    send({ method: "turn/started", params: { threadId: "th-1", turn: { id: "turn-1" } } });
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "" } } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m1", delta: "Writing" } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m1", delta: " paragraph." } });
    send({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "Writing paragraph." } } });
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "m2", text: "" } } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m2", delta: "Closing" } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m2", delta: " part one" } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m2", delta: " and part two." } });
    send({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "m2", text: "Closing part one and part two." } } });
    send({ method: "turn/completed", params: { threadId: "th-1", turn: { id: "turn-1", status: "completed", error: null, items: [] } } });
  }
});
`,
      );

      const runOnce = async (filesMode: boolean): Promise<SaidStep[]> => {
        launch.mockImplementation(spawnScript(script));
        const steps: SaidStep[] = [];
        const end = await runCodexConversation({
          path: join(dir, "codex"),
          cwd: dir,
          server: { command: "node", args: ["server.js"], env: {} },
          tools: "all",
          instructions: "Answer.",
          prompt: "Question.",
          thread: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          filesMode,
          progress: (step) => {
            if (step.kind === "said") steps.push(step);
          },
          signal: new AbortController().signal,
          maxBytes: 1024 * 1024,
          stallMs: 10_000,
        });
        expect(end).toEqual({ kind: "finished", reply: "Closing part one and part two." });
        return steps;
      };

      const onSteps = await runOnce(true);
      const offSteps = await runOnce(false);
      assertDeltaContractAndZeroStartsWith(
        "Codex",
        onSteps,
        "Writing paragraph.\n\nClosing part one and part two.",
      );
      assertSwitchOffPayloadParity("Codex", onSteps, offSteps);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // protects=Item 4 (#4392): ACP (acpAdapter.ts) attaches delta to every growing agent_message_chunk said item when filesMode is on, so nextWritingDelta never hits startsWith, and omits delta/partId when off; fails_when=ACP emits a growing said item without delta or alters switch-off payloads
  it("ACP (acpAdapter.ts) carries delta on every growing said item with switch on and omits metadata with switch off", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "delta-acp-")));
    shell.PATH = dir;
    shell.HOME = dir;
    try {
      const script = join(dir, "acp.mjs");
      await writeFile(
        script,
        `
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === "session/new") {
    send({ id: msg.id, result: { sessionId: "s-1" } });
  } else if (msg.method === "session/prompt") {
    const chunk = (text) => send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    chunk("   ");
    chunk("Writing");
    chunk(" paragraph.");
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "tool_call", toolCallId: "tc-1", status: "completed", kind: "read", title: "Read file" } } });
    chunk("Closing");
    chunk(" part one");
    chunk(" and part two.");
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
      );

      const runOnce = async (filesMode: boolean): Promise<SaidStep[]> => {
        launch.mockImplementation(spawnScript(script));
        const steps: SaidStep[] = [];
        const end = await runQwenConversation({
          path: script,
          cwd: dir,
          server: { command: "node", args: ["server.js"], env: {} },
          instructions: "Answer.",
          prompt: "Question.",
          session: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          filesMode,
          progress: (step) => {
            if (step.kind === "said") steps.push(step);
          },
          signal: new AbortController().signal,
          maxBytes: 1024 * 1024,
          stallMs: 10_000,
        });
        expect(end).toEqual({ kind: "finished", reply: "Closing part one and part two." });
        return steps;
      };

      const onSteps = await runOnce(true);
      const offSteps = await runOnce(false);
      assertDeltaContractAndZeroStartsWith(
        "ACP",
        onSteps,
        "   Writing paragraph.\n\nClosing part one and part two.",
      );
      assertSwitchOffPayloadParity("ACP", onSteps, offSteps);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

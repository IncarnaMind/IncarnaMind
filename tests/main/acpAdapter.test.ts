/**
 * General ACP v1 adapter tests (#4049): verifies `runAcpConversation`, `probeAcp` and
 * `deleteAcpSessions` drive a non-OpenCode ACP program using its own settings (per-session
 * `mcpServers`, custom spawn args, `session/load` resume, default error classification) without
 * any OpenCode-specific env vars, config files or child-session hooks.
 */
import { spawn as spawnNode } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnAiProgress } from "../../src/core/adapters";
import {
  type AcpConversationRun,
  type AcpProgram,
  defaultAcpFailure,
  deleteAcpSessions,
  probeAcp,
  runAcpConversation,
} from "../../src/main/acpAdapter";
import {
  actionOfOpenCodeTool,
  allowOnceOfOpenCode,
  directOurOpenCodeTool,
  isDirectOurOpenCodeServer,
  isOnlyOurOpenCodeServer,
  mergeOpenCodeToolCall,
  questionOfOpenCode,
  refusalOfOpenCode,
} from "../../src/main/opencodeAsks";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "" }));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({
    spawn: launch,
    environment: async () => ({ ...shell }),
  }),
}));

const FAKE_ACP_SCRIPT = `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "generic-acp", version: "1.0.0" },
        agentCapabilities: { loadSession: true },
      },
    });
    return;
  }
  if (msg.method === "session/new") {
    const servers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : [];
    send({
      id: msg.id,
      result: {
        sessionId: "gen-sess-1",
        configOptions: [
          { id: "model", category: "model", currentValue: "fast", options: [{ value: "fast", name: "Fast" }] },
        ],
      },
    });
    globalThis.__servers = servers;
    return;
  }
  if (msg.method === "session/load") {
    // Replay yesterday's message and edit before answering session/load (as Gemini CLI & Qwen Code do).
    send({
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Yesterday's reply." },
        },
      },
    });
    send({
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "old-edit-1",
          status: "completed",
          kind: "edit",
          rawInput: { file_path: "old.txt", content: "old" },
        },
      },
    });
    send({ id: msg.id, result: { sessionId: msg.params.sessionId } });
    return;
  }
  if (msg.method === "session/prompt") {
    const firstServer = globalThis.__servers?.[0]?.name ?? "none";
    const text = msg.params?.prompt?.[0]?.text ?? "";
    if (text === "rate-limit") {
      send({ id: msg.id, error: { code: -32000, message: "429 Too Many Requests" } });
      return;
    }
    send({
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "server=" + firstServer + " reply=" + text },
        },
      },
    });
    send({ id: msg.id, result: { stopReason: "end_turn" } });
    return;
  }
  if (msg.method === "session/delete") {
    send({ id: msg.id, result: {} });
  }
});
`;

let dir: string;
let scriptPath: string;
let starts: { args: string[]; env: Record<string, string> }[];

const GENERIC_PROGRAM: AcpProgram<AcpConversationRun> = {
  agent: "GenericAcp",
  serverName: "incarnamind_note",
  resumeMethod: "session/load",
  asks: {
    mergeToolCall: mergeOpenCodeToolCall,
    directOurTool: directOurOpenCodeTool,
    isDirectOurServer: isDirectOurOpenCodeServer,
    isOnlyOurServer: isOnlyOurOpenCodeServer,
    actionOfTool: actionOfOpenCodeTool,
    allowOnce: allowOnceOfOpenCode,
    refusal: refusalOfOpenCode,
    question: questionOfOpenCode,
  },
  async prepareRun(run) {
    return {
      kind: "ready",
      args: ["--acp"],
      env: { GENERIC_ACP_FLAG: "1" },
      mcpServers: [
        {
          name: "incarnamind_note",
          command: run.server.command,
          args: run.server.args,
          env: Object.entries(run.server.env).map(([name, value]) => ({ name, value })),
        },
      ],
      instructions: { kind: "delivered" },
    };
  },
};

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "acp-adapter-")));
  scriptPath = join(dir, "fake-acp.mjs");
  await writeFile(scriptPath, FAKE_ACP_SCRIPT);
  shell.PATH = dir;
  shell.HOME = join(dir, "home");
  starts = [];
  launch.mockImplementation(
    async (
      _cmd: string,
      args: string[],
      options: { cwd?: string; env?: Record<string, string> },
    ) => {
      starts.push({ args, env: options.env ?? {} });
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
    },
  );
});

afterEach(async () => {
  launch.mockReset();
  await rm(dir, { recursive: true, force: true });
});

describe("general ACP adapter (#4049)", () => {
  // protects=the general ACP adapter drives a non-OpenCode program using its own args, env and session/new mcpServers without OpenCode settings; fails_when=OpenCode env vars leak or session/new omits program mcpServers
  it("runs a generic ACP program with per-session mcpServers and custom args/env", async () => {
    const kept: string[] = [];
    const steps: OwnAiProgress[] = [];
    const end = await runAcpConversation(GENERIC_PROGRAM, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: { INCARNAMIND_TOKEN: "tok" } },
      instructions: "Use tools.",
      prompt: "hello",
      session: null,
      kept: async (id) => {
        kept.push(id);
      },
      own: { ask: async () => "deny" },
      listModels: true,
      progress: (step) => steps.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });

    expect(end).toEqual({ kind: "finished", reply: "server=incarnamind_note reply=hello" });
    expect(kept).toEqual(["gen-sess-1"]);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.args).toEqual(["--acp"]);
    expect(starts[0]?.env).toEqual({ GENERIC_ACP_FLAG: "1" });
    expect(starts[0]?.env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect(steps.some((step) => step.kind === "models" && step.models[0]?.value === "fast")).toBe(
      true,
    );
  });

  // protects=defaultAcpFailure, probeAcp and deleteAcpSessions work generically for any ACP program; fails_when=probe/delete fail or errors misclassify
  it("probes, deletes sessions and classifies standard ACP errors generically", async () => {
    expect(defaultAcpFailure({ message: "429 Too Many Requests" })).toBe("plan-limit");
    expect(defaultAcpFailure({ message: "Unauthorized: invalid API key" })).toBe("signed-out");
    expect(defaultAcpFailure({ message: "Insufficient credit" })).toBe("billing");
    expect(defaultAcpFailure({ message: "Unexpected internal error" })).toBe("service");

    const ok = await probeAcp({
      agent: "GenericAcp",
      path: "generic-acp",
      args: ["--acp"],
      signal: AbortSignal.timeout(5_000),
    });
    expect(ok).toBe(true);

    const deleted = await deleteAcpSessions({
      agent: "GenericAcp",
      path: "generic-acp",
      args: ["--acp"],
      sessions: ["gen-sess-1"],
      cwd: dir,
      signal: AbortSignal.timeout(5_000),
    });
    expect(deleted).toBe(true);

    const failed = await runAcpConversation(GENERIC_PROGRAM, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "rate-limit",
      session: "gen-sess-1",
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(failed).toEqual({ kind: "failed", reason: "plan-limit" });
  });

  // protects=historical session/update chunks replayed during session/load are never emitted as new replies or edits, and an unkept session id is still recorded on Stop when deleteSessions is absent; fails_when=replayed text/edits appear in progress or kept stays empty after early Stop
  it("ignores session/load history replay and keeps an unkept session id on Stop without deleteSessions", async () => {
    const steps: OwnAiProgress[] = [];
    const resumed = await runAcpConversation(GENERIC_PROGRAM, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "today",
      session: "gen-sess-1",
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => steps.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(resumed).toEqual({ kind: "finished", reply: "server=none reply=today" });
    expect(steps.some((step) => step.kind === "said" && step.text.includes("Yesterday"))).toBe(
      false,
    );
    expect(steps.some((step) => step.kind === "own")).toBe(false);

    // Stop right after `session/new` replies (`models` emitted) while still waiting on
    // `waitForToolsListed` (before `run.kept` ran): `finally` must still record `gen-sess-1`.
    const stop = new AbortController();
    const keptOnStop: string[] = [];
    await expect(
      runAcpConversation(GENERIC_PROGRAM, {
        path: "generic-acp",
        cwd: dir,
        server: { command: "node", args: ["server.js"], env: {} },
        waitForToolsListed: async (sig) => {
          await new Promise<void>((_, reject) =>
            sig.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
          );
        },
        listModels: true,
        progress: (step) => {
          if (step.kind === "models") stop.abort();
        },
        instructions: "Use tools.",
        prompt: "never sent",
        session: null,
        kept: async (id) => {
          keptOnStop.push(id);
        },
        own: { ask: async () => "deny" },
        signal: stop.signal,
        maxBytes: 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 10_000,
      }),
    ).rejects.toThrow();
    expect(keptOnStop).toEqual(["gen-sess-1"]);
  });
});

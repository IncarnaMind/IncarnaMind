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
import { OPENCODE_CONVERSATION_ONLY_TOOLS } from "../../src/main/opencodeAcp";
import {
  actionOfOpenCodeTool,
  allowOnceOfOpenCode,
  directOurOpenCodeTool,
  isDirectOurOpenCodeServer,
  isOnlyOurOpenCodeServer,
  mergeOpenCodeToolCall,
  openCodeToolName,
  questionOfOpenCode,
  refusalOfOpenCode,
} from "../../src/main/opencodeAsks";
import { createOpenCodeHelpers } from "../../src/main/opencodeHelpers";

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
  if (msg.method === "session/resume") {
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
    if (text.startsWith("updates:")) {
      const updates = JSON.parse(text.slice("updates:".length));
      for (const update of updates) {
        send({
          method: "session/update",
          params: { sessionId: msg.params.sessionId, update },
        });
      }
      send({
        method: "session/update",
        params: {
          sessionId: msg.params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "ok" },
          },
        },
      });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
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

  // protects=stopping a new session before kept still records its sessionId for later purge even when the program has no deleteSessions; fails_when=kept stays empty after an early stop
  it("keeps an opened session id for later purge when stopped before kept without deleteSessions", async () => {
    const kept: string[] = [];
    const stop = new AbortController();
    await expect(
      runAcpConversation(GENERIC_PROGRAM, {
        path: "generic-acp",
        cwd: dir,
        server: { command: "node", args: ["server.js"], env: {} },
        instructions: "Use tools.",
        prompt: "hello",
        session: null,
        waitForToolsListed: (signal) =>
          new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
        kept: async (id) => {
          kept.push(id);
        },
        own: { ask: async () => "deny" },
        listModels: true,
        progress: (step) => {
          if (step.kind === "models") stop.abort();
        },
        signal: stop.signal,
        stopSignal: stop.signal,
        maxBytes: 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 10_000,
      }),
    ).rejects.toThrow();

    expect(kept).toEqual(["gen-sess-1"]);
  });

  // protects=each unmapped ACP tool update (completed-without-prior-own-step and in-progress-with-details) emits an outside step so the conversation flips unknown (#4050); fails_when=either outside progress emission in acpAdapter.ts is removed
  it("emits outside on both completed and in-progress unmapped non-IncarnaMind tool calls (#4050)", async () => {
    const runUpdates = async (updates: Record<string, unknown>[], program = GENERIC_PROGRAM) => {
      const steps: OwnAiProgress[] = [];
      const end = await runAcpConversation(program, {
        path: "generic-acp",
        cwd: dir,
        server: { command: "node", args: ["server.js"], env: {} },
        instructions: "Use tools.",
        prompt: `updates:${JSON.stringify(updates)}`,
        session: "gen-sess-1",
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: (step) => steps.push(step),
        signal: new AbortController().signal,
        maxBytes: 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 10_000,
      });
      expect(end).toEqual({ kind: "finished", reply: "ok" });
      return steps;
    };

    // Site 1: completed non-our tool call with no prior ownSteps entry where actionOfTool returns null.
    const completedSteps = await runUpdates([
      { sessionUpdate: "tool_call", toolCallId: "tc-completed-unmapped", status: "completed" },
    ]);
    expect(completedSteps.some((step) => step.kind === "outside")).toBe(true);

    // Site 2: in-progress non-our tool call with details (rawInput) where actionOfTool returns null.
    const inProgressSteps = await runUpdates([
      {
        sessionUpdate: "tool_call",
        toolCallId: "tc-inprog-unmapped",
        status: "in_progress",
        rawInput: { probe: 1 },
      },
    ]);
    expect(inProgressSteps.some((step) => step.kind === "outside")).toBe(true);
  });

  // protects=OpenCode's conversation-only exempt list is empty (todowrite is not exempt), and the ACP adapter exempts only exact configured names while near-misses, subagents, and child-session calls stay non-exempt (#4050); fails_when=OpenCode exempts todowrite or the ACP adapter exempts a near-miss/subagent/child-session tool
  it("keeps OpenCode's exempt list empty and marks only exact configured ACP tools conversationOnly (#4050)", async () => {
    expect(OPENCODE_CONVERSATION_ONLY_TOOLS.size).toBe(0);
    const makeProgram = (exempt: ReadonlySet<string>): AcpProgram<AcpConversationRun> => ({
      ...GENERIC_PROGRAM,
      conversationOnlyTools: exempt,
      asks: {
        ...GENERIC_PROGRAM.asks,
        toolNameOf: openCodeToolName,
      },
      background: {
        childUpdateMethod: "opencode/session/child_update",
        isChildSession: (_params, update) =>
          Boolean(
            typeof update._meta === "object" &&
              update._meta !== null &&
              (update._meta as Record<string, unknown>)["opencode/child-session"],
          ),
        supportsChildUpdates: () => false,
        create: createOpenCodeHelpers,
      },
    });
    const runTool = async (
      program: AcpProgram<AcpConversationRun>,
      name: string,
      extra: Record<string, unknown> = {},
    ) => {
      const steps: OwnAiProgress[] = [];
      const updates = [
        {
          sessionUpdate: "tool_call",
          toolCallId: `tc-${name}`,
          name,
          status: "in_progress",
          rawInput: { query: "check" },
          ...extra,
        },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: `tc-${name}`,
          name,
          status: "completed",
          ...extra,
        },
      ];
      const end = await runAcpConversation(program, {
        path: "generic-acp",
        cwd: dir,
        server: { command: "node", args: ["server.js"], env: {} },
        instructions: "Use tools.",
        prompt: `updates:${JSON.stringify(updates)}`,
        session: "gen-sess-1",
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: (step) => steps.push(step),
        signal: new AbortController().signal,
        maxBytes: 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 10_000,
      });
      expect(end).toEqual({ kind: "finished", reply: "ok" });
      return steps.filter((step) => step.kind === "own");
    };

    // Under OpenCode's real empty exempt list, todowrite and subagent are NOT exempt.
    const opencodeProgram = makeProgram(OPENCODE_CONVERSATION_ONLY_TOOLS);
    for (const name of ["todowrite", "subagent"]) {
      const ownSteps = await runTool(opencodeProgram, name);
      expect(ownSteps.length).toBeGreaterThan(0);
      expect(ownSteps.some((s) => s.conversationOnly === true)).toBe(false);
    }

    // With a configured exempt set, only the exact name on the main session is exempt.
    const configured = makeProgram(new Set(["tool_lookup"]));
    const exactSteps = await runTool(configured, "tool_lookup");
    expect(exactSteps.map((s) => s.state)).toEqual(["going", "done"]);
    expect(exactSteps.every((s) => s.conversationOnly === true)).toBe(true);

    for (const nonExempt of ["tool_looku", "tool_lookups", "subagent"]) {
      const ownSteps = await runTool(configured, nonExempt);
      expect(ownSteps.length).toBeGreaterThan(0);
      expect(ownSteps.some((s) => s.conversationOnly === true)).toBe(false);
    }

    const childSteps = await runTool(configured, "tool_lookup", {
      _meta: { "opencode/child-session": true },
    });
    expect(childSteps.length).toBeGreaterThan(0);
    expect(childSteps.some((s) => s.conversationOnly === true)).toBe(false);
  });
});

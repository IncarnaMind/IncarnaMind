/**
 * General ACP v1 adapter tests (#4049): verifies `runAcpConversation`, `probeAcp` and
 * `deleteAcpSessions` drive a non-OpenCode ACP program using its own settings (per-session
 * `mcpServers`, custom spawn args, handshake-driven `session/resume` vs `session/load` with
 * history replay suppression, advertised model config option id, protocol-code missing-session
 * classification, and default error classification) without any OpenCode-specific env vars,
 * config files or child-session hooks.
 */
import { spawn as spawnNode } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnAiProgress } from "../../src/core/adapters";
import { InvalidInputError } from "../../src/core/errors";
import {
  type AcpConversationRun,
  type AcpProgram,
  acpConfigOf,
  defaultAcpFailure,
  deleteAcpSessions,
  missingAcpSession,
  probeAcpResult,
  runAcpConversation,
} from "../../src/main/acpAdapter";
import { probeAcp } from "../../src/main/acpProbe";
import { KIMI_ACP_PROGRAM } from "../../src/main/kimiAcp";
import {
  isMissingOpenCodeSession,
  OPENCODE_CONVERSATION_ONLY_TOOLS,
} from "../../src/main/opencodeAcp";
import {
  actionOfOpenCodeTool,
  allowOnceOfOpenCode,
  directOurOpenCodeTool,
  isOnlyOurOpenCodeServer,
  mergeOpenCodeToolCall,
  openCodeToolName,
  questionOfOpenCode,
  refusalOfOpenCode,
} from "../../src/main/opencodeAsks";
import { createOpenCodeHelpers } from "../../src/main/opencodeHelpers";
import { QWEN_ACP_PROGRAM } from "../../src/main/qwenAcp";
import { HOSTED_RUN_ENV } from "../../src/shared/agentSocket";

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
const mode = process.env.FAKE_ACP_MODE || "load-only";
if (mode === "probe-exits-one") process.on("SIGTERM", () => process.exit(1));
const modelConfigId = process.env.FAKE_ACP_MODEL_CONFIG_ID || "model";
const rl = createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
const seenMethods = [];
let setConfigSeen = null;
let heldPromptId = null;
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method) seenMethods.push(msg.method);
  if (msg.id === "perm-hold" && heldPromptId !== null) {
    const promptId = heldPromptId;
    heldPromptId = null;
    send({
      method: "session/update",
      params: {
        sessionId: "gen-sess-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "held-done" },
        },
      },
    });
    send({ id: promptId, result: { stopReason: "end_turn" } });
    return;
  }
  if (msg.method === "initialize") {
    if (mode === "probe-no-answer" || mode === "probe-exits-one") return;
    const agentCapabilities =
      mode === "resume-and-load"
        ? { loadSession: true, sessionCapabilities: { resume: {} } }
        : mode === "no-reconnect"
          ? {}
          : { loadSession: true };
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "generic-acp", version: "1.0.0" },
        agentCapabilities,
      },
    });
    return;
  }
  if (msg.method === "session/new") {
    if (mode === "no-reconnect") {
      send({ id: msg.id, error: { code: -32603, message: "unexpected session/new on reconnect" } });
      return;
    }
    const servers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : [];
    send({
      id: msg.id,
      result: {
        sessionId: "gen-sess-1",
        configOptions: [
          {
            id: modelConfigId,
            category: "model",
            currentValue: "fast",
            options: [
              { value: "fast", name: "Fast" },
              { value: "smart", name: "Smart" },
            ],
          },
        ],
      },
    });
    globalThis.__servers = servers;
    globalThis.__sessionCwd = msg.params?.cwd ?? null;
    return;
  }
  if (msg.method === "session/set_config_option") {
    if (msg.params?.configId !== modelConfigId) {
      send({
        id: msg.id,
        error: { code: -32602, message: "Unknown configId: " + String(msg.params?.configId) },
      });
      return;
    }
    setConfigSeen = msg.params;
    send({
      id: msg.id,
      result: {
        configOptions: [
          {
            id: modelConfigId,
            category: "model",
            currentValue: msg.params.value,
            options: [
              { value: "fast", name: "Fast" },
              { value: "smart", name: "Smart" },
            ],
          },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/resume") {
    if (msg.params?.sessionId === "missing-code") {
      send({ id: msg.id, error: { code: -32002, message: "Resource not found" } });
      return;
    }
    if (msg.params?.sessionId === "db-down") {
      send({
        id: msg.id,
        error: { code: -32000, message: "No session database connection is available" },
      });
      return;
    }
    send({ id: msg.id, result: { sessionId: msg.params.sessionId } });
    return;
  }
  if (msg.method === "session/load") {
    if (msg.params?.sessionId === "missing-code") {
      send({ id: msg.id, error: { code: -32002, message: "Resource not found" } });
      return;
    }
    if (msg.params?.sessionId === "db-down") {
      send({
        id: msg.id,
        error: { code: -32000, message: "No session database connection is available" },
      });
      return;
    }
    // Replay yesterday's message and edit before answering session/load (as ACP CLIs can do).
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
    if (text === "echo-cwd") {
      send({
        method: "session/update",
        params: {
          sessionId: msg.params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "cwd=" + String(globalThis.__sessionCwd ?? "") },
          },
        },
      });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }
    if (text === "rate-limit") {
      send({ id: msg.id, error: { code: -32000, message: "429 Too Many Requests" } });
      return;
    }
    if (text === "hold-until-permission") {
      heldPromptId = msg.id;
      send({
        id: "perm-hold",
        method: "session/request_permission",
        params: {
          sessionId: msg.params.sessionId,
          toolCall: {
            toolCallId: "tc-hold-1",
            kind: "execute",
            title: "Run check",
            rawInput: { command: "echo hold" },
          },
          options: [
            { optionId: "allow", kind: "allow_once", name: "Allow once" },
            { optionId: "deny", kind: "reject_once", name: "Deny" },
          ],
        },
      });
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
    if (text.startsWith("perm-and-done:")) {
      const spec = JSON.parse(text.slice("perm-and-done:".length));
      globalThis.__permPrompt = { id: msg.id, sessionId: msg.params.sessionId, spec };
      send({
        method: "session/update",
        params: { sessionId: msg.params.sessionId, update: spec.start },
      });
      send({
        id: "perm-check-1",
        method: "session/request_permission",
        params: {
          sessionId: msg.params.sessionId,
          toolCall: spec.askToolCall,
          options: [
            { optionId: "allow_once", kind: "allow_once" },
            { optionId: "reject_once", kind: "reject_once" },
          ],
        },
      });
      return;
    }
    const via = seenMethods.includes("session/resume")
      ? "resume"
      : seenMethods.includes("session/load")
        ? "load"
        : "new";
    const cfg = setConfigSeen ? " configId=" + setConfigSeen.configId + "=" + setConfigSeen.value : "";
    send({
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "via=" + via + " server=" + firstServer + cfg + " reply=" + text },
        },
      },
    });
    send({ id: msg.id, result: { stopReason: "end_turn" } });
    return;
  }
  if (msg.id === "perm-check-1" && globalThis.__permPrompt) {
    const { id, sessionId, spec } = globalThis.__permPrompt;
    globalThis.__permPrompt = null;
    if (spec.done) {
      send({
        method: "session/update",
        params: { sessionId, update: spec.done },
      });
    }
    for (const chunk of spec.replyChunks ?? [
      "perm=" + JSON.stringify(msg.result?.outcome ?? null),
    ]) {
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: chunk },
          },
        },
      });
    }
    send({ id, result: { stopReason: "end_turn" } });
    return;
  }
  if (msg.method === "session/delete") {
    const id = msg.params?.sessionId;
    if (id === "gen-sess-1") {
      send({ id: msg.id, result: {} });
    } else if (id === "missing-code") {
      send({ id: msg.id, error: { code: -32002, message: "Resource not found" } });
    } else if (id === "db-down") {
      send({
        id: msg.id,
        error: { code: -32000, message: "No session database connection is available" },
      });
    } else {
      send({ id: msg.id, error: { code: -32602, message: "Unexpected sessionId: " + String(id) } });
    }
  }
});
`;

let dir: string;
let scriptPath: string;
let starts: { args: string[]; cwd?: string; env: Record<string, string> }[];

const baseProgram = (extraEnv: Record<string, string> = {}): AcpProgram<AcpConversationRun> => ({
  agent: "GenericAcp",
  serverName: "incarnamind_note",
  asks: {
    mergeToolCall: mergeOpenCodeToolCall,
    directOurTool: directOurOpenCodeTool,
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
      env: { GENERIC_ACP_FLAG: "1", ...extraEnv },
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
});

const GENERIC_PROGRAM = baseProgram();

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
      starts.push({ args, cwd: options.cwd, env: options.env ?? {} });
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
  it.skipIf(process.platform === "win32")(
    "keeps a timed-out probe as no answer when cleanup exits with an error",
    async () => {
      const result = await probeAcpResult({
        agent: "GenericAcp",
        path: "generic-acp",
        args: ["--acp"],
        env: { FAKE_ACP_MODE: "probe-exits-one" },
        timeoutMs: 500,
      });
      expect(result).toBe("no-answer");
    },
  );
  it("distinguishes an ACP handshake that did not answer from an unsupported reply", async () => {
    const result = await probeAcpResult({
      agent: "GenericAcp",
      path: "generic-acp",
      args: ["--acp"],
      env: { FAKE_ACP_MODE: "probe-no-answer" },
      timeoutMs: 500,
    });
    expect(result).toBe("no-answer");
  });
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
      stallMs: 10_000,
    });

    expect(end).toEqual({ kind: "finished", reply: "via=new server=incarnamind_note reply=hello" });
    expect(kept).toEqual(["gen-sess-1"]);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.args).toEqual(["--acp"]);
    expect(starts[0]?.env).toEqual({ GENERIC_ACP_FLAG: "1", [HOSTED_RUN_ENV]: "1" });
    expect(starts[0]?.env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect(steps.some((step) => step.kind === "models" && step.models[0]?.value === "fast")).toBe(
      true,
    );
  });

  // protects=general missingAcpSession matches protocol code -32002 only while OpenCode keeps its program-specific fallback, and service errors mentioning "session" are never treated as deleted or lost-conversation; fails_when=a DB outage returns true on delete or lost-conversation on resume
  it("classifies missing sessions by protocol code in the general adapter and keeps text matches program-specific", async () => {
    expect(missingAcpSession({ code: -32002, message: "Resource not found" })).toBe(true);
    expect(missingAcpSession({ code: -32601, message: "session not found" })).toBe(false);
    expect(
      missingAcpSession({ code: -32000, message: "No session database connection is available" }),
    ).toBe(false);
    expect(
      missingAcpSession({
        code: -32602,
        message: "Invalid params: session not found: ses_00000000000000000000000000",
      }),
    ).toBe(false);

    // OpenCode's real missing-session reply matches in OpenCode's settings only; service outages do not.
    expect(
      isMissingOpenCodeSession({
        code: -32602,
        message: "Invalid params: session not found: ses_00000000000000000000000000",
      }),
    ).toBe(true);
    expect(isMissingOpenCodeSession({ code: -32002, message: "Resource not found" })).toBe(true);
    expect(
      isMissingOpenCodeSession({
        code: -32000,
        message: "No session database connection is available",
      }),
    ).toBe(false);
    expect(isMissingOpenCodeSession({ code: -32601, message: "session not found" })).toBe(false);

    // Deleting a valid session + a -32002 missing session returns true; a DB outage on the second returns false.
    expect(
      await deleteAcpSessions({
        agent: "GenericAcp",
        path: "generic-acp",
        args: ["--acp"],
        sessions: ["gen-sess-1", "missing-code"],
        cwd: dir,
        signal: AbortSignal.timeout(5_000),
      }),
    ).toBe(true);
    expect(
      await deleteAcpSessions({
        agent: "GenericAcp",
        path: "generic-acp",
        args: ["--acp"],
        sessions: ["gen-sess-1", "db-down"],
        cwd: dir,
        signal: AbortSignal.timeout(5_000),
      }),
    ).toBe(false);

    // Reconnecting on -32002 reports lost-conversation; a DB outage stays a service failure.
    const missing = await runAcpConversation(GENERIC_PROGRAM, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "hello",
      session: "missing-code",
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(missing).toEqual({ kind: "failed", reason: "lost-conversation" });

    const dbDown = await runAcpConversation(GENERIC_PROGRAM, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "hello",
      session: "db-down",
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(dbDown).toMatchObject({ kind: "failed", reason: "service" });
  });

  // protects=session/set_config_option sends the config option id advertised with category "model", not hardcoded "model"; fails_when=a program advertising id "engine" with category "model" rejects configId "model"
  it("sets the model using the advertised config option id whose category is model", async () => {
    const parsed = acpConfigOf({
      configOptions: [
        {
          id: "engine",
          category: "model",
          currentValue: "fast",
          options: [{ value: "fast" }, { value: "smart" }],
        },
      ],
    });
    expect(parsed.modelConfigId).toBe("engine");

    const end = await runAcpConversation(baseProgram({ FAKE_ACP_MODEL_CONFIG_ID: "engine" }), {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "check",
      session: null,
      model: "smart",
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end).toEqual({
      kind: "finished",
      reply: "via=new server=incarnamind_note configId=engine=smart reply=check",
    });

    // Programs advertising id "model" (such as OpenCode and Qwen Code) send the exact same request.
    const standard = await runAcpConversation(baseProgram({ FAKE_ACP_MODEL_CONFIG_ID: "model" }), {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "check",
      session: null,
      model: "smart",
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(standard).toEqual({
      kind: "finished",
      reply: "via=new server=incarnamind_note configId=model=smart reply=check",
    });
  });

  // protects=reconnect selects session/resume when advertised, session/load (suppressing replayed history) when only loadSession is advertised, and fails with lost-conversation without silently starting a fresh session when neither is advertised; fails_when=wrong reconnect method is called, replay leaks into progress, or session/new runs silently
  it("chooses session/resume or session/load from handshake capabilities and never starts fresh silently", async () => {
    // 1. Handshake advertises sessionCapabilities.resume -> uses session/resume.
    const resumed = await runAcpConversation(baseProgram({ FAKE_ACP_MODE: "resume-and-load" }), {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "today",
      session: "gen-sess-1",
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(resumed).toEqual({ kind: "finished", reply: "via=resume server=none reply=today" });

    // 2. Handshake advertises only loadSession: true -> uses session/load and suppresses replayed history.
    const steps: OwnAiProgress[] = [];
    const loaded = await runAcpConversation(baseProgram({ FAKE_ACP_MODE: "load-only" }), {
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
      stallMs: 10_000,
    });
    expect(loaded).toEqual({ kind: "finished", reply: "via=load server=none reply=today" });
    expect(steps.some((step) => step.kind === "said" && step.text.includes("Yesterday"))).toBe(
      false,
    );
    expect(steps.some((step) => step.kind === "own")).toBe(false);

    // 3. Handshake advertises neither resume nor load -> fails as lost-conversation, never calls session/new.
    const keptOnFail: string[] = [];
    const cannotReconnect = await runAcpConversation(
      baseProgram({ FAKE_ACP_MODE: "no-reconnect" }),
      {
        path: "generic-acp",
        cwd: dir,
        server: { command: "node", args: ["server.js"], env: {} },
        instructions: "Use tools.",
        prompt: "today",
        session: "gen-sess-1",
        kept: async (id) => {
          keptOnFail.push(id);
        },
        own: { ask: async () => "deny" },
        signal: new AbortController().signal,
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      },
    );
    expect(cannotReconnect).toEqual({ kind: "failed", reason: "lost-conversation" });
    expect(keptOnFail).toEqual([]);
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
        stallMs: 10_000,
      }),
    ).rejects.toThrow();

    expect(kept).toEqual(["gen-sess-1"]);
  });

  // protects=direct IncarnaMind ACP calls emit done:true on completion/cancellation from structured identity or a prior direct start even when isOnlyOurServer is false, while title-only spoofs never emit done:true and permission auto-approval stays gated strictly on isDirectOurServer (#4046); fails_when=done:true is gated behind isOnlyOurServer or matches by title
  it("emits done:true from structured direct identity or prior direct start even when isOnlyOurServer is false, never by title (#4046)", async () => {
    const singleUnderscoreTool = (toolCall: Record<string, unknown>, server: string) => {
      const explicit = directOurOpenCodeTool(toolCall, server);
      if (explicit !== null) return explicit;
      const callId = typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : "";
      const prefix = `mcp_${server}_`;
      if (!callId.startsWith(prefix)) return null;
      const match = /^([a-z][a-z0-9_]*)-\d+-\d+$/.exec(callId.slice(prefix.length));
      return match?.[1] ?? null;
    };

    // Program where directOurTool recognizes structured single-underscore callIds, while
    // isOnlyOurServer and isDirectOurServer remain false for them (never widening auto-approval).
    const splitIdentityProgram: AcpProgram<AcpConversationRun> = {
      ...GENERIC_PROGRAM,
      asks: {
        ...GENERIC_PROGRAM.asks,
        directOurTool: singleUnderscoreTool,
        isOnlyOurServer: () => false,
      },
    };

    const steps1: OwnAiProgress[] = [];
    const end1 = await runAcpConversation(splitIdentityProgram, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: `updates:${JSON.stringify([
        {
          sessionUpdate: "tool_call",
          toolCallId: "mcp_incarnamind_note_read_passages-1700000000-1",
          status: "in_progress",
        },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "mcp_incarnamind_note_read_passages-1700000000-1",
          status: "completed",
        },
        {
          sessionUpdate: "tool_call",
          toolCallId: "mcp_incarnamind_note_search-1700000000-2",
          status: "completed",
        },
        {
          sessionUpdate: "tool_call",
          toolCallId: "foreign-title-spoof-1",
          status: "in_progress",
          kind: "other",
          title: "read_passages (incarnamind_note MCP Server)",
          rawInput: { arg: "secret" },
        },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "foreign-title-spoof-1",
          status: "completed",
        },
      ])}`,
      session: "gen-sess-1",
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => steps1.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end1).toEqual({ kind: "finished", reply: "ok" });
    expect(steps1.filter((step) => step.kind === "tool")).toEqual([
      {
        kind: "tool",
        name: "read_passages",
        id: "mcp_incarnamind_note_read_passages-1700000000-1",
      },
      {
        kind: "tool",
        name: "read_passages",
        id: "mcp_incarnamind_note_read_passages-1700000000-1",
        done: true,
      },
      { kind: "tool", name: "search", id: "mcp_incarnamind_note_search-1700000000-2", done: true },
    ]);
    // Only the foreign spoof became an `own` step; neither direct IncarnaMind call fell through.
    expect(
      steps1
        .filter((step): step is Extract<OwnAiProgress, { kind: "own" }> => step.kind === "own")
        .map((step) => step.id),
    ).toEqual(["foreign-title-spoof-1", "foreign-title-spoof-1"]);

    // Case 2: call announced as a direct start with rawInput, whose completion update replaces
    // merged identity so directOurTool and isOnlyOurServer both return false on completion.
    const dropIdentityOnDone: AcpProgram<AcpConversationRun> = {
      ...GENERIC_PROGRAM,
      asks: {
        ...GENERIC_PROGRAM.asks,
        mergeToolCall: (_prev, incoming) => ({ ...incoming }),
        isOnlyOurServer: () => false,
      },
    };
    const steps2: OwnAiProgress[] = [];
    const end2 = await runAcpConversation(dropIdentityOnDone, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: `updates:${JSON.stringify([
        {
          sessionUpdate: "tool_call",
          toolCallId: "direct-start-1",
          name: "incarnamind_note_list_minds",
          status: "in_progress",
          rawInput: { folderId: "f-1" },
        },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "direct-start-1",
          status: "cancelled",
        },
      ])}`,
      session: "gen-sess-1",
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => steps2.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end2).toEqual({ kind: "finished", reply: "ok" });
    expect(steps2.filter((step) => step.kind === "tool")).toEqual([
      { kind: "tool", name: "list_minds", id: "direct-start-1", input: { folderId: "f-1" } },
      { kind: "tool", name: "list_minds", id: "direct-start-1", done: true, failed: true },
    ]);
    expect(steps2.filter((step) => step.kind === "own")).toEqual([]);

    // Case 3: permission auto-approval is never widened by directOurTool; when isDirectOurServer is
    // false for a single-underscore callId, request_permission still asks/refuses and completion still closes done:true.
    let askCount = 0;
    const steps3: OwnAiProgress[] = [];
    const end3 = await runAcpConversation(splitIdentityProgram, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: `perm-and-done:${JSON.stringify({
        start: {
          sessionUpdate: "tool_call",
          toolCallId: "mcp_incarnamind_note_read_passages-1700000000-9",
          status: "pending",
        },
        askToolCall: {
          toolCallId: "mcp_incarnamind_note_read_passages-1700000000-9",
          kind: "other",
          title: "read_passages (incarnamind_note MCP Server)",
        },
        done: {
          sessionUpdate: "tool_call_update",
          toolCallId: "mcp_incarnamind_note_read_passages-1700000000-9",
          status: "failed",
        },
      })}`,
      session: "gen-sess-1",
      kept: async () => {},
      own: {
        ask: async () => {
          askCount += 1;
          return "deny";
        },
      },
      progress: (step) => steps3.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end3).toEqual({
      kind: "finished",
      reply: 'perm={"outcome":"selected","optionId":"reject_once"}',
    });
    expect(askCount).toBe(1);
    expect(steps3.filter((step) => step.kind === "tool")).toEqual([
      {
        kind: "tool",
        name: "read_passages",
        id: "mcp_incarnamind_note_read_passages-1700000000-9",
      },
      {
        kind: "tool",
        name: "read_passages",
        id: "mcp_incarnamind_note_read_passages-1700000000-9",
        done: true,
        failed: true,
      },
    ]);

    // Case 4: an announced direct call whose permission is denied/refused with NO follow-up
    // tool_call_update still closes with done:true, and whitespace-only message chunks do not emit said.
    const steps4: OwnAiProgress[] = [];
    const end4 = await runAcpConversation(splitIdentityProgram, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: `perm-and-done:${JSON.stringify({
        start: {
          sessionUpdate: "tool_call",
          toolCallId: "mcp_incarnamind_note_read_passages-1700000000-10",
          status: "pending",
        },
        askToolCall: {
          toolCallId: "mcp_incarnamind_note_read_passages-1700000000-10",
          kind: "other",
          title: "read_passages (incarnamind_note MCP Server)",
        },
        replyChunks: ["\n\n", "   ", "Done."],
      })}`,
      session: "gen-sess-1",
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => steps4.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end4).toEqual({
      kind: "finished",
      reply: "\n\n   Done.",
    });
    expect(steps4.filter((step) => step.kind === "tool")).toEqual([
      {
        kind: "tool",
        name: "read_passages",
        id: "mcp_incarnamind_note_read_passages-1700000000-10",
      },
      {
        kind: "tool",
        name: "read_passages",
        id: "mcp_incarnamind_note_read_passages-1700000000-10",
        done: true,
        failed: true,
      },
    ]);
    expect(steps4.filter((step) => step.kind === "said")).toEqual([
      { kind: "said", text: "\n\n   Done.", partId: "p1" },
    ]);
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

  // protects=an ACP title preview that turns out to be one of IncarnaMind's own Tools emits a dropped preview before the Tool's own step, a completed preview that never gets a kind still settles as done, and growing tool output stops the run at maxBytes (#4179); fails_when=the preview lingers beside our Tool, a kind-less preview stays going, or tool output bypasses maxBytes
  it("drops previews promoted to our Tool, settles kind-less previews as done, and stops when tool output exceeds maxBytes (#4179)", async () => {
    const run = async (updates: Record<string, unknown>[], maxBytes = 1024 * 1024) => {
      const steps: OwnAiProgress[] = [];
      const end = await runAcpConversation(GENERIC_PROGRAM, {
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
        maxBytes,
        stallMs: 10_000,
      });
      return { end, steps };
    };

    // Case 1: preview starts with only a title, then turns out to be our direct Tool (in_progress and completed paths).
    const promoted = await run([
      {
        sessionUpdate: "tool_call",
        toolCallId: "tc-ours-1",
        title: "Reading note",
        status: "pending",
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-ours-1",
        status: "in_progress",
        _meta: { toolName: "mcp__incarnamind_note__read_mind" },
        rawInput: { mindId: "m-1" },
      },
      { sessionUpdate: "tool_call_update", toolCallId: "tc-ours-1", status: "completed" },
      {
        sessionUpdate: "tool_call",
        toolCallId: "tc-ours-2",
        title: "Searching",
        status: "pending",
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-ours-2",
        status: "completed",
        _meta: { toolName: "mcp__incarnamind_note__search" },
      },
    ]);
    expect(promoted.end).toEqual({ kind: "finished", reply: "ok" });
    expect(promoted.steps.filter((step) => step.kind === "tool")).toEqual([
      { kind: "tool", name: "read_mind", id: "tc-ours-1", input: { mindId: "m-1" } },
      { kind: "tool", name: "read_mind", id: "tc-ours-1", done: true },
      { kind: "tool", name: "search", id: "tc-ours-2", done: true },
    ]);
    expect(promoted.steps.filter((step) => step.kind === "own")).toEqual([
      {
        kind: "own",
        id: "tc-ours-1",
        action: { kind: "other", value: "Reading note" },
        state: "going",
        preview: true,
      },
      {
        kind: "own",
        id: "tc-ours-1",
        action: { kind: "other", value: "Reading note" },
        state: "dropped",
        preview: true,
      },
      {
        kind: "own",
        id: "tc-ours-2",
        action: { kind: "other", value: "Searching" },
        state: "going",
        preview: true,
      },
      {
        kind: "own",
        id: "tc-ours-2",
        action: { kind: "other", value: "Searching" },
        state: "dropped",
        preview: true,
      },
    ]);

    // Case 2: a title-only preview that completes without a kind (or where actionOfTool returns null) settles as done (#4179).
    const kindless = await run([
      { sessionUpdate: "tool_call", toolCallId: "tc-kindless", title: "Step", status: "pending" },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-kindless",
        status: "completed",
        rawOutput: "finished",
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "tc-null-action",
        title: "Reading",
        kind: "read",
        status: "pending",
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-null-action",
        status: "completed",
        rawOutput: "contents",
      },
    ]);
    expect(kindless.end).toEqual({ kind: "finished", reply: "ok" });
    expect(kindless.steps.filter((step) => step.kind === "own")).toEqual([
      {
        kind: "own",
        id: "tc-kindless",
        action: { kind: "other", value: "Step" },
        state: "going",
        preview: true,
      },
      {
        kind: "own",
        id: "tc-kindless",
        action: { kind: "other", value: "Step" },
        state: "done",
        output: "finished",
      },
      {
        kind: "own",
        id: "tc-null-action",
        action: { kind: "other", value: "Reading" },
        state: "going",
        preview: true,
      },
      {
        kind: "own",
        id: "tc-null-action",
        action: { kind: "other", value: "Reading" },
        state: "done",
        preview: true,
        output: "contents",
      },
    ]);

    // Case 3: growing tool output alone trips maxBytes.
    const chunk = "y".repeat(2_000);
    await expect(
      run(
        [
          {
            sessionUpdate: "tool_call",
            toolCallId: "tc-out-1",
            title: "tool-1",
            status: "completed",
            rawOutput: chunk,
          },
          {
            sessionUpdate: "tool_call",
            toolCallId: "tc-out-2",
            title: "tool-2",
            status: "completed",
            rawOutput: chunk,
          },
        ],
        3_000,
      ),
    ).rejects.toThrow("more than IncarnaMind keeps");
  });

  // protects=OpenCode, Qwen Code and Kimi Code keep empty conversation-only exempt lists (todowrite/todo_write are not exempt), and the ACP adapter exempts only exact configured names while near-misses, subagents, and child-session calls stay non-exempt (#4050); fails_when=any ACP program exempts its own tools or the ACP adapter exempts a near-miss/subagent/child-session tool
  it("keeps ACP programs' exempt lists empty and marks only exact configured ACP tools conversationOnly (#4050)", async () => {
    expect(OPENCODE_CONVERSATION_ONLY_TOOLS.size).toBe(0);
    expect(QWEN_ACP_PROGRAM.conversationOnlyTools?.size ?? 0).toBe(0);
    expect(KIMI_ACP_PROGRAM.conversationOnlyTools?.size ?? 0).toBe(0);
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

  // protects=acpAdapter stores queued prompts lazily and evaluates them strictly at sendPrompt delivery (not when queued), so a Document moved behind a wall while a fix request waits in acpAdapter's queue never leaks the old quote (#4059, D1); fails_when=acpAdapter eagerly evaluates a queued prompt before turn 1 finishes.
  it("evaluates queued and initial prompts lazily at delivery in acpAdapter (D1)", async () => {
    let walled = false;
    let initialEvaluated = 0;
    let queuedEvaluated = 0;
    let sendMeanwhile: ((id: string, prompt: string | (() => string)) => void) | null = null;
    const steps: OwnAiProgress[] = [];

    const end = await runAcpConversation(GENERIC_PROGRAM, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "stale-initial-prompt",
      deliverPrompt: () => {
        initialEvaluated += 1;
        return "hold-until-permission";
      },
      session: null,
      kept: async () => {},
      own: {
        meanwhile: (send) => {
          sendMeanwhile = send;
        },
        ask: async () => {
          expect(sendMeanwhile).not.toBeNull();
          // Queue a follow-up while turn 1 is still in flight; it must NOT evaluate yet.
          sendMeanwhile?.("queued-fix-2", () => {
            queuedEvaluated += 1;
            return walled
              ? "gated-at-delivery: quote withheld"
              : "LEAKED-OLD-QUOTE: Secret revenue was $914,200";
          });
          expect(queuedEvaluated).toBe(0);
          // Move the Document behind a wall before turn 1 completes and turn 2 is sent.
          walled = true;
          return "once";
        },
      },
      progress: (step) => steps.push(step),
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    expect(initialEvaluated).toBe(1);
    expect(queuedEvaluated).toBe(1);
    expect(end).toEqual({
      kind: "finished",
      reply: "via=new server=incarnamind_note reply=gated-at-delivery: quote withheld",
    });
    expect(JSON.stringify(end)).not.toContain("LEAKED-OLD-QUOTE");
    expect(JSON.stringify(steps)).not.toContain("LEAKED-OLD-QUOTE");
  });

  // protects=when deliverPrompt throws at initial or queued delivery in acpAdapter, it falls back to deliverPrompt.plain instead of rejecting or sending stale preloaded prompt text (#4253); fails_when=a throwing deliverPrompt rejects the run or leaks the preloaded fallback prompt
  it("falls back to deliverPrompt.plain when initial or queued deliverPrompt throws (#4253)", async () => {
    let sendMeanwhile:
      | ((id: string, prompt: string | (() => string) | { (): string; plain: string }) => void)
      | null = null;
    const initialDeliver = Object.assign(
      () => {
        throw new Error("initial refusal at delivery");
      },
      { plain: "hold-until-permission" },
    );
    const queuedDeliver = Object.assign(
      () => {
        throw new Error("queued refusal at delivery");
      },
      { plain: "plain-queued-followup" },
    );

    const end = await runAcpConversation(GENERIC_PROGRAM, {
      path: "generic-acp",
      cwd: dir,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "LEAKED-INITIAL-PRELOAD",
      deliverPrompt: initialDeliver,
      session: null,
      kept: async () => {},
      own: {
        meanwhile: (send) => {
          sendMeanwhile = send;
        },
        ask: async () => {
          sendMeanwhile?.("queued-throwing", queuedDeliver);
          return "once";
        },
      },
      progress: () => {},
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    expect(end).toEqual({
      kind: "finished",
      reply: "via=new server=incarnamind_note reply=plain-queued-followup",
    });
    expect(JSON.stringify(end)).not.toContain("LEAKED-INITIAL-PRELOAD");
  });

  // protects=a request refused as the program is about to take it, as one quoting a Document shared no longer, fails the run and sends nothing (#822, #4253); fails_when=the request built before the refusal goes in its place, which the program would answer
  it("sends nothing when the request itself is refused at delivery (#822)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const end = await runAcpConversation(GENERIC_PROGRAM, {
        path: "generic-acp",
        cwd: dir,
        server: { command: "node", args: ["server.js"], env: {} },
        instructions: "Use tools.",
        prompt: "a quote shared no longer",
        deliverPrompt: Object.assign(
          () => {
            throw new InvalidInputError({
              key: "error.noteAsk.documentNotShared",
              values: { agent: "OpenCode" },
            });
          },
          { plain: "a quote shared no longer" },
        ),
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: () => {},
        signal: new AbortController().signal,
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      expect(end).toEqual({ kind: "failed", reason: "other" });
    } finally {
      warnSpy.mockRestore();
    }
  });

  // protects=acpAdapter resolves a symlinked conversation folder to its canonical realpath for both child process spawn cwd and ACP session/new cwd (#4253); fails_when=the symlink path leaks into spawn or session/new
  it("resolves a symlinked cwd to its canonical realpath for spawn and session/new (#4253)", async () => {
    const realWork = join(dir, "real-conversations");
    const linkWork = join(dir, "link-conversations");
    await mkdir(realWork, { recursive: true });
    await symlink(realWork, linkWork);
    const expected = await realpath(realWork);

    const end = await runAcpConversation(GENERIC_PROGRAM, {
      path: "generic-acp",
      cwd: linkWork,
      server: { command: "node", args: ["server.js"], env: {} },
      instructions: "Use tools.",
      prompt: "echo-cwd",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: () => {},
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    expect(starts[0]?.cwd).toBe(expected);
    expect(end).toEqual({
      kind: "finished",
      reply: `cwd=${expected}`,
    });
  });
});

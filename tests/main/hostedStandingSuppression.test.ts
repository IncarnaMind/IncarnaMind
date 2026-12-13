/**
 * Root standing-server suppression for hosted AI runs (#4049):
 * 1. Every hosted AI child gets `INCARNAMIND_HOSTED_RUN=1` in its environment.
 * 2. When `agentShim` is started as a standing Connect server (no `--hosted-session` arg) and sees
 *    `INCARNAMIND_HOSTED_RUN`, it answers `initialize` cleanly, returns zero Tools, and refuses
 *    every Tool call without ever connecting to the socket.
 * 3. IncarnaMind's own per-session grant servers pass `--hosted-session` in `args` and work
 *    normally even with `INCARNAMIND_HOSTED_RUN=1` in the environment.
 * 4. New ACP adapters attach the session server under `NOTE_SESSION_SERVER` (`"incarnamind_note"`),
 *    so any permission ask arriving under the standing name `"incarnamind"` is never auto-allowed.
 */
import { spawn as spawnNode } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiAsk, OwnAiRunner } from "../../src/core/adapters";
import type { AgentLaunch } from "../../src/core/api";
import { type AcpProgram, acpStdioMcpServer, runAcpConversation } from "../../src/main/acpAdapter";
import { GENERAL_ACP_ASKS } from "../../src/main/acpAsks";
import {
  HOSTED_RUN_ENV,
  HOSTED_SESSION_ARG,
  NOTE_SESSION_SERVER,
} from "../../src/shared/agentSocket";
import { legacyAgentClient } from "../helpers/agentClients";
import { startAgentsCore } from "../helpers/agents";
import { replyingModel } from "../helpers/models";

const launch = vi.hoisted(() => vi.fn());
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({
    spawn: launch,
    environment: async () => ({ PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }),
  }),
}));

const tempFolders: string[] = [];
afterEach(async () => {
  vi.clearAllMocks();
  for (const folder of tempFolders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

describe("hosted standing-server suppression", () => {
  // protects=a standing Connect agentShim launched inside a hosted AI run (INCARNAMIND_HOSTED_RUN=1 without --hosted-session) serves zero Tools and refuses Tool calls without touching the core (#4049); fails_when=the standing server leaks its Connect pairing's Tools or grant inside a hosted run
  it("suppresses the standing agentShim when INCARNAMIND_HOSTED_RUN=1 is set", async () => {
    const { core } = await startAgentsCore(replyingModel());
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Shared", description: "" });
      const mind = await core.createMind({ title: "Private Note", folderId: folder.id });
      const { launch: standingLaunch } = await core.connectAgent({
        name: "Standing Client",
        client: "cursor",
        folderIds: [folder.id],
      });
      expect(standingLaunch.args).not.toContain(HOSTED_SESSION_ARG);

      // With INCARNAMIND_HOSTED_RUN=1, the standing shim answers initialize, lists zero Tools,
      // and refuses Tool calls without connecting to IncarnaMind's socket.
      const suppressed = await legacyAgentClient({
        ...standingLaunch,
        env: { ...standingLaunch.env, [HOSTED_RUN_ENV]: "1" },
      });
      try {
        const listed = await suppressed.listTools();
        expect(listed.tools).toEqual([]);
        await expect(
          suppressed.callTool({ name: "read_mind", arguments: { mindId: mind.id } }),
        ).rejects.toThrow(/standing connection is disabled/i);
      } finally {
        await suppressed.close();
      }

      // Without INCARNAMIND_HOSTED_RUN, the exact same standing launch lists and serves Tools.
      const normal = await legacyAgentClient(standingLaunch);
      try {
        const listed = await normal.listTools();
        expect(listed.tools.some((tool) => tool.name === "read_mind")).toBe(true);
        const read = await normal.callTool({ name: "read_mind", arguments: { mindId: mind.id } });
        expect(JSON.stringify(read)).toContain("Private Note");
      } finally {
        await normal.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=a hosted session server (created for a Note conversation with --hosted-session in args) keeps serving its session grant even when INCARNAMIND_HOSTED_RUN=1 is inherited in its environment (#4049); fails_when=INCARNAMIND_HOSTED_RUN disables IncarnaMind's own session server too
  it("keeps the hosted session server working under INCARNAMIND_HOSTED_RUN=1", async () => {
    let capturedServer: AgentLaunch | null = null;
    let releaseTurn = () => {};
    const turnStarted = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    let finishTurn = () => {};
    const waitToFinish = new Promise<void>((resolve) => {
      finishTurn = resolve;
    });

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      async run(request) {
        capturedServer = request.server;
        releaseTurn();
        await waitToFinish;
        return { kind: "finished", reply: "Done." };
      },
    };

    const { core } = await startAgentsCore(replyingModel(), { ownAi: runner });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Shared", description: "" });
      const mind = await core.createMind({ title: "Session Note", folderId: folder.id });
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
      });
      core.on("consent.requested", (request) => {
        void core.respondToConsent(request.requestId, true);
      });

      const started = await core.askInNote({
        mindId: mind.id,
        words: "Read this note.",
      });
      expect(started.kind).toBe("started");
      await turnStarted;

      const server = capturedServer as AgentLaunch | null;
      expect(server).not.toBeNull();
      if (!server) throw new Error("Expected hosted session server launch");
      expect(server.args).toContain(HOSTED_SESSION_ARG);

      const client = await legacyAgentClient({
        ...server,
        env: { ...server.env, [HOSTED_RUN_ENV]: "1" },
      });
      try {
        const listed = await client.listTools();
        expect(listed.tools.some((tool) => tool.name === "read_mind")).toBe(true);
        const read = await client.callTool({ name: "read_mind", arguments: { mindId: mind.id } });
        expect(JSON.stringify(read)).toContain("Session Note");
      } finally {
        await client.close();
        finishTurn();
      }
    } finally {
      await core.close();
    }
  });

  // protects=an ACP run using NOTE_SESSION_SERVER sets INCARNAMIND_HOSTED_RUN=1 on its child and never auto-allows permission asks under the standing server name "incarnamind" (#4049); fails_when=a call on standing "incarnamind" is silently allowed without asking the User
  it("sets INCARNAMIND_HOSTED_RUN=1 on ACP children and refuses to auto-allow standing server asks", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "hosted-acp-suppression-")));
    tempFolders.push(dir);
    const script = join(dir, "fakeAcp.mjs");
    await writeFile(
      script,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
let nextReqId = 100;
const pending = new Map();
const askPermission = (toolCall) => new Promise((resolve) => {
  const id = nextReqId++;
  pending.set(id, resolve);
  send({
    jsonrpc: "2.0",
    id,
    method: "session/request_permission",
    params: {
      sessionId: "sess-1",
      toolCall,
      options: [
        { optionId: "allow_once", name: "Allow", kind: "allow_once" },
        { optionId: "reject_once", name: "Deny", kind: "reject_once" },
      ],
    },
  });
});
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined) {
    const resolve = pending.get(msg.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg.result);
    }
    return;
  }
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (msg.method === "session/new") {
    const names = (msg.params?.mcpServers ?? []).map((s) => s.name);
    if (!names.includes(${JSON.stringify(NOTE_SESSION_SERVER)})) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "missing session server" } });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-1" } });
  } else if (msg.method === "session/prompt") {
    // 1. Our session server (NOTE_SESSION_SERVER) must be auto-allowed without surfacing an ask.
    const ours = await askPermission({
      toolCallId: "call-ours",
      name: "mcp_${NOTE_SESSION_SERVER}_read_mind",
      title: "read_mind",
      kind: "other",
      rawInput: {},
    });
    // 2. Standing server name "incarnamind" (underscore form) must NOT be auto-allowed.
    const standing1 = await askPermission({
      toolCallId: "call-standing-1",
      name: "mcp_incarnamind_read_mind",
      title: "read_mind",
      kind: "other",
      rawInput: {},
    });
    // 3. Standing server name "incarnamind" (double-underscore form) must NOT be auto-allowed.
    const standing2 = await askPermission({
      toolCallId: "call-standing-2",
      name: "incarnamind__read_mind",
      title: "read_mind",
      kind: "other",
      rawInput: {},
    });
    // 4. Standing server name "incarnamind" (structured gemini-cli metadata) must NOT be auto-allowed.
    const standing3 = await askPermission({
      toolCallId: "call-standing-3",
      name: "read_mind",
      title: "read_mind",
      kind: "other",
      _meta: { "gemini-cli": { mcp: { server_name: "incarnamind", tool_name: "read_mind" } } },
      rawInput: {},
    });
    const outcome = (r) => r?.outcome?.optionId ?? r?.outcome?.outcome ?? "unknown";
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: JSON.stringify({
              hostedEnv: process.env.${HOSTED_RUN_ENV} ?? null,
              ours: outcome(ours),
              standing1: outcome(standing1),
              standing2: outcome(standing2),
              standing3: outcome(standing3),
            }),
          },
        },
      },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
    );

    let spawnedEnv: Record<string, string> = {};
    launch.mockImplementation(
      async (
        _command: string,
        _args: string[],
        options: { cwd?: string; env?: Record<string, string> },
      ) => {
        spawnedEnv = { ...(options.env ?? {}) };
        const child = spawnNode(process.execPath, [script], {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          stdio: "pipe",
        });
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        return child;
      },
    );

    const surfacedAsks: OwnAiAsk[] = [];
    const program: AcpProgram = {
      agent: "Test ACP",
      serverName: NOTE_SESSION_SERVER,
      asks: GENERAL_ACP_ASKS,
      prepareRun: async (run) => ({
        kind: "ready",
        args: ["--acp"],
        env: {},
        mcpServers: [acpStdioMcpServer(NOTE_SESSION_SERVER, run.server)],
        instructions: { kind: "delivered" },
        places: { home: dir, dataFolder: dir, conversation: dir },
      }),
    };

    const end = await runAcpConversation(program, {
      path: "fake-acp",
      cwd: dir,
      session: null,
      instructions: "",
      prompt: "Check permission isolation.",
      server: {
        command: process.execPath,
        args: ["-e", "process.exit(0)", HOSTED_SESSION_ARG],
        env: {},
      },
      own: {
        ask: async (asked) => {
          surfacedAsks.push(asked);
          return "deny";
        },
      },
      kept: async () => {},
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 30_000,
    });

    expect(spawnedEnv[HOSTED_RUN_ENV]).toBe("1");
    expect(end.kind).toBe("finished");
    if (end.kind !== "finished") return;
    const summary = JSON.parse(end.reply) as {
      hostedEnv: string | null;
      ours: string;
      standing1: string;
      standing2: string;
      standing3: string;
    };
    expect(summary).toEqual({
      hostedEnv: "1",
      ours: "reject_once",
      standing1: "reject_once",
      standing2: "reject_once",
      standing3: "reject_once",
    });
    // In "Asks first", every session/request_permission — including our session server — surfaces a card.
    expect(surfacedAsks).toHaveLength(4);
  });
});

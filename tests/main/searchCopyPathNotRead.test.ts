import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createOwnAi } from "../../src/main/ownAi";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { scriptedModels } from "../helpers/models";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({
  PATH: "",
  HOME: "",
  XDG_CONFIG_HOME: "",
  XDG_DATA_HOME: "",
}));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({ spawn: launch, environment: async () => shell }),
}));

/** Minimal Claude Code stream-json stand-in driven by a per-turn JSON plan file. */
const SCRIPTED_CLAUDE = `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.331 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }

const planFile = process.env.SCRIPTED_PLAN_FILE;
const say = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const v = JSON.parse(line);
  if (v.type === "control_request") {
    say({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: v.request_id,
        response: {
          models: [],
          current_permission_mode: "default",
          hooks_applied: true,
          hook_on_failure_supported: true,
        },
      },
    });
    return;
  }
  if (v.type !== "user") return;
  const plan = JSON.parse(readFileSync(planFile, "utf8"));
  say({
    type: "system",
    subtype: "init",
    session_id: "claude-s1",
    permissionMode: "default",
    model: "claude-haiku-5-5",
    tools: ["Read", "Grep", "Glob", "LS"],
    mcp_servers: [{ name: "incarnamind", status: "connected" }],
  });
  for (const call of plan.calls ?? []) {
    const input = Object.fromEntries(
      Object.entries(call.input ?? {}).map(([k, val]) => [
        k,
        val === "$CWD" ? process.cwd() : typeof val === "string" ? val.replace("$CWD/", process.cwd() + "/") : val,
      ]),
    );
    say({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: call.id, name: call.name, input }] },
    });
    say({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: call.id, content: call.output ?? "ok" }] },
    });
  }
  say({ type: "assistant", message: { content: [{ type: "text", text: plan.reply ?? "Done." }] } });
  say({ type: "result", subtype: "success", is_error: false, result: plan.reply ?? "Done." });
});
`;

/** Minimal OpenCode ACP stand-in driven by a per-turn JSON plan file. */
const SCRIPTED_OPENCODE = `
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.4.2"); process.exit(0); }
if (args[0] === "debug" && args[1] === "agents") {
  console.log(JSON.stringify([{ id: "build", mode: "primary", permissions: [{ action: "*", resource: "*", effect: "ask" }] }]));
  process.exit(0);
}
if (args[0] !== "acp") { process.exit(0); }

let mcpChild = null;
process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
(() => {
  const raw = process.env.OPENCODE_CONFIG_CONTENT;
  if (!raw) return;
  const cfg = JSON.parse(raw);
  const entry = cfg?.mcp?.servers?.incarnamind_note ?? cfg?.mcp?.incarnamind_note;
  if (!entry || !Array.isArray(entry.command) || entry.command.length < 2 || !existsSync(entry.command[1])) return;
  const env = {};
  for (const [k, v] of Object.entries(entry.environment ?? {})) {
    if (typeof v !== "string") continue;
    const match = /^\\{file:(.+)\\}$/.exec(v);
    env[k] = match ? readFileSync(match[1], "utf8") : v;
  }
  const child = spawn(entry.command[0], entry.command.slice(1), {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  mcpChild = child;
  const rl = createInterface({ input: child.stdout });
  let inited = false;
  rl.on("line", (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!inited && msg.id === 1 && msg.result) {
      inited = true;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
    }
  });
  child.stdin.write(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "opencode", version: "2.4.2" } },
  }) + "\\n");
})();

const planFile = process.env.SCRIPTED_PLAN_FILE;
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
let sessionId = "oc-s1";
let sessionCwd = process.cwd();
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "opencode", version: "2.4.2" } } });
    return;
  }
  if (msg.method === "session/new") {
    if (typeof msg.params?.cwd === "string" && msg.params.cwd !== "") sessionCwd = msg.params.cwd;
    send({
      id: msg.id,
      result: {
        sessionId,
        configOptions: [
          { id: "model", name: "Model", category: "model", type: "select", currentValue: "anthropic/claude-haiku-5-5", options: [{ value: "anthropic/claude-haiku-5-5", name: "Claude Haiku" }] },
          { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "build", options: [{ value: "build", name: "Build" }] },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/load" || msg.method === "session/resume") {
    if (typeof msg.params?.cwd === "string" && msg.params.cwd !== "") sessionCwd = msg.params.cwd;
    send({ id: msg.id, result: { sessionId: msg.params?.sessionId ?? sessionId } });
    return;
  }
  if (msg.method === "session/delete") { send({ id: msg.id, result: {} }); return; }
  if (msg.method !== "session/prompt") { send({ id: msg.id, result: {} }); return; }
  const plan = JSON.parse(readFileSync(planFile, "utf8"));
  for (const call of plan.calls ?? []) {
    const rawInput = Object.fromEntries(
      Object.entries(call.rawInput ?? {}).map(([k, val]) => [
        k,
        val === "$CWD" ? sessionCwd : typeof val === "string" ? val.replace("$CWD/", sessionCwd + "/") : val,
      ]),
    );
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: call.id,
          name: call.name,
          kind: call.kind,
          title: call.title ?? call.name,
          status: "in_progress",
          rawInput,
        },
      },
    });
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: call.id,
          name: call.name,
          kind: call.kind,
          status: "completed",
          rawInput,
          rawOutput: { stdout: call.output ?? "ok" },
        },
      },
    });
  }
  send({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: plan.reply ?? "Done." } },
    },
  });
  send({ id: msg.id, result: { stopReason: "end_turn" } });
});
`;

const workSteps = (event: NoteTurnEvent) =>
  (event.steps ?? []).filter((step) => step.kind !== "said");

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error("Expected started or sent turn");
  }
  const { turnId } = start;
  const done = () =>
    events.find(
      (event) =>
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped"),
    );
  const existing = done();
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Timed out waiting for turn ${turnId} to end`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

describe("Claude Code and OpenCode searches for a copy's path never record Document reads (#4392)", () => {
  let root: string;
  let claudeScript: string;
  let opencodeScript: string;
  let planFile: string;
  let dataDir: string;

  beforeAll(async () => {
    await buildAgentShim();
  });

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "search-copy-not-read-")));
    const bin = join(root, "bin");
    await mkdir(bin, { recursive: true });
    for (const cmd of ["claude", "opencode"]) {
      await writeFile(join(bin, cmd), "#!/bin/sh\nexit 0\n");
      await chmod(join(bin, cmd), 0o755);
      if (process.platform === "win32") await writeFile(join(bin, `${cmd}.cmd`), "@exit /b 0\r\n");
    }
    claudeScript = join(root, "fake-claude.mjs");
    opencodeScript = join(root, "fake-opencode.mjs");
    await writeFile(claudeScript, SCRIPTED_CLAUDE);
    await writeFile(opencodeScript, SCRIPTED_OPENCODE);
    planFile = join(root, "plan.json");
    dataDir = await createTempDataFolder();
    shell.PATH = bin;
    shell.HOME = join(root, "home");
    shell.XDG_CONFIG_HOME = join(root, "xdg-config");
    shell.XDG_DATA_HOME = join(root, "xdg-data");
    await mkdir(shell.HOME, { recursive: true });
    launch.mockReset();
    launch.mockImplementation(
      async (
        command: string,
        args: string[],
        options: { cwd?: string; env?: Record<string, string> },
      ) => {
        const script = command.includes("opencode") ? opencodeScript : claudeScript;
        return spawnNode(process.execPath, [script, ...args], {
          cwd: options.cwd,
          env: {
            ...process.env,
            HOME: shell.HOME,
            XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME,
            XDG_DATA_HOME: shell.XDG_DATA_HOME,
            SCRIPTED_PLAN_FILE: planFile,
            ...options.env,
          },
          stdio: ["pipe", "pipe", "pipe"],
        });
      },
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });

  async function startProgramCore(client: "claude-code" | "opencode") {
    const conversationsDir = join(root, `conversations-${client}`);
    const scratch = join(root, `scratch-${client}`);
    await mkdir(scratch, { recursive: true });
    const ownAi = createOwnAi({
      command: client === "claude-code" ? "claude" : null,
      codexCommand: null,
      opencodeCommand: client === "opencode" ? "opencode" : null,
      conversations: conversationsDir,
      acpScratchRoot: scratch,
      settleMs: 50,
    });
    const folderFor = (key: string) =>
      ownAi.folder ? ownAi.folder(key) : Promise.resolve(join(conversationsDir, key));
    const store = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => conversationsDir,
      stateFile: join(dataDir, `conversation-files-dirs-${client}.json`),
    });
    const core = startCore(dataDir, {
      agents: await agentsAdapter(dataDir),
      createChatModel: scriptedModels(checkingModel({}, [])).createChatModel,
      ownAi,
      conversationFiles: true,
      conversationFilesStore: store,
    });
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: client === "claude-code" ? "Claude Code" : "OpenCode",
      client,
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const sources = await createSourceFolder();
    const [alpha, beta] = await addAndProcess(core, [
      await writeSourceFile(sources, "Alpha.md", "Alpha berth depth is 11.4 metres.\nLine two.\n"),
      await writeSourceFile(sources, "Beta.md", "Beta quay crane capacity is 45 tonnes.\n"),
    ]);
    if (!alpha || !beta) throw new Error("Expected Alpha and Beta Documents");
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(alpha.id, folder.id);
    await core.assignDocumentGroup(beta.id, folder.id);
    const mind = await core.createMind({ title: "Harbour Note", folderId: folder.id });
    const setPlan = async (calls: Record<string, unknown>[], reply = "Done.") => {
      await writeFile(planFile, JSON.stringify({ calls, reply }));
    };
    return { core, alpha, beta, mind, pairing, events, setPlan, sources };
  }

  it("Claude Code Grep/Glob/LS searching for a copy's path records no read or Activity row, while a real Read in the same turn records once", async () => {
    const env = await startProgramCore("claude-code");
    try {
      const alphaRel = "library/Harbour/Alpha.txt";
      await env.setPlan([
        { id: "c1", name: "Grep", input: { pattern: alphaRel } },
        { id: "c2", name: "Grep", input: { path: "$CWD", pattern: alphaRel } },
        { id: "c3", name: "Grep", input: { path: "library/Harbour", pattern: alphaRel } },
        { id: "c4", name: "Glob", input: { pattern: alphaRel } },
        { id: "c5", name: "Grep", input: { path: alphaRel, pattern: "berth" } },
        { id: "c5a", name: "Grep", input: { path: "library/Harbour", pattern: "berth" } },
        { id: "c5b", name: "LS", input: { path: "library/Harbour" } },
        { id: "c5c", name: "LS", input: { path: "library" } },
      ]);
      const s1 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "Claude Code search only",
      });
      const e1 = await waitTurnEnded(env.core, s1, env.events);
      expect(e1.state).toBe("landed");
      expect(workSteps(e1)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: `library/Harbour ${alphaRel}`,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: `${alphaRel} berth`,
            inFolder: true,
            library: { kind: "document", name: "Alpha", query: "berth" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour berth",
            inFolder: true,
            library: { kind: "documents", query: "berth" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "list",
            value: "library/Harbour",
            inFolder: true,
            library: { kind: "folder", name: "Harbour" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "list",
            value: "library",
            inFolder: true,
            library: { kind: "library" },
          }),
        }),
      ]);
      expect(e1.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 0,
        partial: 0,
        untouched: 2,
      });
      const act1 = await env.core.listAgentActivity(env.pairing.id);
      expect(act1.filter((row) => row.documentIds?.includes(env.alpha.id))).toHaveLength(0);

      // Same three search shapes + a real Read of Alpha in one turn record Alpha exactly once.
      await env.setPlan([
        { id: "c6", name: "Grep", input: { pattern: alphaRel } },
        { id: "c7", name: "Grep", input: { path: ".", pattern: alphaRel } },
        { id: "c8", name: "Grep", input: { path: "library/Harbour", pattern: alphaRel } },
        { id: "c9", name: "Read", input: { file_path: `$CWD/${alphaRel}` } },
      ]);
      const s2 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "Claude Code search then read Alpha",
      });
      const e2 = await waitTurnEnded(env.core, s2, env.events);
      expect(e2.state).toBe("landed");
      expect(workSteps(e2)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: `library/Harbour ${alphaRel}`,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "call",
          tool: "read_passages",
          summary: "Alpha",
          documentId: env.alpha.id,
        }),
      ]);
      expect(e2.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 0,
        untouched: 1,
      });
      const act2 = await env.core.listAgentActivity(env.pairing.id);
      expect(act2.filter((row) => row.documentIds?.includes(env.alpha.id))).toHaveLength(1);
    } finally {
      await env.core.close();
      await rm(env.sources, { recursive: true, force: true });
    }
  });

  it("OpenCode grep/glob/list searching for a copy's path records no read or Activity row, while a real read in the same turn records once", async () => {
    const env = await startProgramCore("opencode");
    try {
      const alphaRel = "library/Harbour/Alpha.txt";
      await env.setPlan([
        { id: "o1", name: "grep", kind: "search", rawInput: { pattern: alphaRel } },
        { id: "o2", name: "grep", kind: "search", rawInput: { path: "$CWD", pattern: alphaRel } },
        {
          id: "o3",
          name: "grep",
          kind: "search",
          rawInput: { path: "library/Harbour", pattern: alphaRel },
        },
        { id: "o4", name: "glob", kind: "search", rawInput: { pattern: alphaRel } },
        { id: "o5", name: "grep", kind: "search", rawInput: { path: alphaRel, pattern: "berth" } },
        {
          id: "o5a",
          name: "grep",
          kind: "search",
          rawInput: { path: "library/Harbour", pattern: "berth" },
        },
        { id: "o5b", name: "list", kind: "search", rawInput: { path: "library/Harbour" } },
        { id: "o5c", name: "list", kind: "search", rawInput: { path: "library" } },
      ]);
      const s1 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "OpenCode search only",
      });
      const e1 = await waitTurnEnded(env.core, s1, env.events);
      expect(e1.state).toBe("landed");
      expect(workSteps(e1)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: `library/Harbour ${alphaRel}`,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: `${alphaRel} berth`,
            inFolder: true,
            library: { kind: "document", name: "Alpha", query: "berth" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour berth",
            inFolder: true,
            library: { kind: "documents", query: "berth" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "list",
            value: "library/Harbour",
            inFolder: true,
            library: { kind: "folder", name: "Harbour" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "list",
            value: "library",
            inFolder: true,
            library: { kind: "library" },
          }),
        }),
      ]);
      expect(e1.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 0,
        partial: 0,
        untouched: 2,
      });
      const act1 = await env.core.listAgentActivity(env.pairing.id);
      expect(act1.filter((row) => row.documentIds?.includes(env.alpha.id))).toHaveLength(0);

      // Same three search shapes + a real read of Alpha in one turn record Alpha exactly once.
      await env.setPlan([
        { id: "o6", name: "grep", kind: "search", rawInput: { pattern: alphaRel } },
        { id: "o7", name: "grep", kind: "search", rawInput: { path: ".", pattern: alphaRel } },
        {
          id: "o8",
          name: "grep",
          kind: "search",
          rawInput: { path: "library/Harbour", pattern: alphaRel },
        },
        { id: "o9", name: "read", kind: "read", rawInput: { filePath: `$CWD/${alphaRel}` } },
      ]);
      const s2 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "OpenCode search then read Alpha",
      });
      const e2 = await waitTurnEnded(env.core, s2, env.events);
      expect(e2.state).toBe("landed");
      expect(workSteps(e2)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: alphaRel,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: `library/Harbour ${alphaRel}`,
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "call",
          tool: "read_passages",
          summary: "Alpha",
          documentId: env.alpha.id,
        }),
      ]);
      expect(e2.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 0,
        untouched: 1,
      });
      const act2 = await env.core.listAgentActivity(env.pairing.id);
      expect(act2.filter((row) => row.documentIds?.includes(env.alpha.id))).toHaveLength(1);
    } finally {
      await env.core.close();
      await rm(env.sources, { recursive: true, force: true });
    }
  });
});

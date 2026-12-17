/**
 * Persistent binary-check cache across app restarts for all nine Note-conversation AI programs
 * (#4213):
 * 1. First request with no kept result runs the throwaway check once and keeps it in per-device
 *    SQLite `device_settings["ownAiPreflight"]` (SHA-256 fingerprint hash, appVersion, version;
 *    never raw env values or sign-in state).
 * 2. First request after an app restart with a kept result runs zero throwaway checks across all
 *    nine programs (claude-code, codex, opencode, qwen-code, kimi-code, antigravity, gemini-cli,
 *    goose, custom-acp) and returns the same answer, while Settings keeps checking live.
 * 3. Binary replaced re-runs the check; binary removed reports missing with zero spawns and drops
 *    the kept result.
 * 4. Version too old reports too-old without persisting; updating the binary, changing appVersion,
 *    or having a kept version below the current floor re-runs the check.
 * 5. Sign-in lapsed or initialize no-answer with a kept result runs zero throwaway checks, reports
 *    the plain-words problem from the request itself, and drops the kept result.
 * 6. Editing the custom ACP command probes live in Settings, drops the old kept check, and re-runs
 *    even when the executable path is unchanged with different script arguments.
 * 7. Two concurrent first requests in two Notes run one throwaway check, not two.
 * 8. Without consent, nothing runs and nothing is persisted.
 * 9. Scripted trace before vs after restart records the check, spawn, initialize, session/new, and
 *    ready stretches.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { createFencedGrantReadiness } from "../../src/core/agents/agentTransport";
import { OWN_AI_PREFLIGHT_KEY } from "../../src/core/agents/ownAiPreflightStore";
import type { RequestTraceEvent, RequestTraceStore } from "../../src/core/agents/requestTrace";
import type {
  AgentLaunch,
  NoteDraftEvent,
  NoteRequestStart,
  NoteTurnEvent,
} from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { resetProcesses } from "../../src/main/agentCommand";
import { createOwnAi } from "../../src/main/ownAi";
import { agentsAdapter, buildAgentShim, connectModernAgent } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

interface LoggedSpawn {
  program: string;
  executable: string;
  args: string[];
  home: string;
  atMs: number;
}

interface LoggedRpc {
  program: string;
  method: string;
  home: string;
  atMs: number;
}

interface ProgramState {
  version?: string;
  mode?: "ok" | "signed-out" | "crash" | "hang-init" | "stall";
  customProvider?: boolean;
  versionDelayMs?: number;
  initDelayMs?: number;
  sessionDelayMs?: number;
  reply?: string;
}

const PERSISTABLE_CLIENTS: readonly OwnAiClient[] = [
  "codex",
  "opencode",
  "qwen-code",
  "kimi-code",
  "antigravity",
  "gemini-cli",
  "goose",
];

const NON_PERSISTABLE_CLIENTS: readonly OwnAiClient[] = ["claude-code", "custom-acp"];

const ALL_NINE_CLIENTS: readonly OwnAiClient[] = [
  ...PERSISTABLE_CLIENTS,
  ...NON_PERSISTABLE_CLIENTS,
];

const DEFAULT_VERSIONS: Record<Exclude<OwnAiClient, "custom-acp">, string> = {
  "claude-code": "2.1.332 (Claude Code)",
  codex: "codex-cli 0.170.0",
  opencode: "2.4.2",
  "qwen-code": "0.29.1",
  "kimi-code": "2.3.1",
  antigravity: "1.5.20",
  "gemini-cli": "0.71.1",
  goose: "1.61.1",
};

const BINARY_NAMES: Record<Exclude<OwnAiClient, "custom-acp">, string> = {
  "claude-code": "claude",
  codex: "codex",
  opencode: "opencode",
  "qwen-code": "qwen",
  "kimi-code": "kimi",
  antigravity: "agy",
  "gemini-cli": "gemini",
  goose: "goose",
};

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function loginShellPath(): string | undefined {
  if (process.platform === "win32") return undefined;
  if (existsSync("/bin/bash")) return "/bin/bash";
  if (existsSync("/bin/zsh")) return "/bin/zsh";
  return "/bin/sh";
}

function readPersistedDevicePreflight(dataDir: string): Record<string, unknown> | null {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const row = db.get<{ value: string }>(
      "SELECT value FROM device_settings WHERE key = ? AND deleted_at IS NULL",
      [OWN_AI_PREFLIGHT_KEY],
    );
    return row ? (JSON.parse(row.value) as Record<string, unknown>) : null;
  } finally {
    db.close();
  }
}

function writePersistedDevicePreflight(
  dataDir: string,
  value: Record<string, unknown> | null,
): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run("DELETE FROM device_settings WHERE key = ?", [OWN_AI_PREFLIGHT_KEY]);
    if (value !== null) {
      const now = new Date().toISOString();
      db.run(
        "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [randomUUID(), OWN_AI_PREFLIGHT_KEY, JSON.stringify(value), now, now],
      );
    }
  } finally {
    db.close();
  }
}

function isThrowawayCheckSpawn(spawn: LoggedSpawn, realHome: string): boolean {
  const argsStr = spawn.args.join(" ");
  if (spawn.args.includes("--version")) return true;
  if (argsStr === "auth status" || argsStr === "login status") return true;
  if (spawn.args[0] === "debug") return false;
  // Isolated-home probeAcp runs with a temporary HOME outside the user's real HOME.
  if (spawn.home !== "" && spawn.home !== realHome) return true;
  return false;
}

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
  label = "",
): Promise<NoteTurnEvent> {
  expect(
    start.kind === "started" || start.kind === "sent",
    `${label}: ${JSON.stringify(start)}`,
  ).toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected started/sent for ${label}, got ${start.kind}`);
  }
  const { turnId } = start;
  const existing = events.find(
    (each) =>
      each.turnId === turnId &&
      (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
  );
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${turnId} (${label}) did not end in time`));
    }, 15_000);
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

function buildClaudeScript(stateFile: string): string {
  return `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const readState = () => {
  try { return JSON.parse(readFileSync(${JSON.stringify(stateFile)}, "utf8")); } catch { return {}; }
};
const state = readState();
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
if (process.argv.includes("--version")) {
  await delay(state.versionDelayMs ?? 0);
  console.log(state.version ?? "2.1.332 (Claude Code)");
  process.exit(0);
}
if (process.argv[2] === "auth" && process.argv[3] === "status") {
  process.exit(state.mode === "signed-out" ? 1 : 0);
}
if (process.argv[2] === "purge") process.exit(0);
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === "control_request") {
    const sub = msg.request?.subtype;
    if (sub === "initialize") {
      await delay(state.initDelayMs ?? 0);
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { hooks_applied: true, hook_on_failure_supported: true, models: [] } } });
      return;
    }
    if (sub === "get_settings") {
      send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { effective: { showThinkingSummaries: false } } } });
      return;
    }
    send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } });
    return;
  }
  if (msg.type === "user") {
    const cur = readState();
    send({ ...msg, isReplay: true });
    send({ type: "system", subtype: "init", session_id: "claude-s1", tools: [], mcp_servers: [{ name: "incarnamind", status: "connected" }] });
    if (cur.mode === "signed-out") {
      send({ type: "assistant", error: "authentication_failed", message: { content: [] } });
      send({ type: "result", subtype: "error_during_execution", is_error: true });
    } else {
      send({ type: "result", subtype: "success", is_error: false, result: cur.reply ?? "Answered by claude-code." });
    }
  }
});
`;
}

function buildCodexScript(stateFile: string, rpcLogFile?: string): string {
  const rpcLogLine = rpcLogFile
    ? `if (typeof msg.method === "string") appendFileSync(${JSON.stringify(rpcLogFile)}, JSON.stringify({ program: "codex", method: msg.method, home: process.env.HOME ?? "", atMs: Date.now() }) + "\\n");`
    : "";
  return `
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const readState = () => {
  try { return JSON.parse(readFileSync(${JSON.stringify(stateFile)}, "utf8")); } catch { return {}; }
};
const state = readState();
const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
if (process.argv.includes("--version")) {
  await delay(state.versionDelayMs ?? 0);
  if (state.mode === "crash" || state.mode === "hang-init") process.exit(1);
  console.log(state.version ?? "codex-cli 0.170.0");
  process.exit(0);
}
if (process.argv[2] === "login" && process.argv[3] === "status") {
  if (state.mode === "signed-out" || state.customProvider) { console.error("Not logged in"); process.exit(1); }
  console.log("Logged in");
  process.exit(0);
}
const say = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
if (state.mode === "crash") process.exit(1);
let threadId = "thr-1";
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  ${rpcLogLine}
  const cur = readState();
  if (msg.method === "initialize") {
    await delay(cur.initDelayMs ?? 0);
    if (cur.mode === "crash") { process.exit(1); }
    if (cur.mode === "hang-init") { return; }
    const ver = (cur.version ?? "codex-cli 0.170.0").match(/\\d+\\.\\d+\\.\\d+/)?.[0] ?? "0.170.0";
    say({ id: msg.id, result: { userAgent: "codex-fake/" + ver } });
    return;
  }
  if (msg.method === "config/read") {
    say({
      id: msg.id,
      result: {
        config: cur.customProvider
          ? {
              model_provider: "local",
              model_providers: {
                local: {
                  name: "Local",
                  base_url: "http://127.0.0.1:1/v1",
                  wire_api: "responses",
                  requires_openai_auth: false,
                },
              },
            }
          : {},
      },
    });
    return;
  }
  if (msg.method === "model/list") {
    say({ id: msg.id, result: { data: [] } });
    return;
  }
  if (msg.method === "thread/start" || msg.method === "thread/resume") {
    await delay(cur.sessionDelayMs ?? 0);
    say({ id: msg.id, result: { thread: { id: threadId } } });
    return;
  }
  if (msg.method === "thread/read") {
    say({ id: msg.id, result: { thread: { id: threadId } } });
    return;
  }
  if (msg.method === "thread/memoryMode/set") {
    say({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === "turn/start") {
    const turnId = "turn-1";
    say({ id: msg.id, result: { turn: { id: turnId } } });
    if (cur.mode === "stall") return;
    if (cur.mode === "signed-out") {
      say({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "failed", error: { codexErrorInfo: "unauthorized", message: "Unauthorized" }, items: [] } } });
      return;
    }
    const text = cur.reply ?? "Answered by codex.";
    say({ method: "item/started", params: { threadId, turnId, item: { type: "agentMessage", id: "m-1", text: "", phase: "final_answer" } } });
    say({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: "m-1", delta: text } });
    say({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: "m-1", text, phase: "final_answer" } } });
    say({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed", error: null, items: [] } } });
  }
});
`;
}

function buildAcpScript(
  program: string,
  defaultVersion: string,
  stateFile: string,
  logFile?: string,
  rpcLogFile?: string,
): string {
  const logSnippet = logFile
    ? `appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: ${JSON.stringify(program)}, executable: process.execPath, args: process.argv.slice(2), home: process.env.HOME ?? "", atMs: Date.now() }) + "\\n");`
    : "";
  const rpcLogLine = rpcLogFile
    ? `if (typeof msg.method === "string") appendFileSync(${JSON.stringify(rpcLogFile)}, JSON.stringify({ program: ${JSON.stringify(program)}, method: msg.method, home: process.env.HOME ?? "", atMs: Date.now() }) + "\\n");`
    : "";
  return `
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
${logSnippet}
const readState = () => {
  try { return JSON.parse(readFileSync(${JSON.stringify(stateFile)}, "utf8")); } catch { return {}; }
};
const state = readState();
const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
if (process.argv.includes("--version")) {
  await delay(state.versionDelayMs ?? 0);
  if (state.mode === "crash" || state.mode === "hang-init") process.exit(1);
  console.log(state.version ?? ${JSON.stringify(defaultVersion)});
  process.exit(0);
}
if (process.argv[2] === "debug") {
  console.log(process.argv[3] === "agents" ? "[]" : "{}");
  process.exit(0);
}
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
if (state.mode === "crash") process.exit(1);
let mcpChild = null;
const connectMcp = (servers) => {
  if (mcpChild) return;
  let cmd = null;
  let args = [];
  const env = { ...process.env };
  const target = Array.isArray(servers)
    ? servers.find((s) => s && typeof s.command === "string")
    : null;
  if (target) {
    cmd = target.command;
    args = Array.isArray(target.args) ? target.args : [];
    if (Array.isArray(target.env)) {
      for (const pair of target.env) {
        if (pair && typeof pair.name === "string" && typeof pair.value === "string") {
          env[pair.name] = pair.value;
        }
      }
    }
  } else if (process.env.OPENCODE_CONFIG_CONTENT) {
    try {
      const cfg = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
      const entry =
        cfg?.mcp?.servers?.incarnamind_note ??
        cfg?.mcp?.incarnamind_note ??
        Object.values(cfg?.mcp ?? {}).find((e) => e && Array.isArray(e.command));
      if (entry && Array.isArray(entry.command) && entry.command.length > 0) {
        cmd = entry.command[0];
        args = entry.command.slice(1);
        for (const [k, v] of Object.entries(entry.environment ?? {})) {
          if (typeof v !== "string") continue;
          const m = /^\\{file:(.+)\\}$/.exec(v);
          env[k] = m ? readFileSync(m[1], "utf8").trim() : v;
        }
      }
    } catch {}
  }
  if (!cmd) return;
  const child = spawn(cmd, args, { env, stdio: ["pipe", "pipe", "ignore"] });
  mcpChild = child;
  const lines = createInterface({ input: child.stdout });
  let initDone = false;
  lines.on("line", (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (!initDone && m.id === 1 && m.result) {
      initDone = true;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
    }
  });
  child.stdin.write(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: ${JSON.stringify(program)}, version: "1.0.0" } },
  }) + "\\n");
};
process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
let sessionSeq = 0;
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  ${rpcLogLine}
  const cur = readState();
  if (msg.method === "initialize") {
    await delay(cur.initDelayMs ?? 0);
    if (cur.mode === "crash") process.exit(1);
    if (cur.mode === "hang-init") return;
    // OpenCode connects its OPENCODE_CONFIG_CONTENT MCP server before session/new (#3966).
    if (process.env.OPENCODE_CONFIG_CONTENT) connectMcp(undefined);
    const ver = cur.version ?? ${JSON.stringify(defaultVersion)};
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: ${JSON.stringify(program)}, version: ver } } });
    return;
  }
  if (msg.method === "session/new") {
    connectMcp(msg.params?.mcpServers);
    await delay(cur.sessionDelayMs ?? 0);
    sessionSeq += 1;
    send({ id: msg.id, result: { sessionId: ${JSON.stringify(program)} + "-s" + sessionSeq } });
    return;
  }
  if (msg.method === "session/set_mode" || msg.method === "session/set_config_option") {
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    if (cur.mode === "stall") return;
    if (cur.mode === "signed-out") {
      send({ id: msg.id, error: { code: -32000, message: "Unauthorized: please sign in again." } });
      return;
    }
    const text = cur.reply ?? ${JSON.stringify(`Answered by ${program}.`)};
    send({ method: "session/update", params: { sessionId: msg.params?.sessionId ?? "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`;
}

async function enableProgram(core: Core, client: OwnAiClient): Promise<string> {
  const settings = await core.setOwnAiProgram(client, true);
  const pairing = settings.pairings.find((p) => p.client === client);
  expect(pairing, `${client} pairing should exist`).toBeDefined();
  return pairing?.id ?? "";
}

describe("persisted own-AI binary check across app restarts (#4213)", () => {
  let root: string;
  let dataDir: string;
  let home: string;
  let bin: string;
  let applications: string;
  let conversations: string;
  let acpScratch: string;
  let logFile: string;
  let rpcLogFile: string;
  let shimScript: string;
  let stateFiles: Record<OwnAiClient, string>;
  let scriptFiles: Record<OwnAiClient, string>;
  let customScriptB: string;
  let customStateB: string;
  let baseEnv: NodeJS.ProcessEnv;

  const setProgramState = async (client: OwnAiClient, state: ProgramState): Promise<void> => {
    await writeFile(stateFiles[client], JSON.stringify(state));
  };

  const readSpawns = async (): Promise<LoggedSpawn[]> => {
    const raw = await readFile(logFile, "utf8").catch(() => "");
    return raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as LoggedSpawn);
  };

  const clearSpawns = async (): Promise<void> => {
    await writeFile(logFile, "");
    await writeFile(rpcLogFile, "");
  };

  const readRpcs = async (): Promise<LoggedRpc[]> => {
    const raw = await readFile(rpcLogFile, "utf8").catch(() => "");
    return raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as LoggedRpc);
  };

  const writeExecutableStub = async (
    name: string,
    scriptPath: string,
    programLabel: string,
    padding = "",
  ): Promise<string> => {
    const ext = process.platform === "win32" ? ".cmd" : "";
    const target = join(bin, `${name}${ext}`);
    const wrapper = join(
      root,
      `wrap-${programLabel}-${Math.random().toString(36).slice(2, 8)}.mjs`,
    );
    await writeFile(
      wrapper,
      `
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
appendFileSync(
  ${JSON.stringify(logFile)},
  JSON.stringify({ program: ${JSON.stringify(programLabel)}, executable: ${JSON.stringify(target)}, args: process.argv.slice(2), home: process.env.HOME ?? "", atMs: Date.now() }) + "\\n",
);
const res = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(scriptPath)}, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: process.env,
});
process.exit(res.status ?? 1);
`,
    );
    if (process.platform === "win32") {
      await writeFile(
        target,
        `@echo off\r\nrem ${padding}\r\n"${process.execPath}" "${wrapper}" %*\r\n`,
      );
    } else {
      await writeFile(
        target,
        `#!/bin/sh\n# ${padding}\nexec ${shellQuote(process.execPath)} ${shellQuote(wrapper)} "$@"\n`,
      );
      await chmod(target, 0o755);
    }
    return target;
  };

  const startSession = async (
    options: {
      build?: string;
      requestTraces?: RequestTraceStore;
      traceAllPrograms?: boolean;
      stallMs?: number;
      dataDir?: string;
    } = {},
  ) => {
    const dir = options.dataDir ?? dataDir;
    const baseOwnAi = createOwnAi({
      conversations,
      acpScratchRoot: acpScratch,
      extraSearchFolders: async () => [bin],
      warmIdleMs: 5_000,
      ...(options.stallMs !== undefined && { stallMs: options.stallMs }),
    });
    const leaseKeys: Array<{ client: OwnAiClient; conversationKey: string; leaseKey: string }> = [];
    const ownAi: typeof baseOwnAi = {
      ...baseOwnAi,
      run: (req) => {
        if (req.leaseKey !== undefined && req.conversation?.key) {
          leaseKeys.push({
            client: req.client,
            conversationKey: req.conversation.key,
            leaseKey: req.leaseKey,
          });
        }
        return baseOwnAi.run(req);
      },
    };
    const core = startCore(dir, {
      build: options.build ?? "1.0.0+test",
      paths: { dataDir: dir, home, documents: join(dir, "Documents"), tempDir: join(root, "tmp") },
      ownAi,
      ...(options.requestTraces && { requestTraces: options.requestTraces }),
      ...(options.traceAllPrograms !== undefined && {
        traceAllOwnAiPrograms: options.traceAllPrograms,
      }),
      agents: {
        ...(await agentsAdapter(dir)),
        shimScript,
        applications: [applications],
        commandFolders: async () => [bin],
        openLink: async () => undefined,
      },
      shell: {
        openPath: async () => undefined,
        showItemInFolder: () => undefined,
      },
    });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    return { core, ownAi, events, leaseKeys };
  };

  beforeEach(async () => {
    root = await createTempDataFolder();
    dataDir = await createTempDataFolder();
    home = join(root, "home");
    bin = join(root, "bin");
    applications = join(root, "apps");
    conversations = join(root, "conversations");
    acpScratch = join(root, "acp-scratch");
    logFile = join(root, "spawns.jsonl");
    rpcLogFile = join(root, "rpcs.jsonl");
    await mkdir(home, { recursive: true });
    await mkdir(bin, { recursive: true });
    await mkdir(applications, { recursive: true });
    await mkdir(conversations, { recursive: true });
    await mkdir(acpScratch, { recursive: true });
    await mkdir(join(root, "tmp"), { recursive: true });
    await mkdir(join(home, ".config"), { recursive: true });
    await mkdir(join(home, ".local", "share"), { recursive: true });
    shimScript = await buildAgentShim();

    stateFiles = Object.fromEntries(
      ALL_NINE_CLIENTS.map((client) => [client, join(root, `state-${client}.json`)]),
    ) as Record<OwnAiClient, string>;
    for (const client of ALL_NINE_CLIENTS) {
      await setProgramState(client, { mode: "ok" });
    }

    scriptFiles = {} as Record<OwnAiClient, string>;
    scriptFiles["claude-code"] = join(root, "claude.mjs");
    await writeFile(scriptFiles["claude-code"], buildClaudeScript(stateFiles["claude-code"]));
    scriptFiles.codex = join(root, "codex.mjs");
    await writeFile(scriptFiles.codex, buildCodexScript(stateFiles.codex, rpcLogFile));
    for (const client of [
      "opencode",
      "qwen-code",
      "kimi-code",
      "antigravity",
      "gemini-cli",
      "goose",
    ] as const) {
      scriptFiles[client] = join(root, `${client}.mjs`);
      await writeFile(
        scriptFiles[client],
        buildAcpScript(client, DEFAULT_VERSIONS[client], stateFiles[client], undefined, rpcLogFile),
      );
    }
    scriptFiles["custom-acp"] = join(root, "custom-acp-a.mjs");
    await writeFile(
      scriptFiles["custom-acp"],
      buildAcpScript("custom-acp", "1.0.0", stateFiles["custom-acp"], logFile),
    );
    customStateB = join(root, "state-custom-b.json");
    await writeFile(customStateB, JSON.stringify({ mode: "ok", reply: "Answered by custom-b." }));
    customScriptB = join(root, "custom-acp-b.mjs");
    await writeFile(customScriptB, buildAcpScript("custom-acp-b", "1.0.0", customStateB, logFile));

    for (const client of ALL_NINE_CLIENTS) {
      if (client === "custom-acp") continue;
      await writeExecutableStub(BINARY_NAMES[client], scriptFiles[client], client);
    }

    const sep = process.platform === "win32" ? ";" : ":";
    const fullPath = [
      bin,
      dirname(process.execPath),
      ...(process.platform === "win32" ? [process.env.PATH ?? ""] : ["/usr/bin", "/bin"]),
    ]
      .filter(Boolean)
      .join(sep);
    const shell = loginShellPath();
    baseEnv = {
      ...(process.platform === "win32" ? process.env : {}),
      PATH: fullPath,
      HOME: home,
      USERPROFILE: home,
      ZDOTDIR: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ sentinelSecret: "must-never-persist-raw" }),
      ...(shell ? { SHELL: shell } : {}),
    };
    if (process.platform !== "win32") {
      const profileBody = [
        `export PATH=${shellQuote(fullPath)}`,
        `export HOME=${shellQuote(home)}`,
        `export XDG_CONFIG_HOME=${shellQuote(join(home, ".config"))}`,
        `export XDG_DATA_HOME=${shellQuote(join(home, ".local", "share"))}`,
        `export OPENCODE_CONFIG_CONTENT=${shellQuote(baseEnv.OPENCODE_CONFIG_CONTENT ?? "")}`,
        "",
      ].join("\n");
      for (const file of [".bash_profile", ".bashrc", ".profile", ".zprofile", ".zshrc"]) {
        await writeFile(join(home, file), profileBody);
      }
    }
    resetProcesses({
      env: baseEnv,
      ...(shell ? { shell } : {}),
      refreshIntervalMs: 60_000,
    });
  });

  afterEach(async () => {
    resetProcesses();
    await rm(root, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });

  it("runs the throwaway check once on first request, persists hashed fingerprints for the 7 version-reporting programs only, skips checks after restart, and keeps claude-code, custom-acp and Settings checking live", async () => {
    const pairingIds = new Map<OwnAiClient, string>();
    let noteId = "";
    const customCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptFiles["custom-acp"])}`;

    // Session 1: no kept checks -> each of the 9 programs runs its throwaway check once.
    const s1 = await startSession();
    try {
      const note = await s1.core.createMind({ title: "All Nine" });
      noteId = note.id;
      const setCustom = await s1.core.setCustomAcpCommand(customCmd);
      expect(setCustom.result.kind).toBe("ready");

      for (const client of ALL_NINE_CLIENTS) {
        pairingIds.set(client, await enableProgram(s1.core, client));
      }
      await clearSpawns();

      for (const client of ALL_NINE_CLIENTS) {
        const before = (await readSpawns()).length;
        const started = await s1.core.askInNote({
          mindId: noteId,
          pairingId: pairingIds.get(client) ?? "",
          words: `Hello ${client}`,
        });
        const ended = await waitTurnEnded(s1.core, started, s1.events, `cold:${client}`);
        expect(ended.state, `${client} cold turn`).toBe("landed");
        expect(ended.reply).toBe(`Answered by ${client}.`);
        const spawns = (await readSpawns()).slice(before).filter((sp) => sp.program === client);
        const checkSpawns = spawns.filter((sp) => isThrowawayCheckSpawn(sp, home));
        expect(
          checkSpawns.length,
          `${client} should run throwaway check on cold start`,
        ).toBeGreaterThanOrEqual(1);
      }
    } finally {
      await s1.core.close();
    }

    // Verify per-device SQLite persistence: 7 version-reporting programs stored with hashed fingerprints,
    // no raw secrets/sign-in state, and neither claude-code nor custom-acp persisted.
    const persisted = readPersistedDevicePreflight(dataDir);
    expect(persisted).not.toBeNull();
    const persistedJson = JSON.stringify(persisted);
    expect(persistedJson).not.toContain("must-never-persist-raw");
    expect(persistedJson).not.toContain("signed");
    for (const client of PERSISTABLE_CLIENTS) {
      const entry = persisted?.[client] as
        | { fingerprint?: string; appVersion?: string; version?: string }
        | undefined;
      expect(entry?.fingerprint, `${client} hash`).toMatch(/^[0-9a-f]{64}$/);
      expect(entry?.appVersion).toBe("1.0.0+test");
    }
    for (const client of NON_PERSISTABLE_CLIENTS) {
      expect(persisted?.[client], `${client} must keep no persisted pass`).toBeUndefined();
    }

    // Session 2: simulated app restart on the same dataDir -> ZERO throwaway checks for the 7;
    // claude-code and custom-acp check live as on main.
    await clearSpawns();
    const s2 = await startSession();
    try {
      for (const client of ALL_NINE_CLIENTS) {
        const before = (await readSpawns()).length;
        const started = await s2.core.askInNote({
          mindId: noteId,
          pairingId: pairingIds.get(client) ?? "",
          words: `After restart ${client}`,
        });
        const ended = await waitTurnEnded(s2.core, started, s2.events, `warm:${client}`);
        expect(ended.state, `${client} warm-restart turn`).toBe("landed");
        expect(ended.reply).toBe(`Answered by ${client}.`);
        const spawns = (await readSpawns()).slice(before).filter((sp) => sp.program === client);
        const checkSpawns = spawns.filter((sp) => isThrowawayCheckSpawn(sp, home));
        if (PERSISTABLE_CLIENTS.includes(client)) {
          expect(checkSpawns, `${client} must skip throwaway check after restart`).toEqual([]);
        } else {
          expect(
            checkSpawns.length,
            `${client} must keep checking live after restart`,
          ).toBeGreaterThanOrEqual(1);
        }
        expect(spawns.length, `${client} still runs the real request`).toBeGreaterThanOrEqual(1);
      }

      // Settings keeps checking live as today: setCustomAcpCommand spawns a live probe.
      await clearSpawns();
      const reprobed = await s2.core.setCustomAcpCommand(customCmd);
      expect(reprobed.result.kind).toBe("ready");
      const settingsSpawns = (await readSpawns()).filter(
        (sp) => sp.program === "custom-acp" && isThrowawayCheckSpawn(sp, home),
      );
      expect(settingsSpawns.length).toBeGreaterThanOrEqual(1);
    } finally {
      await s2.core.close();
    }
  });

  // protects=a kept pass never lets a program below the version floor run behind an unchanged shell stub (asdf/pnpm shim shape), drops the row on version mismatch, and gives main's exact outcome across ACP, OpenCode, Codex, and Claude Code; fails_when=a swapped target below the floor runs on a kept pass or returns the wrong outcome
  it("enforces the version floor behind an unchanged shell stub across ACP, OpenCode, Codex, and Claude Code, and rechecks on version change", async () => {
    const targets = ["antigravity", "opencode", "codex", "claude-code"] as const;
    const pairingIds = new Map<OwnAiClient, string>();
    let noteId = "";

    const s1 = await startSession();
    try {
      noteId = (await s1.core.createMind({ title: "Shell Stub Swap" })).id;
      for (const client of targets) {
        pairingIds.set(client, await enableProgram(s1.core, client));
        const started = await s1.core.askInNote({
          mindId: noteId,
          pairingId: pairingIds.get(client) ?? "",
          words: `Warm ${client}`,
        });
        expect(
          (await waitTurnEnded(s1.core, started, s1.events, `stub-warm:${client}`)).state,
        ).toBe("landed");
      }
    } finally {
      await s1.core.close();
    }

    // Swap the target version behind unchanged shell stubs to below each program's minimum floor.
    await setProgramState("antigravity", { version: "1.5.19", mode: "ok" });
    await setProgramState("opencode", { version: "2.4.1", mode: "ok" });
    await setProgramState("codex", { version: "codex-cli 0.169.0", mode: "ok" });
    await setProgramState("claude-code", { version: "2.1.100 (Claude Code)", mode: "ok" });

    const s2 = await startSession();
    try {
      const agy = await s2.core.askInNote({
        mindId: noteId,
        pairingId: pairingIds.get("antigravity") ?? "",
        words: "Stub downgrade agy",
      });
      expect(agy).toMatchObject({
        kind: "problem",
        problem: "too-old",
        versions: { found: "1.5.19", lowest: "1.5.20" },
      });

      const oc = await s2.core.askInNote({
        mindId: noteId,
        pairingId: pairingIds.get("opencode") ?? "",
        words: "Stub downgrade opencode",
      });
      expect(oc).toEqual({ kind: "link" });

      const cx = await s2.core.askInNote({
        mindId: noteId,
        pairingId: pairingIds.get("codex") ?? "",
        words: "Stub downgrade codex",
      });
      expect(cx).toEqual({ kind: "link" });

      const cc = await s2.core.askInNote({
        mindId: noteId,
        pairingId: pairingIds.get("claude-code") ?? "",
        words: "Stub downgrade claude",
      });
      expect(cc).toMatchObject({
        kind: "problem",
        problem: "too-old",
        versions: { found: "2.1.100", lowest: "2.1.248" },
      });
      expect(s2.events.filter((e) => e.state === "landed")).toEqual([]);
    } finally {
      await s2.core.close();
    }
    const afterDowngrade = readPersistedDevicePreflight(dataDir);
    expect(afterDowngrade?.antigravity).toBeUndefined();
    expect(afterDowngrade?.opencode).toBeUndefined();
    expect(afterDowngrade?.codex).toBeUndefined();

    // Re-warm antigravity at 1.5.20, then upgrade behind the unchanged stub to 1.6.0 -> drops old row, rechecks once, persists 1.6.0, and lands.
    await setProgramState("antigravity", { version: "1.5.20", mode: "ok" });
    const s3 = await startSession();
    try {
      const started = await s3.core.askInNote({
        mindId: noteId,
        pairingId: pairingIds.get("antigravity") ?? "",
        words: "Warm 1.5.20",
      });
      expect((await waitTurnEnded(s3.core, started, s3.events)).state).toBe("landed");
    } finally {
      await s3.core.close();
    }
    await setProgramState("antigravity", { version: "1.6.0", mode: "ok" });
    await clearSpawns();
    const s4 = await startSession();
    try {
      const started = await s4.core.askInNote({
        mindId: noteId,
        pairingId: pairingIds.get("antigravity") ?? "",
        words: "Upgraded behind stub",
      });
      expect((await waitTurnEnded(s4.core, started, s4.events)).state).toBe("landed");
      const checkSpawns = (await readSpawns()).filter(
        (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
      );
      expect(checkSpawns.length).toBe(2);
    } finally {
      await s4.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.antigravity).toMatchObject({ version: "1.6.0" });
  });

  it("re-runs the check when the binary is replaced, and reports missing with zero spawns and drops the kept check when removed", async () => {
    let noteId = "";
    let pairingId = "";

    const s1 = await startSession();
    try {
      noteId = (await s1.core.createMind({ title: "Binary Lifecycle" })).id;
      pairingId = await enableProgram(s1.core, "antigravity");
      const started = await s1.core.askInNote({ mindId: noteId, pairingId, words: "Initial" });
      expect((await waitTurnEnded(s1.core, started, s1.events)).state).toBe("landed");
    } finally {
      await s1.core.close();
    }
    const firstHash = (
      readPersistedDevicePreflight(dataDir)?.antigravity as { fingerprint: string }
    )?.fingerprint;
    expect(firstHash).toMatch(/^[0-9a-f]{64}$/);

    // Replace binary on disk (different size/content -> new fingerprint).
    const binaryPath = await writeExecutableStub(
      BINARY_NAMES.antigravity,
      scriptFiles.antigravity,
      "antigravity",
      "replaced-binary-with-different-byte-size",
    );
    await clearSpawns();
    const s2 = await startSession();
    try {
      const started = await s2.core.askInNote({
        mindId: noteId,
        pairingId,
        words: "After replace",
      });
      expect((await waitTurnEnded(s2.core, started, s2.events)).state).toBe("landed");
      const checkSpawns = (await readSpawns()).filter(
        (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
      );
      expect(checkSpawns.length).toBe(2);
    } finally {
      await s2.core.close();
    }
    const replacedHash = (
      readPersistedDevicePreflight(dataDir)?.antigravity as { fingerprint: string }
    )?.fingerprint;
    expect(replacedHash).toMatch(/^[0-9a-f]{64}$/);
    expect(replacedHash).not.toBe(firstHash);

    // Remove binary from disk -> restart reports missing with 0 subprocesses and drops kept result.
    await rm(binaryPath, { force: true });
    await clearSpawns();
    const s3 = await startSession();
    try {
      const res = await s3.core.askInNote({ mindId: noteId, pairingId, words: "After removal" });
      expect(res).toMatchObject({ kind: "problem", problem: "missing" });
      expect(await readSpawns()).toEqual([]);
    } finally {
      await s3.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.antigravity).toBeUndefined();
  });

  // protects=a saved check is used only for the exact program it was made for: a damaged row, a row the app can't read, the program reached at another real path, or a program made unreadable each get the live check or an honest problem (#4213); fails_when=any of them lands from the saved row without the live check
  it("checks again for a damaged saved row, a program at another path, and an unreadable program", async () => {
    const checkSpawns = async () =>
      (await readSpawns()).filter(
        (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
      );
    let noteId = "";
    let pairingId = "";
    const s1 = await startSession();
    try {
      noteId = (await s1.core.createMind({ title: "Saved Row Edges" })).id;
      pairingId = await enableProgram(s1.core, "antigravity");
      const started = await s1.core.askInNote({ mindId: noteId, pairingId, words: "Seed" });
      expect((await waitTurnEnded(s1.core, started, s1.events)).state).toBe("landed");
    } finally {
      await s1.core.close();
    }
    const seeded = (readPersistedDevicePreflight(dataDir)?.antigravity ?? {}) as {
      fingerprint: string;
    };
    expect(seeded.fingerprint).toMatch(/^[0-9a-f]{64}$/);

    const writeRaw = (text: string) => {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db.run("DELETE FROM device_settings WHERE key = ?", [OWN_AI_PREFLIGHT_KEY]);
        const now = new Date().toISOString();
        db.run(
          "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
          [randomUUID(), OWN_AI_PREFLIGHT_KEY, text, now, now],
        );
      } finally {
        db.close();
      }
    };
    const damaged: Array<[string, () => void]> = [
      ["not JSON", () => writeRaw("{not json")],
      ["a list", () => writeRaw(JSON.stringify([seeded]))],
      ["a text entry", () => writePersistedDevicePreflight(dataDir, { antigravity: "ok" })],
      [
        "wrong field types",
        () =>
          writePersistedDevicePreflight(dataDir, {
            antigravity: { fingerprint: seeded.fingerprint, appVersion: 1, version: null },
          }),
      ],
      [
        "an empty fingerprint",
        () =>
          writePersistedDevicePreflight(dataDir, {
            antigravity: { fingerprint: "", appVersion: "1.0.0+test", version: "1.5.20" },
          }),
      ],
    ];
    for (const [label, damage] of damaged) {
      damage();
      await clearSpawns();
      const s = await startSession();
      try {
        const started = await s.core.askInNote({ mindId: noteId, pairingId, words: label });
        expect((await waitTurnEnded(s.core, started, s.events)).state, label).toBe("landed");
        expect(await checkSpawns(), label).toHaveLength(2);
      } finally {
        await s.core.close();
      }
      expect(readPersistedDevicePreflight(dataDir)?.antigravity, label).toMatchObject({
        fingerprint: seeded.fingerprint,
        appVersion: "1.0.0+test",
      });
    }

    if (process.platform === "win32") return;
    // The same file reached through a link at another real path.
    const stub = join(bin, BINARY_NAMES.antigravity);
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere, { recursive: true });
    const moved = join(elsewhere, BINARY_NAMES.antigravity);
    await rename(stub, moved);
    await symlink(moved, stub);
    await clearSpawns();
    const s2 = await startSession();
    try {
      const started = await s2.core.askInNote({ mindId: noteId, pairingId, words: "Moved" });
      expect((await waitTurnEnded(s2.core, started, s2.events)).state).toBe("landed");
      expect(await checkSpawns()).toHaveLength(2);
    } finally {
      await s2.core.close();
    }
    const movedRow = readPersistedDevicePreflight(dataDir)?.antigravity as
      | { fingerprint: string }
      | undefined;
    expect(movedRow?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(movedRow?.fingerprint).not.toBe(seeded.fingerprint);

    // Made unreadable and not runnable: never lands from the saved row.
    await chmod(moved, 0o000);
    await clearSpawns();
    const s3 = await startSession();
    try {
      const res = await s3.core.askInNote({ mindId: noteId, pairingId, words: "Unreadable" });
      expect(res).toMatchObject({ kind: "problem", problem: "missing" });
    } finally {
      await s3.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.antigravity).toBeUndefined();

    await chmod(moved, 0o755);
    await clearSpawns();
    const s4 = await startSession();
    try {
      const started = await s4.core.askInNote({ mindId: noteId, pairingId, words: "Readable" });
      expect((await waitTurnEnded(s4.core, started, s4.events)).state).toBe("landed");
      expect(await checkSpawns()).toHaveLength(2);
    } finally {
      await s4.core.close();
    }
  });

  it("refuses too-old without keeping it, persists after update, and rechecks on appVersion change or below-floor kept version", async () => {
    let noteId = "";
    let pairingId = "";
    await setProgramState("antigravity", { version: "0.0.1", mode: "ok" });

    // Too old -> problem: "too-old", nothing persisted.
    const s1 = await startSession();
    try {
      noteId = (await s1.core.createMind({ title: "Version Floor" })).id;
      pairingId = await enableProgram(s1.core, "antigravity");
      const res = await s1.core.askInNote({ mindId: noteId, pairingId, words: "Too old check" });
      expect(res).toMatchObject({
        kind: "problem",
        problem: "too-old",
        versions: { found: "0.0.1", lowest: "1.5.20" },
      });
    } finally {
      await s1.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.antigravity).toBeUndefined();

    // Update binary to current version -> check runs, succeeds, persists.
    await setProgramState("antigravity", { version: "1.5.20", mode: "ok" });
    await writeExecutableStub(
      BINARY_NAMES.antigravity,
      scriptFiles.antigravity,
      "antigravity",
      "updated-to-1.5.20",
    );
    await clearSpawns();
    const s2 = await startSession({ build: "1.0.0+test" });
    try {
      const started = await s2.core.askInNote({ mindId: noteId, pairingId, words: "Updated" });
      expect((await waitTurnEnded(s2.core, started, s2.events)).state).toBe("landed");
    } finally {
      await s2.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.antigravity).toMatchObject({
      appVersion: "1.0.0+test",
      version: "1.5.20",
    });

    // App version update -> re-runs check once and updates appVersion.
    await clearSpawns();
    const s3 = await startSession({ build: "2.0.0+test" });
    try {
      const started = await s3.core.askInNote({
        mindId: noteId,
        pairingId,
        words: "After app update",
      });
      expect((await waitTurnEnded(s3.core, started, s3.events)).state).toBe("landed");
      const checkSpawns = (await readSpawns()).filter(
        (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
      );
      expect(checkSpawns.length).toBe(2);
    } finally {
      await s3.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.antigravity).toMatchObject({
      appVersion: "2.0.0+test",
      version: "1.5.20",
    });

    // Kept version now below minimum floor -> restart drops stale record and re-runs check.
    const current = readPersistedDevicePreflight(dataDir) ?? {};
    const entry = current.antigravity as Record<string, unknown>;
    writePersistedDevicePreflight(dataDir, {
      ...current,
      antigravity: { ...entry, version: "0.9.0" },
    });
    await clearSpawns();
    const s4 = await startSession({ build: "2.0.0+test" });
    try {
      const started = await s4.core.askInNote({ mindId: noteId, pairingId, words: "Floor raised" });
      expect((await waitTurnEnded(s4.core, started, s4.events)).state).toBe("landed");
      const checkSpawns = (await readSpawns()).filter(
        (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
      );
      expect(checkSpawns.length).toBe(2);
    } finally {
      await s4.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.antigravity).toMatchObject({
      version: "1.5.20",
    });
  });

  // protects=signed-out reports from the request with 0 throwaway checks, crash/hang at start on a kept pass matches main's exact outcome (link, never no-answer), and mid-turn stall drops the kept pass; fails_when=crash/hang diverges from main or a stalled turn leaves the kept row in SQLite
  it("matches main on crash at start and reports signed-out from the request", async () => {
    const clients = ["antigravity", "codex", "opencode"] as const;
    const pairingIds = new Map<OwnAiClient, string>();
    let noteId = "";

    // Warm persisted checks for all three programs.
    const s1 = await startSession();
    try {
      noteId = (await s1.core.createMind({ title: "Runtime Failures" })).id;
      for (const client of clients) {
        pairingIds.set(client, await enableProgram(s1.core, client));
        const started = await s1.core.askInNote({
          mindId: noteId,
          pairingId: pairingIds.get(client) ?? "",
          words: `Warm ${client}`,
        });
        expect(
          (await waitTurnEnded(s1.core, started, s1.events, `fail-warm:${client}`)).state,
        ).toBe("landed");
      }
    } finally {
      await s1.core.close();
    }

    // Signed-out with kept checks on antigravity and codex: 0 throwaway checks, reports signed-out, drops kept rows.
    for (const client of ["antigravity", "codex"] as const) {
      await setProgramState(client, { mode: "signed-out" });
    }
    await clearSpawns();
    const s2 = await startSession();
    try {
      for (const client of ["antigravity", "codex"] as const) {
        const before = (await readSpawns()).length;
        const started = await s2.core.askInNote({
          mindId: noteId,
          pairingId: pairingIds.get(client) ?? "",
          words: `Signed out ${client}`,
        });
        const ended = await waitTurnEnded(s2.core, started, s2.events, `warm:${client}`);
        expect(ended.state, `${client} signed-out state`).toBe("failed");
        expect(ended.problem, `${client} signed-out problem`).toBe("signed-out");
        const checkSpawns = (await readSpawns())
          .slice(before)
          .filter((sp) => sp.program === client && isThrowawayCheckSpawn(sp, home));
        expect(checkSpawns, `${client} must run 0 throwaway checks before signed-out`).toEqual([]);
      }
    } finally {
      await s2.core.close();
    }
    const afterSignedOut = readPersistedDevicePreflight(dataDir);
    expect(afterSignedOut?.antigravity).toBeUndefined();
    expect(afterSignedOut?.codex).toBeUndefined();

    // Compare crash-at-start WITH a kept pass against a fresh dataDir with NOTHING kept (main baseline).
    for (const client of clients) await setProgramState(client, { mode: "ok" });
    const warmCrash = await startSession();
    try {
      for (const client of clients) {
        const started = await warmCrash.core.askInNote({
          mindId: noteId,
          pairingId: pairingIds.get(client) ?? "",
          words: `Rewarm crash ${client}`,
        });
        expect((await waitTurnEnded(warmCrash.core, started, warmCrash.events)).state).toBe(
          "landed",
        );
      }
    } finally {
      await warmCrash.core.close();
    }

    for (const client of clients) await setProgramState(client, { mode: "crash" });
    const freshCrashDir = await createTempDataFolder();
    try {
      const mainBaseline = await startSession({ dataDir: freshCrashDir, stallMs: 250 });
      const keptSession = await startSession({ stallMs: 250 });
      try {
        const baselineNote = (await mainBaseline.core.createMind({ title: "Baseline" })).id;
        for (const client of clients) {
          const baselinePairing = await enableProgram(mainBaseline.core, client);
          const mainOutcome = await mainBaseline.core.askInNote({
            mindId: baselineNote,
            pairingId: baselinePairing,
            words: `Baseline crash ${client}`,
          });
          const keptOutcome = await keptSession.core.askInNote({
            mindId: noteId,
            pairingId: pairingIds.get(client) ?? "",
            words: `Kept crash ${client}`,
          });
          expect(keptOutcome, `${client} crash must match main`).toEqual(mainOutcome);
          expect(keptOutcome, `${client} crash outcome`).toEqual({ kind: "link" });
        }
      } finally {
        await mainBaseline.core.close();
        await keptSession.core.close();
      }
    } finally {
      await rm(freshCrashDir, { recursive: true, force: true });
    }
    const afterCrash = readPersistedDevicePreflight(dataDir);
    for (const client of clients) {
      expect(afterCrash?.[client], `${client} kept row dropped after crash`).toBeUndefined();
    }
  });

  // protects=hang at initialize on a kept pass matches main's exact outcome (link) and mid-turn stall drops the kept pass so the next restart re-runs the live check; fails_when=hang returns no-answer instead of main's link or stalled leaves the kept row in SQLite
  it("matches main on hang at start and drops the kept check on mid-turn stall", async () => {
    const clients = ["antigravity", "codex", "opencode"] as const;
    const pairingIds = new Map<OwnAiClient, string>();
    let noteId = "";

    const warmSession = await startSession();
    try {
      noteId = (await warmSession.core.createMind({ title: "Hang and Stall" })).id;
      for (const client of clients) {
        pairingIds.set(client, await enableProgram(warmSession.core, client));
        const started = await warmSession.core.askInNote({
          mindId: noteId,
          pairingId: pairingIds.get(client) ?? "",
          words: `Warm hang ${client}`,
        });
        expect((await waitTurnEnded(warmSession.core, started, warmSession.events)).state).toBe(
          "landed",
        );
      }
    } finally {
      await warmSession.core.close();
    }

    for (const client of clients) await setProgramState(client, { mode: "hang-init" });
    const freshDir = await createTempDataFolder();
    try {
      const mainBaseline = await startSession({ dataDir: freshDir, stallMs: 250 });
      const keptSession = await startSession({ stallMs: 250 });
      try {
        const baselineNote = (await mainBaseline.core.createMind({ title: "Baseline" })).id;
        for (const client of clients) {
          const baselinePairing = await enableProgram(mainBaseline.core, client);
          const mainOutcome = await mainBaseline.core.askInNote({
            mindId: baselineNote,
            pairingId: baselinePairing,
            words: `Baseline hang ${client}`,
          });
          const keptOutcome = await keptSession.core.askInNote({
            mindId: noteId,
            pairingId: pairingIds.get(client) ?? "",
            words: `Kept hang ${client}`,
          });
          expect(keptOutcome, `${client} hang-init must match main`).toEqual(mainOutcome);
          expect(keptOutcome, `${client} hang-init outcome`).toEqual({ kind: "link" });
        }
      } finally {
        await mainBaseline.core.close();
        await keptSession.core.close();
      }
    } finally {
      await rm(freshDir, { recursive: true, force: true });
    }
    const afterHang = readPersistedDevicePreflight(dataDir);
    for (const client of clients) {
      expect(afterHang?.[client], `${client} kept row dropped after hang-init`).toBeUndefined();
    }

    // Mid-turn stall drops the kept pass so the next restart re-runs the live check.
    await setProgramState("antigravity", { mode: "ok" });
    const sWarm = await startSession();
    try {
      const started = await sWarm.core.askInNote({
        mindId: noteId,
        pairingId: pairingIds.get("antigravity") ?? "",
        words: "Warm before stall",
      });
      expect((await waitTurnEnded(sWarm.core, started, sWarm.events)).state).toBe("landed");
    } finally {
      await sWarm.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.antigravity).toBeDefined();

    await setProgramState("antigravity", { mode: "stall" });
    const sStall = await startSession({ stallMs: 250 });
    try {
      const started = await sStall.core.askInNote({
        mindId: noteId,
        pairingId: pairingIds.get("antigravity") ?? "",
        words: "Stall mid-turn",
      });
      const ended = await waitTurnEnded(sStall.core, started, sStall.events, "stall");
      expect(ended.state).toBe("failed");
      expect(ended.problem).toBe("stalled");
    } finally {
      await sStall.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.antigravity).toBeUndefined();

    await setProgramState("antigravity", { mode: "ok" });
    await clearSpawns();
    const sAfterStall = await startSession();
    try {
      const started = await sAfterStall.core.askInNote({
        mindId: noteId,
        pairingId: pairingIds.get("antigravity") ?? "",
        words: "Recheck after stall",
      });
      expect((await waitTurnEnded(sAfterStall.core, started, sAfterStall.events)).state).toBe(
        "landed",
      );
      const checkSpawns = (await readSpawns()).filter(
        (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
      );
      expect(checkSpawns.length).toBe(2);
    } finally {
      await sAfterStall.core.close();
    }
  }, 60_000);

  // protects=Codex custom provider without env_key never retains a warm server after restart (neither when configured before restart nor when switched after an account-login pass was kept); fails_when=useWarmCodex pools a custom-provider Codex server after restart
  it("never pools Codex with a custom provider without env_key after restart, even with a kept pass", async () => {
    await setProgramState("codex", { mode: "ok", customProvider: true });
    let noteId = "";
    let pairingId = "";

    // Case A: custom provider without env_key before restart -> no pass persisted, not pooled before or after restart.
    const s1 = await startSession();
    try {
      noteId = (await s1.core.createMind({ title: "Codex Custom Provider" })).id;
      pairingId = await enableProgram(s1.core, "codex");
      const started = await s1.core.askInNote({ mindId: noteId, pairingId, words: "Custom 1" });
      expect((await waitTurnEnded(s1.core, started, s1.events)).state).toBe("landed");
      const lease1 = s1.leaseKeys.find((each) => each.client === "codex");
      expect(lease1?.leaseKey).toBeTruthy();
      expect(
        s1.ownAi.hasWarm?.("codex", lease1?.conversationKey ?? "", lease1?.leaseKey ?? ""),
      ).toBe(false);
    } finally {
      await s1.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.codex).toBeUndefined();

    // Case B: account login persists a pass and pools the real leaseKey, then user switches to custom provider without env_key before restart.
    await setProgramState("codex", { mode: "ok", customProvider: false });
    const s2 = await startSession();
    try {
      const started = await s2.core.askInNote({ mindId: noteId, pairingId, words: "Account warm" });
      expect((await waitTurnEnded(s2.core, started, s2.events)).state).toBe("landed");
      const lease2 = s2.leaseKeys.find((each) => each.client === "codex");
      expect(lease2?.leaseKey).toBeTruthy();
      expect(
        s2.ownAi.hasWarm?.("codex", lease2?.conversationKey ?? "", lease2?.leaseKey ?? ""),
      ).toBe(true);
    } finally {
      await s2.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.codex).toBeDefined();

    await setProgramState("codex", { mode: "ok", customProvider: true });
    const s3 = await startSession();
    try {
      const started = await s3.core.askInNote({
        mindId: noteId,
        pairingId,
        words: "Switched to custom provider",
      });
      expect((await waitTurnEnded(s3.core, started, s3.events)).state).toBe("landed");
      const lease3 = s3.leaseKeys.find((each) => each.client === "codex");
      expect(lease3?.leaseKey).toBeTruthy();
      expect(
        s3.ownAi.hasWarm?.("codex", lease3?.conversationKey ?? "", lease3?.leaseKey ?? ""),
      ).toBe(false);
      expect(readPersistedDevicePreflight(dataDir)?.codex).toBeUndefined();
      // Next turn in same session must run fresh (not reuse any warm server from Turn 1).
      const before = (await readSpawns()).length;
      const t2 = await s3.core.askInNote({
        mindId: noteId,
        conversationId: started.kind === "started" ? started.conversationId : undefined,
        pairingId,
        words: "Second custom turn",
      });
      expect((await waitTurnEnded(s3.core, t2, s3.events)).state).toBe("landed");
      const appServerSpawns = (await readSpawns())
        .slice(before)
        .filter((sp) => sp.program === "codex" && sp.args.includes("app-server"));
      expect(appServerSpawns.length).toBeGreaterThanOrEqual(1);
    } finally {
      await s3.core.close();
    }
  });

  it("keeps no persisted check for custom-acp and always probes edited commands live even with the same executable path", async () => {
    const cmdA = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptFiles["custom-acp"])}`;
    const cmdB = `${JSON.stringify(process.execPath)} ${JSON.stringify(customScriptB)}`;
    let noteId = "";
    let pairingId = "";

    const s1 = await startSession();
    try {
      noteId = (await s1.core.createMind({ title: "Custom ACP Edit" })).id;
      expect((await s1.core.setCustomAcpCommand(cmdA)).result.kind).toBe("ready");
      pairingId = await enableProgram(s1.core, "custom-acp");
      const started = await s1.core.askInNote({ mindId: noteId, pairingId, words: "Run A" });
      const ended = await waitTurnEnded(s1.core, started, s1.events);
      expect(ended.state).toBe("landed");
      expect(ended.reply).toBe("Answered by custom-acp.");
    } finally {
      await s1.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.["custom-acp"]).toBeUndefined();

    // Edit command in Settings to same node binary + different scriptB -> Settings probes live, still nothing persisted.
    await clearSpawns();
    const s2 = await startSession();
    try {
      expect((await s2.core.setCustomAcpCommand(cmdB)).result.kind).toBe("ready");
      expect(readPersistedDevicePreflight(dataDir)?.["custom-acp"]).toBeUndefined();
      const started = await s2.core.askInNote({ mindId: noteId, pairingId, words: "Run B" });
      const ended = await waitTurnEnded(s2.core, started, s2.events);
      expect(ended.state).toBe("landed");
      expect(ended.reply).toBe("Answered by custom-b.");
    } finally {
      await s2.core.close();
    }
    expect(readPersistedDevicePreflight(dataDir)?.["custom-acp"]).toBeUndefined();

    // Restart with unchanged cmdB -> custom-acp still probes live (never skips its check).
    await clearSpawns();
    const s3 = await startSession();
    try {
      const started = await s3.core.askInNote({
        mindId: noteId,
        pairingId,
        words: "Run B restart",
      });
      const ended = await waitTurnEnded(s3.core, started, s3.events);
      expect(ended.state).toBe("landed");
      expect(ended.reply).toBe("Answered by custom-b.");
      const checkSpawns = (await readSpawns()).filter((sp) => isThrowawayCheckSpawn(sp, home));
      expect(checkSpawns.length).toBeGreaterThanOrEqual(1);
    } finally {
      await s3.core.close();
    }
  });

  it("deduplicates concurrent first requests in two Notes so only one check runs, and runs nothing without consent", async () => {
    await setProgramState("antigravity", { versionDelayMs: 60, initDelayMs: 40, mode: "ok" });
    await setProgramState("opencode", { versionDelayMs: 60, mode: "ok" });

    const s1 = await startSession();
    try {
      const note1 = await s1.core.createMind({ title: "Note One" });
      const note2 = await s1.core.createMind({ title: "Note Two" });

      // Without consent: listAgentClients discovers binaries, askInNote returns link with 0 spawns and nothing persisted.
      await s1.core.listAgentClients();
      await clearSpawns();
      const unconsented = await s1.core.askInNote({ mindId: note1.id, words: "No consent" });
      expect(unconsented).toEqual({ kind: "link" });
      expect(await readSpawns()).toEqual([]);
      expect(readPersistedDevicePreflight(dataDir)).toBeNull();

      // Enable Antigravity & OpenCode and send two first requests at once in two Notes.
      const agyId = await enableProgram(s1.core, "antigravity");
      const ocId = await enableProgram(s1.core, "opencode");
      await clearSpawns();

      const [agyStart1, agyStart2] = await Promise.all([
        s1.core.askInNote({ mindId: note1.id, pairingId: agyId, words: "Concurrent A1" }),
        s1.core.askInNote({ mindId: note2.id, pairingId: agyId, words: "Concurrent A2" }),
      ]);
      const [agyEnd1, agyEnd2] = await Promise.all([
        waitTurnEnded(s1.core, agyStart1, s1.events),
        waitTurnEnded(s1.core, agyStart2, s1.events),
      ]);
      expect(agyEnd1.state).toBe("landed");
      expect(agyEnd2.state).toBe("landed");
      const agySpawns = (await readSpawns()).filter((sp) => sp.program === "antigravity");
      expect(agySpawns.filter((sp) => sp.args.includes("--version"))).toHaveLength(1);
      expect(
        agySpawns.filter((sp) => !sp.args.includes("--version") && isThrowawayCheckSpawn(sp, home)),
      ).toHaveLength(1);

      await clearSpawns();
      const [ocStart1, ocStart2] = await Promise.all([
        s1.core.askInNote({ mindId: note1.id, pairingId: ocId, words: "Concurrent O1" }),
        s1.core.askInNote({ mindId: note2.id, pairingId: ocId, words: "Concurrent O2" }),
      ]);
      const [ocEnd1, ocEnd2] = await Promise.all([
        waitTurnEnded(s1.core, ocStart1, s1.events),
        waitTurnEnded(s1.core, ocStart2, s1.events),
      ]);
      expect(ocEnd1.state).toBe("landed");
      expect(ocEnd2.state).toBe("landed");
      const ocSpawns = (await readSpawns()).filter((sp) => sp.program === "opencode");
      expect(ocSpawns.filter((sp) => sp.args.includes("--version"))).toHaveLength(1);
    } finally {
      await s1.core.close();
    }
  });

  it("removes the check stretch from a scripted first request trace after restart while keeping spawn, initialize, session/new, and ready", async () => {
    await setProgramState("antigravity", {
      versionDelayMs: 50,
      initDelayMs: 40,
      sessionDelayMs: 30,
      mode: "ok",
    });

    const measureStretch = async (
      runAsk: (traceStore: RequestTraceStore, markAskStart: () => void) => Promise<void>,
    ) => {
      const traceEvents: RequestTraceEvent[] = [];
      let askStartAt = 0;
      let traceOpenAt = 0;
      const traceStore: RequestTraceStore = {
        open() {
          traceOpenAt = performance.now();
          return (event) => traceEvents.push(event);
        },
        remove: async () => true,
        removePairing: async () => undefined,
      };
      await runAsk(traceStore, () => {
        askStartAt = performance.now();
      });
      const checkMs = Math.max(0, Math.round(traceOpenAt - askStartAt));
      const sendOf = (method: string) =>
        traceEvents.find(
          (e) =>
            e.event === "program.send" &&
            (e.data as { method?: string } | undefined)?.method === method,
        );
      const recvForId = (id: unknown) =>
        traceEvents.find(
          (e) => e.event === "program.event" && (e.data as { id?: unknown } | undefined)?.id === id,
        );
      const initSend = sendOf("initialize");
      const initRecv = recvForId((initSend?.data as { id?: unknown } | undefined)?.id);
      const sessSend = sendOf("session/new");
      const sessRecv = recvForId((sessSend?.data as { id?: unknown } | undefined)?.id);
      const promptSend = sendOf("session/prompt");
      expect(initSend && initRecv && sessSend && sessRecv && promptSend).toBeTruthy();
      return {
        checkMs,
        spawnMs: initSend?.elapsedMs ?? 0,
        initializeMs: (initRecv?.elapsedMs ?? 0) - (initSend?.elapsedMs ?? 0),
        sessionNewMs: (sessRecv?.elapsedMs ?? 0) - (sessSend?.elapsedMs ?? 0),
        readyMs: (promptSend?.elapsedMs ?? 0) - (sessRecv?.elapsedMs ?? 0),
        totalToPromptMs: checkMs + (promptSend?.elapsedMs ?? 0),
      };
    };

    let noteId = "";
    let pairingId = "";
    const before = await measureStretch(async (requestTraces, markAskStart) => {
      const s = await startSession({ requestTraces, traceAllPrograms: true });
      try {
        noteId = (await s.core.createMind({ title: "Trace Before/After" })).id;
        pairingId = await enableProgram(s.core, "antigravity");
        await clearSpawns();
        markAskStart();
        const started = await s.core.askInNote({ mindId: noteId, pairingId, words: "Cold ask" });
        expect((await waitTurnEnded(s.core, started, s.events)).state).toBe("landed");
      } finally {
        await s.core.close();
      }
    });
    const coldChecks = (await readSpawns()).filter(
      (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
    );
    expect(coldChecks).toHaveLength(2);

    await clearSpawns();
    const after = await measureStretch(async (requestTraces, markAskStart) => {
      const s = await startSession({ requestTraces, traceAllPrograms: true });
      try {
        const freshNote = await s.core.createMind({ title: "Trace After Restart" });
        markAskStart();
        const started = await s.core.askInNote({
          mindId: freshNote.id,
          pairingId,
          words: "Restart ask",
        });
        expect((await waitTurnEnded(s.core, started, s.events)).state).toBe("landed");
      } finally {
        await s.core.close();
      }
    });
    const warmChecks = (await readSpawns()).filter(
      (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
    );
    expect(warmChecks).toHaveLength(0);
    expect(before.checkMs).toBeGreaterThanOrEqual(80);
    expect(after.checkMs).toBeLessThan(before.checkMs);
    expect(after.initializeMs).toBeGreaterThanOrEqual(30);
    expect(after.sessionNewMs).toBeGreaterThanOrEqual(20);
  });

  // protects=a kept preflight pass is never published as ready until initialize verifies the live version in this app session, so two Notes asking at staggered delays against a below-floor Codex, ACP program, or OpenCode match main's exact outcome for both Notes and send only initialize to the old process (#4213); fails_when=Note 2 takes a premature ready fast path and runs thread/start, turn/start, or fails with problem "failed" instead of main's link or too-old
  it("keeps two staggered Notes at main parity and sends only initialize when a kept pass is downgraded below the floor (codex, antigravity, opencode)", async () => {
    const cases: Array<{
      client: "codex" | "antigravity" | "opencode";
      belowFloorVersion: string;
      expectedKind: "link" | "problem";
      expectedProblem?: string;
      expectedVersions?: { found: string; lowest: string };
    }> = [
      {
        client: "codex",
        belowFloorVersion: "codex-cli 0.169.0",
        expectedKind: "link",
      },
      {
        client: "antigravity",
        belowFloorVersion: "1.5.19",
        expectedKind: "problem",
        expectedProblem: "too-old",
        expectedVersions: { found: "1.5.19", lowest: "1.5.20" },
      },
      {
        client: "opencode",
        belowFloorVersion: "2.4.1",
        expectedKind: "link",
      },
    ];
    const delaysMs = [0, 10, 50, 200, 500];
    const sleep = (ms: number) =>
      ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

    let note1Id = "";
    let note2Id = "";
    const pairingIds = new Map<OwnAiClient, string>();

    // Seed valid kept passes for all three programs.
    const seed = await startSession();
    try {
      note1Id = (await seed.core.createMind({ title: "Race Note 1" })).id;
      note2Id = (await seed.core.createMind({ title: "Race Note 2" })).id;
      for (const { client } of cases) {
        const pid = await enableProgram(seed.core, client);
        pairingIds.set(client, pid);
        const s = await seed.core.askInNote({
          mindId: note1Id,
          pairingId: pid,
          words: `Seed ${client}`,
        });
        expect((await waitTurnEnded(seed.core, s, seed.events, `seed:${client}`)).state).toBe(
          "landed",
        );
      }
    } finally {
      await seed.core.close();
    }

    const seededRows = readPersistedDevicePreflight(dataDir);
    expect(seededRows).not.toBeNull();

    for (const testCase of cases) {
      const { client, belowFloorVersion, expectedKind, expectedProblem, expectedVersions } =
        testCase;
      const pairingId = pairingIds.get(client) ?? "";
      await setProgramState(client, {
        mode: "ok",
        version: belowFloorVersion,
        versionDelayMs: 30,
        initDelayMs: 60,
      });

      // Confirm live main-path baseline (no kept row) matches our expected outcome & turn event.
      writePersistedDevicePreflight(dataDir, null);
      let baselineTurnState = "";
      let baselineTurnProblem: string | null = null;
      const baseline = await startSession();
      try {
        const baseStart = await baseline.core.askInNote({
          mindId: note1Id,
          pairingId,
          words: `Baseline ${client}`,
        });
        expect(baseStart.kind, `${client} baseline kind`).toBe(expectedKind);
        if (baseStart.kind === "problem") {
          expect(baseStart.problem).toBe(expectedProblem);
          expect(baseStart.versions).toEqual(expectedVersions);
        }
        const baseEvent = baseline.events.at(-1);
        expect(baseEvent, `${client} baseline event`).toBeDefined();
        baselineTurnState = baseEvent?.state ?? "";
        baselineTurnProblem = baseEvent?.problem ?? null;
      } finally {
        await baseline.core.close();
      }

      for (const delayMs of delaysMs) {
        writePersistedDevicePreflight(dataDir, seededRows);
        await clearSpawns();
        const session = await startSession();
        try {
          const p1 = session.core.askInNote({
            mindId: note1Id,
            pairingId,
            words: `Race ${client} d=${delayMs} note1`,
          });
          await sleep(delayMs);
          const p2 = session.core.askInNote({
            mindId: note2Id,
            pairingId,
            words: `Race ${client} d=${delayMs} note2`,
          });
          const [r1, r2] = await Promise.all([p1, p2]);
          for (const [label, result, targetMindId] of [
            [`${client} d=${delayMs} note1`, r1, note1Id],
            [`${client} d=${delayMs} note2`, r2, note2Id],
          ] as const) {
            expect(result.kind, `${label} got ${JSON.stringify(result)}`).toBe(expectedKind);
            if (result.kind === "problem") {
              expect(result.problem, `${label} problem`).toBe(expectedProblem);
              expect(result.versions, `${label} versions`).toEqual(expectedVersions);
            }
            const noteEvents = session.events.filter((e) => e.mindId === targetMindId);
            const finalEvent = noteEvents.at(-1);
            expect(finalEvent?.state, `${label} turn state`).toBe(baselineTurnState);
            expect(finalEvent?.problem ?? null, `${label} turn problem`).toBe(baselineTurnProblem);
          }
          expect(readPersistedDevicePreflight(dataDir)?.[client]).toBeUndefined();
          const rpcs = (await readRpcs()).filter((r) => r.program === client);
          expect(
            rpcs.filter((r) => r.method === "initialize").length,
            `${client} d=${delayMs} expected initialize RPC`,
          ).toBeGreaterThanOrEqual(1);
          const forbidden = rpcs.filter((r) => r.method !== "initialize");
          expect(
            forbidden,
            `${client} d=${delayMs} sent non-initialize RPCs to old process: ${JSON.stringify(forbidden)}`,
          ).toEqual([]);
        } finally {
          await session.core.close();
        }
      }
    }
  }, 120_000);

  // protects=two concurrent Notes after restart on an up-to-date kept pass both land with zero throwaway checks, and two concurrent asks in the same Note queue the second as a follow-up (or mark it unsent if verification fails); fails_when=shared verification runs extra checks or breaks concurrent Note or same-Note asks
  it("lands two concurrent Notes after restart with zero throwaway checks and queues concurrent same-Note asks cleanly", async () => {
    const clients = ["codex", "antigravity", "opencode"] as const;
    const pairingIds = new Map<OwnAiClient, string>();
    let note1Id = "";
    let note2Id = "";

    const seed = await startSession();
    try {
      note1Id = (await seed.core.createMind({ title: "Normal Concurrent 1" })).id;
      note2Id = (await seed.core.createMind({ title: "Normal Concurrent 2" })).id;
      for (const client of clients) {
        const pid = await enableProgram(seed.core, client);
        pairingIds.set(client, pid);
        const s = await seed.core.askInNote({
          mindId: note1Id,
          pairingId: pid,
          words: `Seed ${client}`,
        });
        expect((await waitTurnEnded(seed.core, s, seed.events, `seed:${client}`)).state).toBe(
          "landed",
        );
      }
    } finally {
      await seed.core.close();
    }

    // Two Notes at once after restart: both land with 0 throwaway checks.
    for (const client of clients) {
      await setProgramState(client, { mode: "ok", initDelayMs: 60 });
      await clearSpawns();
      const s = await startSession();
      try {
        const pid = pairingIds.get(client) ?? "";
        const [r1, r2] = await Promise.all([
          s.core.askInNote({ mindId: note1Id, pairingId: pid, words: `Warm N1 ${client}` }),
          s.core.askInNote({ mindId: note2Id, pairingId: pid, words: `Warm N2 ${client}` }),
        ]);
        expect(r1.kind, `${client} N1`).toBe("started");
        expect(r2.kind, `${client} N2`).toBe("started");
        const [e1, e2] = await Promise.all([
          waitTurnEnded(s.core, r1, s.events, `${client}:N1`),
          waitTurnEnded(s.core, r2, s.events, `${client}:N2`),
        ]);
        expect(e1.state).toBe("landed");
        expect(e2.state).toBe("landed");
        const checks = (await readSpawns()).filter(
          (sp) => sp.program === client && isThrowawayCheckSpawn(sp, home),
        );
        expect(checks, `${client} unexpected checks`).toEqual([]);
      } finally {
        await s.core.close();
      }
    }

    // Stopping Note 1 during kept-pass initialize hands verification cleanly to waiting Note 2.
    await setProgramState("antigravity", { mode: "ok", initDelayMs: 120 });
    await clearSpawns();
    const sStopLeader = await startSession();
    try {
      const pid = pairingIds.get("antigravity") ?? "";
      const p1 = sStopLeader.core.askInNote({
        mindId: note1Id,
        pairingId: pid,
        words: "Leader stopped",
      });
      await new Promise<void>((r) => setTimeout(r, 15));
      const p2 = sStopLeader.core.askInNote({
        mindId: note2Id,
        pairingId: pid,
        words: "Follower promotes",
      });
      await new Promise<void>((r) => setTimeout(r, 15));
      const conv1 = sStopLeader.events.find((e) => e.mindId === note1Id)?.conversationId ?? "";
      expect(conv1).toBeTruthy();
      await sStopLeader.core.stopInNote(conv1);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.kind).toBe("started");
      expect(r2.kind).toBe("started");
      const [e1, e2] = await Promise.all([
        waitTurnEnded(sStopLeader.core, r1, sStopLeader.events, "stop-leader-1"),
        waitTurnEnded(sStopLeader.core, r2, sStopLeader.events, "stop-leader-2"),
      ]);
      expect(e1.state).toBe("stopped");
      expect(e2.state).toBe("landed");
    } finally {
      await sStopLeader.core.close();
    }

    // Two asks in the SAME Note at about the same time (0 ms and 15 ms): normal case queues Ask 2 as "sent" and lands both; below-floor marks Ask 2 unsent with hadQueued and returns main's problem.
    for (const sameDelay of [0, 15]) {
      await setProgramState("antigravity", { mode: "ok", initDelayMs: 80 });
      await clearSpawns();
      const sSameOk = await startSession();
      try {
        const pid = pairingIds.get("antigravity") ?? "";
        const p1 = sSameOk.core.askInNote({
          mindId: note1Id,
          pairingId: pid,
          words: `Same note 1 d=${sameDelay}`,
        });
        if (sameDelay > 0) await new Promise<void>((r) => setTimeout(r, sameDelay));
        const p2 = sSameOk.core.askInNote({
          mindId: note1Id,
          pairingId: pid,
          words: `Same note 2 d=${sameDelay}`,
        });
        const [a1, a2] = await Promise.all([p1, p2]);
        expect(a1.kind).toBe("started");
        expect(a2.kind).toBe("sent");
        const [e1, e2] = await Promise.all([
          waitTurnEnded(sSameOk.core, a1, sSameOk.events, `same-ok-1-${sameDelay}`),
          waitTurnEnded(sSameOk.core, a2, sSameOk.events, `same-ok-2-${sameDelay}`),
        ]);
        expect(e1.state).toBe("landed");
        expect(e2.state).toBe("landed");
      } finally {
        await sSameOk.core.close();
      }
    }

    await setProgramState("antigravity", {
      mode: "ok",
      version: "1.5.19",
      versionDelayMs: 20,
      initDelayMs: 80,
    });
    await clearSpawns();
    const sSameOld = await startSession();
    try {
      const pid = pairingIds.get("antigravity") ?? "";
      const [a1, a2] = await Promise.all([
        sSameOld.core.askInNote({ mindId: note1Id, pairingId: pid, words: "Same old 1" }),
        new Promise<void>((r) => setTimeout(r, 15)).then(() =>
          sSameOld.core.askInNote({ mindId: note1Id, pairingId: pid, words: "Same old 2" }),
        ),
      ]);
      expect(a2.kind).toBe("sent");
      expect(a1.kind).toBe("problem");
      if (a1.kind === "problem") {
        expect(a1.problem).toBe("too-old");
        expect(a1.versions).toEqual({ found: "1.5.19", lowest: "1.5.20" });
        expect(a1.hadQueued).toBe(true);
      }
      const forbidden = (await readRpcs()).filter(
        (r) => r.program === "antigravity" && r.method !== "initialize",
      );
      expect(forbidden).toEqual([]);
    } finally {
      await sSameOld.core.close();
    }
  }, 60_000);

  // protects=stopping a kept-pass leader while a follow-up is queued in the same Note (with or without another Note waiting on the same verification) lands the follow-up, keeps the persisted row, and runs zero throwaway checks on the next request across antigravity, qwen-code, codex, and opencode (#4213); fails_when=the held follow-up races another Note's kept-pass slot, fails with problem "failed", drops the kept row, or runs throwaway checks
  it("lands a queued follow-up after Stop during kept-pass verification, keeps the persisted row, and runs zero throwaway checks on the next request (with and without another Note waiting)", async () => {
    const clients = ["antigravity", "qwen-code", "codex", "opencode"] as const;
    const pairingIds = new Map<OwnAiClient, string>();
    let note1Id = "";
    let note2Id = "";
    let note3Id = "";

    const seed = await startSession();
    try {
      note1Id = (await seed.core.createMind({ title: "Stop Held Note 1" })).id;
      note2Id = (await seed.core.createMind({ title: "Stop Held Note 2" })).id;
      note3Id = (await seed.core.createMind({ title: "Stop Held Note 3" })).id;
      for (const client of clients) {
        const pid = await enableProgram(seed.core, client);
        pairingIds.set(client, pid);
        const s = await seed.core.askInNote({
          mindId: note1Id,
          pairingId: pid,
          words: `Seed ${client}`,
        });
        expect((await waitTurnEnded(seed.core, s, seed.events, `seed:${client}`)).state).toBe(
          "landed",
        );
      }
    } finally {
      await seed.core.close();
    }

    const waitInitInFlight = async (
      client: OwnAiClient,
      events: NoteTurnEvent[],
      mindId: string,
    ) => {
      let convId = "";
      await expect
        .poll(
          async () => {
            convId = events.find((e) => e.mindId === mindId)?.conversationId ?? "";
            const inits = (await readRpcs()).filter(
              (r) => r.program === client && r.method === "initialize",
            );
            return convId !== "" && inits.length >= 1;
          },
          { timeout: 10_000, interval: 10 },
        )
        .toBe(true);
      return convId;
    };

    for (const client of clients) {
      const pairingId = pairingIds.get(client) ?? "";
      for (const withWaitingNote of [true, false] as const) {
        const tag = `${client}:${withWaitingNote ? "with-waiter" : "alone"}`;
        await setProgramState(client, { mode: "ok", initDelayMs: 250 });
        await clearSpawns();

        const session = await startSession();
        try {
          const p1 = session.core.askInNote({
            mindId: note1Id,
            pairingId,
            words: `First ${tag}`,
          });
          const conv1 = await waitInitInFlight(client, session.events, note1Id);
          const pFollow = session.core.askInNote({
            mindId: note1Id,
            pairingId,
            words: `Follow-up ${tag}`,
          });
          const p2 = withWaitingNote
            ? session.core.askInNote({
                mindId: note2Id,
                pairingId,
                words: `Waiter ${tag}`,
              })
            : null;
          // Ensure the follow-up is queued and Note 2 (when present) has joined the shared flight.
          const rFollow = await pFollow;
          expect(rFollow.kind, `${tag} follow-up start`).toBe("sent");
          await new Promise<void>((r) => setTimeout(r, 25));

          await session.core.stopInNote(conv1);
          const r1 = await p1;
          expect(r1.kind, `${tag} first start`).toBe("started");
          const e1 = await waitTurnEnded(session.core, r1, session.events, `${tag}:first`);
          expect(e1.state, `${tag} first end`).toBe("stopped");

          const eFollow = await waitTurnEnded(
            session.core,
            rFollow,
            session.events,
            `${tag}:follow`,
          );
          expect(eFollow.state, `${tag} follow-up end (${eFollow.problem})`).toBe("landed");

          if (p2) {
            const r2 = await p2;
            expect(r2.kind, `${tag} waiter start`).toBe("started");
            const e2 = await waitTurnEnded(session.core, r2, session.events, `${tag}:waiter`);
            expect(e2.state, `${tag} waiter end (${e2.problem})`).toBe("landed");
          }

          // Kept row must remain intact and zero throwaway checks must have run.
          expect(readPersistedDevicePreflight(dataDir)?.[client], `${tag} kept row`).toBeDefined();
          const checksDuring = (await readSpawns()).filter(
            (sp) => sp.program === client && isThrowawayCheckSpawn(sp, home),
          );
          expect(checksDuring, `${tag} throwaway checks during stop+follow-up`).toEqual([]);
        } finally {
          await session.core.close();
        }

        // Next request after restart uses the intact kept row with zero throwaway checks.
        await setProgramState(client, { mode: "ok", initDelayMs: 20 });
        await clearSpawns();
        const nextSession = await startSession();
        try {
          const rNext = await nextSession.core.askInNote({
            mindId: note3Id,
            pairingId,
            words: `Next after restart ${tag}`,
          });
          expect(rNext.kind, `${tag} next start`).toBe("started");
          const eNext = await waitTurnEnded(
            nextSession.core,
            rNext,
            nextSession.events,
            `${tag}:next`,
          );
          expect(eNext.state, `${tag} next end (${eNext.problem})`).toBe("landed");
          const checksNext = (await readSpawns()).filter(
            (sp) => sp.program === client && isThrowawayCheckSpawn(sp, home),
          );
          expect(checksNext, `${tag} throwaway checks on next request`).toEqual([]);
        } finally {
          await nextSession.core.close();
        }
      }
    }
  }, 120_000);

  // protects=Stop on the request holding the shared check lets every other request waiting on it go on with one check, with a saved row and without one (#4213); fails_when=a waiting request ends stopped, failed or with a link, or each waiter runs its own check
  it("lets two Notes waiting on one check land when the request holding it is stopped", async () => {
    const notes: string[] = [];
    let pairingId = "";
    const seed = await startSession();
    try {
      for (const title of ["Holder", "Waiter A", "Waiter B"]) {
        notes.push((await seed.core.createMind({ title })).id);
      }
      pairingId = await enableProgram(seed.core, "antigravity");
      const s = await seed.core.askInNote({ mindId: notes[0] ?? "", pairingId, words: "Seed" });
      expect((await waitTurnEnded(seed.core, s, seed.events)).state).toBe("landed");
    } finally {
      await seed.core.close();
    }
    const saved = readPersistedDevicePreflight(dataDir);

    for (const withSavedRow of [true, false] as const) {
      const tag = withSavedRow ? "saved row" : "live check";
      writePersistedDevicePreflight(dataDir, withSavedRow ? saved : null);
      await setProgramState("antigravity", {
        mode: "ok",
        ...(withSavedRow ? { initDelayMs: 300 } : { versionDelayMs: 300 }),
      });
      await clearSpawns();
      const session = await startSession();
      try {
        const [holder, waiterA, waiterB] = notes.map((mindId) => mindId);
        const pHolder = session.core.askInNote({ mindId: holder ?? "", pairingId, words: tag });
        let holderConversation = "";
        await expect
          .poll(
            async () => {
              holderConversation =
                session.events.find((e) => e.mindId === holder)?.conversationId ?? "";
              const spawned = (await readSpawns()).some((sp) => sp.program === "antigravity");
              return holderConversation !== "" && spawned;
            },
            { timeout: 10_000, interval: 10 },
          )
          .toBe(true);
        const waiting = [waiterA, waiterB].map((mindId) =>
          session.core.askInNote({ mindId: mindId ?? "", pairingId, words: `Waiter ${tag}` }),
        );
        await new Promise<void>((r) => setTimeout(r, 25));
        await session.core.stopInNote(holderConversation);
        await pHolder;
        for (const p of waiting) {
          const r = await p;
          expect(r.kind, `${tag} waiter start`).toBe("started");
          const ended = await waitTurnEnded(session.core, r, session.events, tag);
          expect(ended.state, `${tag} waiter end (${ended.problem})`).toBe("landed");
        }
        const checks = (await readSpawns()).filter(
          (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
        );
        expect(checks.length, `${tag} throwaway checks`).toBe(withSavedRow ? 0 : 2);
      } finally {
        await session.core.close();
      }
      expect(readPersistedDevicePreflight(dataDir)?.antigravity, tag).toBeDefined();
    }
  }, 60_000);

  // protects=an aborted OpenCode prewarm (leader Note deleted, closed, conversation removed, stopped, or program replaced) releases the shared flight as aborted so waiting Notes take over and land, and below-floor programs still receive only initialize (#4213); fails_when=an aborted prewarm broadcasts unsupported/link to waiting Notes or lets a below-floor binary past initialize
  it("releases an aborted OpenCode prewarm as aborted across Note deleted, Note closed, Stop, and program replaced so waiting Notes land and below-floor gets only initialize", async () => {
    let opencodePairingId = "";
    let agyPairingId = "";
    let note2Id = "";
    let note3Id = "";

    const seed = await startSession();
    try {
      const seedNote = await seed.core.createMind({ title: "Prewarm Seed" });
      note2Id = (await seed.core.createMind({ title: "Prewarm Waiter 1" })).id;
      note3Id = (await seed.core.createMind({ title: "Prewarm Waiter 2" })).id;
      opencodePairingId = await enableProgram(seed.core, "opencode");
      agyPairingId = await enableProgram(seed.core, "antigravity");
      for (const [client, pid] of [
        ["opencode", opencodePairingId],
        ["antigravity", agyPairingId],
      ] as const) {
        const s = await seed.core.askInNote({
          mindId: seedNote.id,
          pairingId: pid,
          words: `Seed ${client}`,
        });
        expect((await waitTurnEnded(seed.core, s, seed.events, `seed:${client}`)).state).toBe(
          "landed",
        );
      }
    } finally {
      await seed.core.close();
    }
    const seededRows = readPersistedDevicePreflight(dataDir);
    expect(seededRows).not.toBeNull();

    const waitInit = async (client: OwnAiClient, events: NoteTurnEvent[], mindId: string) => {
      let convId = "";
      await expect
        .poll(
          async () => {
            convId = events.find((e) => e.mindId === mindId)?.conversationId ?? "";
            const inits = (await readRpcs()).filter(
              (r) => r.program === client && r.method === "initialize",
            );
            return convId !== "" && inits.length >= 1;
          },
          { timeout: 10_000, interval: 10 },
        )
        .toBe(true);
      return convId;
    };

    // 1. Leader Note deleted while OpenCode prewarm is in flight: all waiting Notes land (valid)
    //    and below-floor still gets only initialize.
    writePersistedDevicePreflight(dataDir, seededRows);
    await setProgramState("opencode", { mode: "ok", initDelayMs: 250 });
    await clearSpawns();
    const sDelOk = await startSession();
    try {
      const leader = await sDelOk.core.createMind({ title: "Delete Leader OK" });
      const p1 = sDelOk.core.askInNote({
        mindId: leader.id,
        pairingId: opencodePairingId,
        words: "Leader deleted",
      });
      await waitInit("opencode", sDelOk.events, leader.id);
      const p2 = sDelOk.core.askInNote({
        mindId: note2Id,
        pairingId: opencodePairingId,
        words: "Waiter 1 after delete",
      });
      const p3 = sDelOk.core.askInNote({
        mindId: note3Id,
        pairingId: opencodePairingId,
        words: "Waiter 2 after delete",
      });
      await new Promise<void>((r) => setTimeout(r, 25));
      await sDelOk.core.deleteMind(leader.id);
      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      expect(r1.kind, "deleted leader").toBe("link");
      expect(r2.kind, "waiter 1 after leader delete").toBe("started");
      expect(r3.kind, "waiter 2 after leader delete").toBe("started");
      const [e2, e3] = await Promise.all([
        waitTurnEnded(sDelOk.core, r2, sDelOk.events, "del-ok:w1"),
        waitTurnEnded(sDelOk.core, r3, sDelOk.events, "del-ok:w2"),
      ]);
      expect(e2.state).toBe("landed");
      expect(e3.state).toBe("landed");
      const checks = (await readSpawns()).filter(
        (sp) => sp.program === "opencode" && isThrowawayCheckSpawn(sp, home),
      );
      expect(checks).toEqual([]);
    } finally {
      await sDelOk.core.close();
    }

    // Leader Note deleted on Antigravity mid-kept-pass initialize: kept row stays and waiter lands with 0 checks.
    writePersistedDevicePreflight(dataDir, seededRows);
    await setProgramState("antigravity", { mode: "ok", initDelayMs: 250 });
    await clearSpawns();
    const sDelAgy = await startSession();
    try {
      const leader = await sDelAgy.core.createMind({ title: "Delete Leader Agy" });
      const p1 = sDelAgy.core.askInNote({
        mindId: leader.id,
        pairingId: agyPairingId,
        words: "Agy leader deleted",
      });
      await waitInit("antigravity", sDelAgy.events, leader.id);
      const p2 = sDelAgy.core.askInNote({
        mindId: note2Id,
        pairingId: agyPairingId,
        words: "Agy waiter after delete",
      });
      await new Promise<void>((r) => setTimeout(r, 25));
      await sDelAgy.core.deleteMind(leader.id);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.kind).toBe("link");
      expect(r2.kind).toBe("started");
      expect((await waitTurnEnded(sDelAgy.core, r2, sDelAgy.events, "del-agy:w1")).state).toBe(
        "landed",
      );
      expect(readPersistedDevicePreflight(dataDir)?.antigravity).toBeDefined();
      const checks = (await readSpawns()).filter(
        (sp) => sp.program === "antigravity" && isThrowawayCheckSpawn(sp, home),
      );
      expect(checks).toEqual([]);
    } finally {
      await sDelAgy.core.close();
    }

    // Below-floor OpenCode with leader Note deleted mid-prewarm: waiters get link, ONLY initialize RPC sent.
    writePersistedDevicePreflight(dataDir, seededRows);
    await setProgramState("opencode", {
      mode: "ok",
      version: "2.4.1",
      versionDelayMs: 20,
      initDelayMs: 250,
    });
    await clearSpawns();
    const sDelOld = await startSession();
    try {
      const leader = await sDelOld.core.createMind({ title: "Delete Leader Old" });
      const p1 = sDelOld.core.askInNote({
        mindId: leader.id,
        pairingId: opencodePairingId,
        words: "Old leader deleted",
      });
      await waitInit("opencode", sDelOld.events, leader.id);
      const p2 = sDelOld.core.askInNote({
        mindId: note2Id,
        pairingId: opencodePairingId,
        words: "Old waiter after delete",
      });
      await new Promise<void>((r) => setTimeout(r, 25));
      await sDelOld.core.deleteMind(leader.id);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.kind).toBe("link");
      expect(r2.kind).toBe("link");
      expect(readPersistedDevicePreflight(dataDir)?.opencode).toBeUndefined();
      const forbidden = (await readRpcs()).filter(
        (r) => r.program === "opencode" && r.method !== "initialize",
      );
      expect(forbidden).toEqual([]);
    } finally {
      await sDelOld.core.close();
    }

    // 2. Leader Note closed (closeMind) and leader conversation removed (deleteNoteConversation) mid-prewarm.
    writePersistedDevicePreflight(dataDir, seededRows);
    await setProgramState("opencode", { mode: "ok", initDelayMs: 250 });
    await clearSpawns();
    const sClose = await startSession();
    try {
      const leader = await sClose.core.createMind({ title: "Close Leader" });
      await sClose.core.openMind(leader.id);
      const p1 = sClose.core.askInNote({
        mindId: leader.id,
        pairingId: opencodePairingId,
        words: "Close mind mid-prewarm",
      });
      await waitInit("opencode", sClose.events, leader.id);
      const p2 = sClose.core.askInNote({
        mindId: note2Id,
        pairingId: opencodePairingId,
        words: "Waiter after closeMind",
      });
      await new Promise<void>((r) => setTimeout(r, 25));
      await sClose.core.closeMind(leader.id);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.kind).toBe("started");
      expect(r2.kind).toBe("started");
      const [e1, e2] = await Promise.all([
        waitTurnEnded(sClose.core, r1, sClose.events, "close-mind:leader"),
        waitTurnEnded(sClose.core, r2, sClose.events, "close-mind:waiter"),
      ]);
      expect(e1.state).toBe("landed");
      expect(e2.state).toBe("landed");
    } finally {
      await sClose.core.close();
    }

    writePersistedDevicePreflight(dataDir, seededRows);
    await setProgramState("opencode", { mode: "ok", initDelayMs: 250 });
    await clearSpawns();
    const sRemoveConv = await startSession();
    try {
      const leader = await sRemoveConv.core.createMind({ title: "Remove Conv Leader" });
      const p1 = sRemoveConv.core.askInNote({
        mindId: leader.id,
        pairingId: opencodePairingId,
        words: "Remove conv mid-prewarm",
      });
      const conv1 = await waitInit("opencode", sRemoveConv.events, leader.id);
      const p2 = sRemoveConv.core.askInNote({
        mindId: note2Id,
        pairingId: opencodePairingId,
        words: "Waiter after remove conv",
      });
      await new Promise<void>((r) => setTimeout(r, 25));
      const deleting = sRemoveConv.core.deleteNoteConversation(conv1);
      const [r1, r2] = await Promise.all([p1, p2]);
      await deleting;
      expect(r1.kind).toBe("started");
      expect(r2.kind).toBe("started");
      expect(
        (await waitTurnEnded(sRemoveConv.core, r2, sRemoveConv.events, "rm-conv:w")).state,
      ).toBe("landed");
    } finally {
      await sRemoveConv.core.close();
    }

    // 3. Leader Stopped mid-prewarm (valid and below-floor).
    writePersistedDevicePreflight(dataDir, seededRows);
    await setProgramState("opencode", { mode: "ok", initDelayMs: 250 });
    await clearSpawns();
    const sStopOk = await startSession();
    try {
      const leader = await sStopOk.core.createMind({ title: "Stop Leader OK" });
      const p1 = sStopOk.core.askInNote({
        mindId: leader.id,
        pairingId: opencodePairingId,
        words: "Stop leader mid-prewarm",
      });
      const conv1 = await waitInit("opencode", sStopOk.events, leader.id);
      const p2 = sStopOk.core.askInNote({
        mindId: note2Id,
        pairingId: opencodePairingId,
        words: "Waiter after stop",
      });
      await new Promise<void>((r) => setTimeout(r, 25));
      await sStopOk.core.stopInNote(conv1);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.kind).toBe("started");
      expect(r2.kind).toBe("started");
      expect((await waitTurnEnded(sStopOk.core, r1, sStopOk.events, "stop-ok:leader")).state).toBe(
        "stopped",
      );
      expect((await waitTurnEnded(sStopOk.core, r2, sStopOk.events, "stop-ok:waiter")).state).toBe(
        "landed",
      );
    } finally {
      await sStopOk.core.close();
    }

    writePersistedDevicePreflight(dataDir, seededRows);
    await setProgramState("opencode", {
      mode: "ok",
      version: "2.4.1",
      versionDelayMs: 20,
      initDelayMs: 250,
    });
    await clearSpawns();
    const sStopOld = await startSession();
    try {
      const leader = await sStopOld.core.createMind({ title: "Stop Leader Old" });
      const p1 = sStopOld.core.askInNote({
        mindId: leader.id,
        pairingId: opencodePairingId,
        words: "Stop old leader",
      });
      const conv1 = await waitInit("opencode", sStopOld.events, leader.id);
      const p2 = sStopOld.core.askInNote({
        mindId: note2Id,
        pairingId: opencodePairingId,
        words: "Old waiter after stop",
      });
      await new Promise<void>((r) => setTimeout(r, 25));
      await sStopOld.core.stopInNote(conv1);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.kind).toBe("started");
      expect(r2.kind).toBe("link");
      const forbidden = (await readRpcs()).filter(
        (r) => r.program === "opencode" && r.method !== "initialize",
      );
      expect(forbidden).toEqual([]);
    } finally {
      await sStopOld.core.close();
    }

    // 4. Program binary replaced on disk mid-prewarm: upgraded binary lands both Notes; below-floor
    //    replacement returns link and sends zero post-initialize RPCs.
    writePersistedDevicePreflight(dataDir, seededRows);
    await setProgramState("opencode", { mode: "ok", initDelayMs: 250 });
    await clearSpawns();
    const sRepOk = await startSession();
    try {
      const leader = await sRepOk.core.createMind({ title: "Replace Leader OK" });
      const p1 = sRepOk.core.askInNote({
        mindId: leader.id,
        pairingId: opencodePairingId,
        words: "Leader during replace ok",
      });
      await waitInit("opencode", sRepOk.events, leader.id);
      const p2 = sRepOk.core.askInNote({
        mindId: note2Id,
        pairingId: opencodePairingId,
        words: "Waiter during replace ok",
      });
      await new Promise<void>((r) => setTimeout(r, 25));
      await setProgramState("opencode", { mode: "ok", version: "2.5.0", initDelayMs: 20 });
      await writeExecutableStub(
        BINARY_NAMES.opencode,
        scriptFiles.opencode,
        "opencode",
        "replaced-upgrade-padding",
      );
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.kind).toBe("started");
      expect(r2.kind).toBe("started");
      const [e1, e2] = await Promise.all([
        waitTurnEnded(sRepOk.core, r1, sRepOk.events, "rep-ok:leader"),
        waitTurnEnded(sRepOk.core, r2, sRepOk.events, "rep-ok:waiter"),
      ]);
      expect(e1.state).toBe("landed");
      expect(e2.state).toBe("landed");
      expect(
        (readPersistedDevicePreflight(dataDir)?.opencode as { version?: string } | undefined)
          ?.version,
      ).toBe("2.5.0");
    } finally {
      await sRepOk.core.close();
    }

    // Replace mid-prewarm with a below-floor binary: waiting Note gets link, zero session/new.
    const upgradedRows = readPersistedDevicePreflight(dataDir);
    writePersistedDevicePreflight(dataDir, upgradedRows);
    await setProgramState("opencode", { mode: "ok", version: "2.5.0", initDelayMs: 250 });
    await clearSpawns();
    const sRepOld = await startSession();
    try {
      const leader = await sRepOld.core.createMind({ title: "Replace Leader Old" });
      const p1 = sRepOld.core.askInNote({
        mindId: leader.id,
        pairingId: opencodePairingId,
        words: "Leader during replace old",
      });
      await waitInit("opencode", sRepOld.events, leader.id);
      const p2 = sRepOld.core.askInNote({
        mindId: note2Id,
        pairingId: opencodePairingId,
        words: "Waiter during replace old",
      });
      await new Promise<void>((r) => setTimeout(r, 25));
      await setProgramState("opencode", { mode: "ok", version: "2.4.1", initDelayMs: 20 });
      await writeExecutableStub(
        BINARY_NAMES.opencode,
        scriptFiles.opencode,
        "opencode",
        "replaced-downgrade-padding-longer",
      );
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.kind).toBe("link");
      expect(r2.kind).toBe("link");
      const forbidden = (await readRpcs()).filter(
        (r) => r.program === "opencode" && r.method !== "initialize",
      );
      expect(forbidden).toEqual([]);
    } finally {
      await sRepOld.core.close();
    }
  }, 120_000);

  // protects=main never marks preflight ready before initialize verifies a kept pass, so when the leader Note is stopped before initialize on a below-floor binary, waiting Notes promoting to leader still verify and receive main's exact outcome (too-old or link) instead of taking a premature ready fast path and ending failed (#4213); fails_when=main marks preflight ready on status() before initialize, causing promoted waiters to return "started" and end failed
  it("never marks main preflight ready before initialize verifies, so promoted waiters after Stop on a below-floor binary get main's exact outcome rather than ending failed", async () => {
    const cases: Array<{
      client: "antigravity" | "codex";
      belowFloorVersion: string;
      expectedKind: "problem" | "link";
      expectedProblem?: string;
      expectedVersions?: { found: string; lowest: string };
    }> = [
      {
        client: "antigravity",
        belowFloorVersion: "1.5.19",
        expectedKind: "problem",
        expectedProblem: "too-old",
        expectedVersions: { found: "1.5.19", lowest: "1.5.20" },
      },
      {
        client: "codex",
        belowFloorVersion: "codex-cli 0.169.0",
        expectedKind: "link",
      },
    ];
    let note1Id = "";
    let note2Id = "";
    let note3Id = "";
    const pairingIds = new Map<OwnAiClient, string>();

    const seed = await startSession();
    try {
      note1Id = (await seed.core.createMind({ title: "No-Premature-Ready 1" })).id;
      note2Id = (await seed.core.createMind({ title: "No-Premature-Ready 2" })).id;
      note3Id = (await seed.core.createMind({ title: "No-Premature-Ready 3" })).id;
      for (const { client } of cases) {
        const pid = await enableProgram(seed.core, client);
        pairingIds.set(client, pid);
        const s = await seed.core.askInNote({
          mindId: note1Id,
          pairingId: pid,
          words: `Seed ${client}`,
        });
        expect((await waitTurnEnded(seed.core, s, seed.events, `seed:${client}`)).state).toBe(
          "landed",
        );
      }
    } finally {
      await seed.core.close();
    }
    const seededRows = readPersistedDevicePreflight(dataDir);
    expect(seededRows).not.toBeNull();

    for (const testCase of cases) {
      const { client, belowFloorVersion, expectedKind, expectedProblem, expectedVersions } =
        testCase;
      const pairingId = pairingIds.get(client) ?? "";
      writePersistedDevicePreflight(dataDir, seededRows);
      await setProgramState(client, {
        mode: "ok",
        version: belowFloorVersion,
        versionDelayMs: 20,
        initDelayMs: 250,
      });
      await clearSpawns();

      const session = await startSession();
      try {
        const p1 = session.core.askInNote({
          mindId: note1Id,
          pairingId,
          words: `Leader stopped before init (${client})`,
        });
        let conv1 = "";
        await expect
          .poll(
            async () => {
              conv1 = session.events.find((e) => e.mindId === note1Id)?.conversationId ?? "";
              const inits = (await readRpcs()).filter(
                (r) => r.program === client && r.method === "initialize",
              );
              return conv1 !== "" && inits.length >= 1;
            },
            { timeout: 10_000, interval: 10 },
          )
          .toBe(true);
        const p2 = session.core.askInNote({
          mindId: note2Id,
          pairingId,
          words: `Waiter A (${client})`,
        });
        const p3 = session.core.askInNote({
          mindId: note3Id,
          pairingId,
          words: `Waiter B (${client})`,
        });
        await new Promise<void>((r) => setTimeout(r, 25));

        await session.core.stopInNote(conv1);
        const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
        expect(r1.kind, `${client} leader`).toBe("started");
        expect(
          (await waitTurnEnded(session.core, r1, session.events, `${client}:leader`)).state,
        ).toBe("stopped");
        for (const [label, result] of [
          [`${client}:waiter-A`, r2],
          [`${client}:waiter-B`, r3],
        ] as const) {
          expect(result.kind, `${label} got ${JSON.stringify(result)}`).toBe(expectedKind);
          if (result.kind === "problem") {
            expect(result.problem, `${label} problem`).toBe(expectedProblem);
            expect(result.versions, `${label} versions`).toEqual(expectedVersions);
          }
        }
        expect(readPersistedDevicePreflight(dataDir)?.[client]).toBeUndefined();
        const forbidden = (await readRpcs()).filter(
          (r) => r.program === client && r.method !== "initialize",
        );
        expect(forbidden, `${client} sent non-initialize RPCs`).toEqual([]);
      } finally {
        await session.core.close();
      }
    }
  }, 60_000);

  // protects=when a lost-conversation teardown breaks an in-flight MCP tools/list on a warm lease or delivers a late failure from the prior connection, core preserves lost-conversation, resets lease readiness, and retries cleanly while still failing fast on real tools-unavailable (#4213); fails_when=toolsFailedMidRun overwrites lost-conversation or latched/stale readiness aborts the retry
  it("retries lost-conversation cleanly when teardown breaks tools/list or delivers a late failure, while keeping real tools-unavailable", async () => {
    const startShim = (launch: {
      command: string;
      args: readonly string[];
      env?: Readonly<Record<string, string>>;
    }) => {
      const child = spawn(launch.command, [...launch.args], {
        env: { ...process.env, ...(launch.env ?? {}) },
        stdio: ["pipe", "pipe", "ignore"],
      });
      const pending = new Map<number, (msg: Record<string, unknown>) => void>();
      const closed = new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        child.once("close", () => resolve());
      });
      createInterface({ input: child.stdout }).on("line", (line) => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        const id = typeof parsed.id === "number" ? parsed.id : null;
        if (id !== null && pending.has(id)) {
          const resolve = pending.get(id);
          pending.delete(id);
          resolve?.(parsed);
        }
      });
      const rpc = (id: number, method: string, params: Record<string, unknown>) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          if (child.exitCode !== null || child.signalCode !== null || child.stdin.destroyed) {
            reject(new Error("shim exited"));
            return;
          }
          pending.set(id, resolve);
          child.once("exit", () => reject(new Error("shim exited")));
          child.stdin.write(
            `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
            (err) => {
              if (err) reject(err);
            },
          );
        });
      const notify = (method: string) => {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
      };
      return {
        child,
        closed,
        async init() {
          await rpc(1, "initialize", {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "fake-opencode", version: "2.4.2" },
          });
          notify("notifications/initialized");
        },
        listTools: (bad = false) => rpc(2, "tools/list", bad ? { cursor: 123 } : {}),
        kill: () => {
          try {
            child.kill();
          } catch {}
        },
      };
    };

    const children: ReturnType<typeof startShim>[] = [];
    let phase: "seed" | "teardown-race" | "late-error" | "real-tools-fail" = "seed";
    let phaseAttempts = 0;
    let staleShim: ReturnType<typeof startShim> | null = null;

    const controlledRunner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      purge: async () => true,
      closeWarm: async () => undefined,
      hasWarm: () => false,
      async run(req) {
        phaseAttempts += 1;
        req.started?.();
        expect(req.leaseKey).toBeTruthy();
        if (phase === "seed") {
          const shim = startShim(req.server);
          children.push(shim);
          await shim.init();
          const waitReady = req.waitForToolsListed?.(req.signal, true);
          await shim.listTools(false);
          await waitReady;
          shim.kill();
          return { kind: "finished", reply: "Seeded session." };
        }
        if (phase === "teardown-race") {
          if (phaseAttempts === 1) {
            expect(req.conversation?.resume).toBe(true);
            // Reproduce closeEntry killing shim mid-tools/list right before lost-conversation returns.
            const shim = startShim(req.server);
            children.push(shim);
            await shim.init();
            await shim.listTools(true);
            shim.kill();
            return { kind: "failed", reason: "lost-conversation" };
          }
          expect(req.conversation?.resume).toBe(false);
          const shim = startShim(req.server);
          children.push(shim);
          await shim.init();
          const waitReady = req.waitForToolsListed?.(req.signal, true);
          await shim.listTools(false);
          await waitReady;
          shim.kill();
          return { kind: "finished", reply: "Recovered from teardown race." };
        }
        if (phase === "late-error") {
          if (phaseAttempts === 1) {
            expect(req.conversation?.resume).toBe(true);
            staleShim = startShim(req.server);
            children.push(staleShim);
            await staleShim.init();
            return { kind: "failed", reason: "lost-conversation" };
          }
          expect(req.conversation?.resume).toBe(false);
          // Attempt 1's shim tries to fail tools/list after attempt 2 has already begun.
          if (staleShim) {
            await staleShim.listTools(true).catch(() => undefined);
            staleShim.kill();
            staleShim = null;
          }
          const shim = startShim(req.server);
          children.push(shim);
          await shim.init();
          const waitReady = req.waitForToolsListed?.(req.signal, true);
          await shim.listTools(false);
          await waitReady;
          shim.kill();
          return { kind: "finished", reply: "Recovered despite late shim failure." };
        }
        // real-tools-fail: tools/list fails while waiting for tools -> must still fail with tools-unavailable.
        const shim = startShim(req.server);
        children.push(shim);
        await shim.init();
        const waiting = req.waitForToolsListed?.(req.signal, true);
        const [waitOutcome] = await Promise.allSettled([waiting, shim.listTools(true)]);
        shim.kill();
        if (waitOutcome.status === "rejected") throw waitOutcome.reason;
        return { kind: "failed", reason: "other" };
      },
    };

    const localDataDir = await createTempDataFolder();
    const core = startCore(localDataDir, {
      ownAi: controlledRunner,
      agents: await agentsAdapter(localDataDir),
    });
    const localEvents: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (e) => localEvents.push(e));
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Retry folder", description: "" });
      const note = await core.createMind({
        title: "Lost conversation retry note",
        folderId: folder.id,
      });
      const settings = await core.setOwnAiProgram("opencode", true);
      const pairingId = settings.pairings.find((p) => p.client === "opencode")?.id ?? "";
      expect(pairingId).not.toBe("");
      await core.updateAgent(pairingId, { folderIds: [folder.id], propose: true });

      // 1. Seed a conversation so subsequent turns enter with willResume = true.
      phase = "seed";
      phaseAttempts = 0;
      const s0 = await core.askInNote({ mindId: note.id, pairingId, words: "Seed" });
      const e0 = await waitTurnEnded(core, s0, localEvents, "seed");
      expect(e0.state).toBe("landed");

      // 2. Teardown breaks tools/list before lost-conversation returns -> must retry and land.
      phase = "teardown-race";
      phaseAttempts = 0;
      const s1 = await core.askInNote({
        mindId: note.id,
        pairingId,
        conversationId: e0.conversationId,
        words: "Hit teardown race",
      });
      const e1 = await waitTurnEnded(core, s1, localEvents, "teardown-race");
      expect(e1.state, `teardown-race (${e1.problem})`).toBe("landed");
      expect(phaseAttempts).toBe(2);

      // 3. Stale shim from attempt 1 fails tools/list after attempt 2 starts -> must still land.
      phase = "late-error";
      phaseAttempts = 0;
      const s2 = await core.askInNote({
        mindId: note.id,
        pairingId,
        conversationId: e0.conversationId,
        words: "Hit late error",
      });
      const e2 = await waitTurnEnded(core, s2, localEvents, "late-error");
      expect(e2.state, `late-error (${e2.problem})`).toBe("landed");
      expect(phaseAttempts).toBe(2);

      // 4. Genuine tools/list failure without lost-conversation still fails fast as tools-unavailable.
      phase = "real-tools-fail";
      phaseAttempts = 0;
      const s3 = await core.askInNote({
        mindId: note.id,
        pairingId,
        conversationId: null,
        words: "Trigger real tools failure",
      });
      const e3 = await waitTurnEnded(core, s3, localEvents, "real-tools-fail");
      expect(e3.state).toBe("failed");
      expect(e3.problem).toBe("tools-unavailable");
    } finally {
      for (const child of children) child.kill();
      await core.close();
    }
  }, 30_000);

  // protects=after a lost-conversation retry resets readiness and fences stale connections, the retry still shares the conversation's active AgentAccess across both conversationLease and conversationGrant so two writes with a second bare ¶+ show the live draft and land while a late event from the old connection changes nothing (#4213, #4490); fails_when=active-access reuse breaks across retry or a late event from the prior connection disrupts readiness or clears the draft
  it("streams and lands two writes with a second bare ¶+ after a lost-conversation retry while ignoring late events from the old connection", async () => {
    await buildAgentShim();
    const startShim = (launch: AgentLaunch) => {
      const child = spawn(launch.command, [...launch.args], {
        env: { ...process.env, ...(launch.env ?? {}) },
        stdio: ["pipe", "pipe", "ignore"],
      });
      const pending = new Map<number, (msg: Record<string, unknown>) => void>();
      createInterface({ input: child.stdout }).on("line", (line) => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        const id = typeof parsed.id === "number" ? parsed.id : null;
        if (id !== null && pending.has(id)) {
          const resolve = pending.get(id);
          pending.delete(id);
          resolve?.(parsed);
        }
      });
      const rpc = (id: number, method: string, params: Record<string, unknown>) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          if (child.exitCode !== null || child.signalCode !== null || child.stdin.destroyed) {
            reject(new Error("shim exited"));
            return;
          }
          pending.set(id, resolve);
          child.once("exit", () => reject(new Error("shim exited")));
          child.stdin.write(
            `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
            (err) => {
              if (err) reject(err);
            },
          );
        });
      const notify = (method: string) => {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
      };
      return {
        async init() {
          await rpc(1, "initialize", {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "fake-stale", version: "2.4.2" },
          });
          notify("notifications/initialized");
        },
        listTools: (bad = false) => rpc(2, "tools/list", bad ? { cursor: 123 } : {}),
        kill: () => {
          try {
            child.kill();
          } catch {}
        },
      };
    };

    const structured = <T>(result: unknown): T => {
      const { isError, structuredContent, content } = result as {
        isError?: boolean;
        structuredContent?: unknown;
        content?: { text?: string }[];
      };
      expect(isError ?? false, content?.[0]?.text).toBe(false);
      return structuredContent as T;
    };

    for (const mode of ["lease", "grant"] as const) {
      const children: ReturnType<typeof startShim>[] = [];
      let staleShim: ReturnType<typeof startShim> | null = null;
      let phase: "seed" | "retry-writes" = "seed";
      let retryAttempts = 0;
      let activeMindId = "";

      let reachW1 = () => {};
      let failW1 = (_err: unknown) => {};
      const w1At = new Promise<void>((resolve, reject) => {
        reachW1 = resolve;
        failW1 = reject;
      });
      let openW1 = () => {};
      const w1Release = new Promise<void>((resolve) => {
        openW1 = resolve;
      });
      let reachDraft = () => {};
      let failDraft = (_err: unknown) => {};
      const draftAt = new Promise<void>((resolve, reject) => {
        reachDraft = resolve;
        failDraft = reject;
      });
      let openDraft = () => {};
      const draftRelease = new Promise<void>((resolve) => {
        openDraft = resolve;
      });

      const baseRunner: OwnAiRunner = {
        installed: async () => true,
        status: async () => ({ kind: "ready" }),
        choosesModes: () => false,
        purge: async () => true,
        async run(req) {
          try {
            req.started?.();
            if (phase === "seed") {
              const agent = await connectModernAgent(req.server as AgentLaunch);
              try {
                const waitReady = req.waitForToolsListed?.(req.signal, true);
                await agent.listTools();
                await waitReady;
              } finally {
                await agent.close();
              }
              return { kind: "finished", reply: "Seeded." };
            }
            retryAttempts += 1;
            if (retryAttempts === 1) {
              expect(req.conversation?.resume).toBe(true);
              // Attempt 1 breaks tools/list and leaves a stale connection alive when lost-conversation returns.
              const failingShim = startShim(req.server as AgentLaunch);
              children.push(failingShim);
              await failingShim.init();
              await failingShim.listTools(true).catch(() => undefined);
              failingShim.kill();

              staleShim = startShim(req.server as AgentLaunch);
              children.push(staleShim);
              await staleShim.init();
              return { kind: "failed", reason: "lost-conversation" };
            }
            expect(req.conversation?.resume).toBe(false);
            // Late failing event from the old connection after resetReadiness must change nothing.
            if (staleShim) {
              await staleShim.listTools(true).catch(() => undefined);
            }
            const targetId = activeMindId;
            const agent = await connectModernAgent(req.server as AgentLaunch);
            try {
              const waitReady = req.waitForToolsListed?.(req.signal, true);
              await agent.listTools();
              await waitReady;

              const read = structured<{ version: string }>(
                await agent.callTool({
                  name: "read_mind",
                  arguments: { mindId: targetId, named: true },
                }),
              );
              // Write 1 lands in the front Note (recorded in activeAccess.ownPending).
              const w1 = structured<{ status: string; version: string; wrote: string[] }>(
                await agent.callTool({
                  name: "propose_changes",
                  arguments: {
                    mindId: targetId,
                    version: read.version,
                    changes: [{ paragraph: "¶end+", text: `Retry first (${mode}).` }],
                  },
                }),
              );
              expect(w1.status).toBe("applied");
              reachW1();
              await w1Release;

              // Write 2 streams bare ¶+ against Write 1's version while stale connection fires again.
              const callId = `c-retry-bare-${mode}`;
              req.progress?.({
                kind: "draft",
                callId,
                mindId: targetId,
                version: w1.version,
                changes: [{ index: 0, paragraph: "¶+", textDelta: `Retry second bare (${mode}).` }],
              });
              if (staleShim) {
                await staleShim.listTools(true).catch(() => undefined);
                staleShim.kill();
                staleShim = null;
              }
              reachDraft();
              await draftRelease;

              const w2 = structured<{ status: string; wrote: string[] }>(
                await agent.callTool({
                  name: "propose_changes",
                  arguments: {
                    mindId: targetId,
                    version: w1.version,
                    changes: [{ paragraph: "¶+", text: `Retry second bare (${mode}).` }],
                  },
                  _meta: { "claudecode/toolUseId": callId },
                }),
              );
              expect(w2.status).toBe("applied");
              expect(w2.wrote).toContain("¶3");
            } finally {
              await agent.close();
            }
            return { kind: "finished", reply: `Recovered and wrote twice (${mode}).` };
          } catch (error) {
            failW1(error);
            failDraft(error);
            throw error;
          }
        },
      };
      const runner: OwnAiRunner =
        mode === "lease"
          ? { ...baseRunner, closeWarm: async () => undefined, hasWarm: () => false }
          : baseRunner;

      const localDataDir = await createTempDataFolder();
      const core = startCore(localDataDir, {
        ownAi: runner,
        agents: await agentsAdapter(localDataDir),
      });
      const localEvents: NoteTurnEvent[] = [];
      const draftEvents: NoteDraftEvent[] = [];
      core.on("agents.noteTurn", (e) => localEvents.push(e));
      core.on("agents.noteDraft", (e) => draftEvents.push(e));
      const client = mode === "lease" ? "opencode" : "claude-code";
      let mindClient: Awaited<ReturnType<typeof connectToMind>> | null = null;
      try {
        await core.setAgentsEnabled(true);
        const folder = await core.createLibraryGroup({ name: `Retry ${mode}`, description: "" });
        const mind = await core.createMind({
          title: `Retry draft note (${mode})`,
          folderId: folder.id,
        });
        activeMindId = mind.id;
        mindClient = await connectToMind(core, mind.id);
        await writeMind(mindClient, [note("Opening paragraph.")]);

        const settings = await core.setOwnAiProgram(client, true);
        const pairingId = settings.pairings.find((p) => p.client === client)?.id ?? "";
        expect(pairingId).not.toBe("");
        await core.updateAgent(pairingId, { folderIds: [folder.id], propose: true });

        phase = "seed";
        const s0 = await core.askInNote({ mindId: mind.id, pairingId, words: "Seed" });
        const e0 = await waitTurnEnded(core, s0, localEvents, `seed-${mode}`);
        expect(e0.state).toBe("landed");

        phase = "retry-writes";
        retryAttempts = 0;
        const s1 = await core.askInNote({
          mindId: mind.id,
          pairingId,
          conversationId: e0.conversationId,
          words: "Write two paragraphs after lost conversation",
        });

        await w1At;
        const docAfterW1 = readMind(mindClient);
        const write1BlockId = String(docAfterW1.child(docAfterW1.childCount - 1).attrs.id ?? "");
        expect(write1BlockId).toBeTruthy();
        openW1();

        await draftAt;
        const snaps = await core.noteDrafts();
        expect(snaps).toHaveLength(1);
        expect(snaps[0]).toMatchObject({
          mindId: mind.id,
          mode: "apply",
          parts: [
            {
              index: 0,
              anchor: { kind: "after", blockId: write1BlockId },
              remove: false,
              text: `Retry second bare (${mode}).`,
            },
          ],
        });
        openDraft();

        const e1 = await waitTurnEnded(core, s1, localEvents, `retry-writes-${mode}`);
        expect(e1.state, `retry-writes-${mode} (${e1.problem})`).toBe("landed");
        expect(retryAttempts).toBe(2);

        const callId = `c-retry-bare-${mode}`;
        expect(
          draftEvents.some((e) => e.kind === "delta" && e.draftId.endsWith(`:${callId}`)),
        ).toBe(true);
        expect(
          draftEvents.some((e) => e.kind === "landing" && e.draftId.endsWith(`:${callId}`)),
        ).toBe(true);
        expect(
          draftEvents.some((e) => e.kind === "clear" && e.draftId.endsWith(`:${callId}`)),
        ).toBe(false);

        const finalText = readMind(mindClient).textContent;
        expect(finalText).toContain(`Retry first (${mode}).`);
        expect(finalText).toContain(`Retry second bare (${mode}).`);
      } finally {
        mindClient?.doc.destroy();
        for (const child of children) child.kill();
        await core.close();
      }
    }

    // Deterministic late-event fence check: a callback from a pre-reset connection after retry
    // resets readiness must neither trigger onToolsUnavailable nor satisfy/corrupt waitForToolsListed.
    const oldConn = { close: async () => undefined };
    const retryConn = { close: async () => undefined };
    const conns = new Set([oldConn]);
    const fenced = createFencedGrantReadiness(false, conns);
    fenced.markToolsListed("failed", oldConn);
    fenced.resetReadiness();
    conns.delete(oldConn);
    conns.add(retryConn);
    let unavailableFired = 0;
    const off = fenced.onToolsUnavailable(() => {
      unavailableFired += 1;
    });
    const wait = fenced.waitForToolsListed(new AbortController().signal, true);
    let waitSettled = false;
    void wait.then(() => {
      waitSettled = true;
    });
    // Late failure and late listing from oldConn both ignored.
    fenced.markToolsListed("failed", oldConn);
    fenced.markToolsListed("listed", oldConn);
    await Promise.resolve();
    expect(unavailableFired).toBe(0);
    expect(waitSettled).toBe(false);
    // Active retryConn listing resolves readiness cleanly.
    fenced.markToolsListed("listed", retryConn);
    await wait;
    expect(unavailableFired).toBe(0);
    off();
  }, 30_000);
});

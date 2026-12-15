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
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { OwnAiClient } from "../../src/core/adapters";
import { OWN_AI_PREFLIGHT_KEY } from "../../src/core/agents/ownAiPreflightStore";
import type { RequestTraceEvent, RequestTraceStore } from "../../src/core/agents/requestTrace";
import type { NoteRequestStart, NoteTurnEvent } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { resetProcesses } from "../../src/main/agentCommand";
import { createOwnAi } from "../../src/main/ownAi";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";

interface LoggedSpawn {
  program: string;
  executable: string;
  args: string[];
  home: string;
  atMs: number;
}

interface ProgramState {
  version?: string;
  mode?: "ok" | "signed-out" | "no-answer";
  versionDelayMs?: number;
  initDelayMs?: number;
  sessionDelayMs?: number;
  reply?: string;
}

const ALL_NINE_CLIENTS: readonly OwnAiClient[] = [
  "claude-code",
  "codex",
  "opencode",
  "qwen-code",
  "kimi-code",
  "antigravity",
  "gemini-cli",
  "goose",
  "custom-acp",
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

function writePersistedDevicePreflight(dataDir: string, value: Record<string, unknown>): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run("UPDATE device_settings SET value = ? WHERE key = ? AND deleted_at IS NULL", [
      JSON.stringify(value),
      OWN_AI_PREFLIGHT_KEY,
    ]);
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

function buildCodexScript(stateFile: string): string {
  return `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const readState = () => {
  try { return JSON.parse(readFileSync(${JSON.stringify(stateFile)}, "utf8")); } catch { return {}; }
};
const state = readState();
const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
if (process.argv.includes("--version")) {
  await delay(state.versionDelayMs ?? 0);
  console.log(state.version ?? "codex-cli 0.170.0");
  process.exit(0);
}
if (process.argv[2] === "login" && process.argv[3] === "status") {
  if (state.mode === "signed-out") { console.error("Not logged in"); process.exit(1); }
  console.log("Logged in");
  process.exit(0);
}
const say = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
if (state.mode === "no-answer") process.exit(1);
let threadId = "thr-1";
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const cur = readState();
  if (msg.method === "initialize") {
    await delay(cur.initDelayMs ?? 0);
    if (cur.mode === "no-answer") { process.exit(1); }
    say({ id: msg.id, result: { userAgent: "codex-fake/0.170.0" } });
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
): string {
  const logSnippet = logFile
    ? `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: ${JSON.stringify(program)}, executable: process.execPath, args: process.argv.slice(2), home: process.env.HOME ?? "", atMs: Date.now() }) + "\\n");`
    : "";
  return `
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
${logSnippet}
const readState = () => {
  try { return JSON.parse(readFileSync(${JSON.stringify(stateFile)}, "utf8")); } catch { return {}; }
};
const state = readState();
const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
if (process.argv.includes("--version")) {
  await delay(state.versionDelayMs ?? 0);
  console.log(state.version ?? ${JSON.stringify(defaultVersion)});
  process.exit(0);
}
if (process.argv[2] === "debug") {
  console.log(process.argv[3] === "agents" ? "[]" : "{}");
  process.exit(0);
}
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
if (state.mode === "no-answer") process.exit(1);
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
  const cur = readState();
  if (msg.method === "initialize") {
    await delay(cur.initDelayMs ?? 0);
    if (cur.mode === "no-answer") process.exit(1);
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
    options: { build?: string; requestTraces?: RequestTraceStore; traceAllPrograms?: boolean } = {},
  ) => {
    const ownAi = createOwnAi({
      conversations,
      acpScratchRoot: acpScratch,
      extraSearchFolders: async () => [bin],
      warmIdleMs: 5_000,
    });
    const core = startCore(dataDir, {
      build: options.build ?? "1.0.0+test",
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir: join(root, "tmp") },
      ownAi,
      ...(options.requestTraces && { requestTraces: options.requestTraces }),
      ...(options.traceAllPrograms !== undefined && {
        traceAllOwnAiPrograms: options.traceAllPrograms,
      }),
      agents: {
        ...(await agentsAdapter(dataDir)),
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
    return { core, ownAi, events };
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
    await writeFile(scriptFiles.codex, buildCodexScript(stateFiles.codex));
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
        buildAcpScript(client, DEFAULT_VERSIONS[client], stateFiles[client]),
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

  it("runs the throwaway check once on first request, persists hashed fingerprints for all nine programs, skips checks after restart, and keeps Settings checking live", async () => {
    const pairingIds = new Map<OwnAiClient, string>();
    let noteId = "";
    const customCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptFiles["custom-acp"])}`;

    // Session 1: no kept checks -> each of the 9 programs runs its throwaway check once and persists it.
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

    // Verify per-device SQLite persistence: all 9 present, hashed fingerprints only, no raw secrets/sign-in state.
    const persisted = readPersistedDevicePreflight(dataDir);
    expect(persisted).not.toBeNull();
    const persistedJson = JSON.stringify(persisted);
    expect(persistedJson).not.toContain("must-never-persist-raw");
    expect(persistedJson).not.toContain("signed");
    for (const client of ALL_NINE_CLIENTS) {
      const entry = persisted?.[client] as
        | { fingerprint?: string; appVersion?: string; version?: string }
        | undefined;
      expect(entry?.fingerprint, `${client} hash`).toMatch(/^[0-9a-f]{64}$/);
      expect(entry?.appVersion).toBe("1.0.0+test");
    }

    // Session 2: simulated app restart on the same dataDir -> ZERO throwaway checks across all 9 programs!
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
        expect(checkSpawns, `${client} must skip throwaway check after restart`).toEqual([]);
        expect(spawns.length, `${client} still runs the real request`).toBeGreaterThanOrEqual(1);
      }

      // Settings keeps checking live as today: probeCustomAcp / setCustomAcpCommand spawns a live probe.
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

  it("reports signed-out and no-answer directly from the request with zero throwaway checks when kept, and drops the kept check", async () => {
    const clients: readonly OwnAiClient[] = ["antigravity", "codex", "claude-code"];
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

    // Flip all three to signed-out WITHOUT changing binaries -> restart runs 0 throwaway checks, reports signed-out, drops kept entries.
    for (const client of clients) await setProgramState(client, { mode: "signed-out" });
    await clearSpawns();
    const s2 = await startSession();
    try {
      for (const client of clients) {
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
    for (const client of clients) expect(afterSignedOut?.[client]).toBeUndefined();

    // Re-warm antigravity and codex, then simulate initialize failure (no-answer) with kept checks.
    for (const client of ["antigravity", "codex"] as const) {
      await setProgramState(client, { mode: "ok" });
    }
    const s3 = await startSession();
    try {
      for (const client of ["antigravity", "codex"] as const) {
        const started = await s3.core.askInNote({
          mindId: noteId,
          pairingId: pairingIds.get(client) ?? "",
          words: `Rewarm ${client}`,
        });
        expect((await waitTurnEnded(s3.core, started, s3.events)).state).toBe("landed");
      }
    } finally {
      await s3.core.close();
    }
    for (const client of ["antigravity", "codex"] as const) {
      await setProgramState(client, { mode: "no-answer" });
    }
    await clearSpawns();
    const s4 = await startSession();
    try {
      for (const client of ["antigravity", "codex"] as const) {
        const before = (await readSpawns()).length;
        const started = await s4.core.askInNote({
          mindId: noteId,
          pairingId: pairingIds.get(client) ?? "",
          words: `No answer ${client}`,
        });
        const ended = await waitTurnEnded(s4.core, started, s4.events);
        expect(ended.state, `${client} no-answer state`).toBe("failed");
        expect(ended.problem, `${client} no-answer problem`).toBe("no-answer");
        const checkSpawns = (await readSpawns())
          .slice(before)
          .filter((sp) => sp.program === client && isThrowawayCheckSpawn(sp, home));
        expect(checkSpawns, `${client} must run 0 throwaway checks before no-answer`).toEqual([]);
      }
    } finally {
      await s4.core.close();
    }
    const afterNoAnswer = readPersistedDevicePreflight(dataDir);
    expect(afterNoAnswer?.antigravity).toBeUndefined();
    expect(afterNoAnswer?.codex).toBeUndefined();
  });

  it("drops the kept check and re-probes when a custom ACP command is edited even with the same executable path", async () => {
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
    const hashA = (readPersistedDevicePreflight(dataDir)?.["custom-acp"] as { fingerprint: string })
      ?.fingerprint;
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);

    // Edit command in Settings to same node binary + different scriptB -> Settings probes live & drops kept check.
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
    const hashB = (readPersistedDevicePreflight(dataDir)?.["custom-acp"] as { fingerprint: string })
      ?.fingerprint;
    expect(hashB).toMatch(/^[0-9a-f]{64}$/);
    expect(hashB).not.toBe(hashA);

    // Restart with unchanged cmdB -> 0 throwaway probeAcp spawns!
    await clearSpawns();
    const s3 = await startSession();
    try {
      const started = await s3.core.askInNote({ mindId: noteId, pairingId, words: "Run B warm" });
      const ended = await waitTurnEnded(s3.core, started, s3.events);
      expect(ended.state).toBe("landed");
      expect(ended.reply).toBe("Answered by custom-b.");
      const checkSpawns = (await readSpawns()).filter((sp) => isThrowawayCheckSpawn(sp, home));
      expect(checkSpawns).toEqual([]);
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
});

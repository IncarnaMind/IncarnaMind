/**
 * Verifies every Note-conversation program's actual MCP server launch name against
 * `NOTE_CONVERSATION_SERVERS`, `SKILL_MARKDOWN`, `skills/incarnamind/SKILL.md`, conversation
 * instructions, and `sanitizeReasoningHeading` in one table test so a new program cannot drift.
 */
import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOTE_CONVERSATION_CLIENTS,
  NOTE_CONVERSATION_SERVERS,
  type NoteConversationClientId,
} from "../../src/core/agents/clientDefinitions";
import { SKILL_MARKDOWN } from "../../src/core/agents/skill";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createOwnAi } from "../../src/main/ownAi";
import { sanitizeReasoningHeading } from "../../src/shared/reasoningHeading";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { REPO_ROOT } from "../helpers/skills";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "", CODEX_HOME: "" }));
vi.mock("../../src/main/processes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/main/processes")>()),
  createLoginShellProcesses: () => ({ spawn: launch, environment: async () => shell }),
}));

/**
 * Minimal cross-platform fake CLI that answers `--version`, sign-in status, ACP probes, Claude
 * stream-json, Codex app-server JSON-RPC, and ACP JSON-RPC (`opencode`, `qwen`, `kimi`) while
 * recording the exact MCP server name and instructions each program received on launch.
 */
function buildFakeLaunchCli(client: NoteConversationClientId, recordFile: string): string {
  return `#!${process.execPath}
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const client = ${JSON.stringify(client)};
const recordFile = ${JSON.stringify(recordFile)};
const writeRecord = (obj) => writeFileSync(recordFile, JSON.stringify(obj));

if (args.includes("--version")) {
  const versions = {
    "claude-code": "2.1.332 (Claude Code)",
    codex: "codex-cli 0.170.0",
    opencode: "2.4.2",
    "qwen-code": "0.29.1",
    "kimi-code": "2.3.1",
  };
  console.log(versions[client] ?? "9.9.9");
  process.exit(0);
}
if ((args[0] === "auth" && args[1] === "status") || (args[0] === "login" && args[1] === "status")) {
  process.exit(0);
}
if (client === "opencode" && args[0] === "debug") {
  console.log(JSON.stringify([{ id: "build", mode: "primary", permissions: [] }]));
  process.exit(0);
}

/** Connects briefly to an MCP stdio server and sends initialize + tools/list so waitForToolsListed resolves. */
async function listMcpTools(command, serverArgs, env) {
  const child = spawn(command, serverArgs ?? [], {
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, ...env },
  });
  try {
    await new Promise((resolve, reject) => {
      const rl = createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.id === 1) {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
        } else if (msg.id === 2) {
          resolve();
        }
      });
      child.once("error", reject);
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } },
        }) + "\\n",
      );
    });
  } finally {
    child.stdin.end();
    child.kill();
  }
}

if (client === "claude-code") {
  const mcpIdx = args.indexOf("--mcp-config");
  const mcpJson = mcpIdx >= 0 ? JSON.parse(readFileSync(args[mcpIdx + 1], "utf8")) : {};
  const servers = Object.keys(mcpJson.mcpServers ?? {});
  const sysFileIdx = args.indexOf("--append-system-prompt-file");
  const instructions = sysFileIdx >= 0 ? readFileSync(args[sysFileIdx + 1], "utf8") : "";
  writeRecord({ servers, instructions });
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.type === "control_request") {
      const subtype = msg.request?.subtype;
      const response =
        subtype === "initialize"
          ? { hooks_applied: true, hook_on_failure_supported: true }
          : subtype === "get_settings"
            ? { effective: {} }
            : {};
      process.stdout.write(
        JSON.stringify({
          type: "control_response",
          response: { subtype: "success", request_id: msg.request_id, response },
        }) + "\\n",
      );
    } else if (msg.type === "user") {
      process.stdout.write(JSON.stringify({ ...msg, isReplay: true }) + "\\n");
      process.stdout.write(
        JSON.stringify({
          type: "system",
          subtype: "init",
          session_id: "claude-sess-1",
          mcp_servers: servers.map((name) => ({ name, status: "connected" })),
          tools: [],
        }) + "\\n",
      );
      process.stdout.write(
        JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          session_id: "claude-sess-1",
          result: "OK",
        }) + "\\n",
      );
    }
  });
  rl.on("close", () => process.exit(0));
} else if (client === "codex") {
  const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
  const rl = createInterface({ input: process.stdin });
  const threadId = "codex-thread-1";
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { userAgent: "fake-codex" } });
    } else if (msg.method === "model/list") {
      send({ id: msg.id, result: { data: [] } });
    } else if (msg.method === "thread/start") {
      const mcp = msg.params?.config?.mcp_servers ?? {};
      const servers = Object.entries(mcp)
        .filter(([, cfg]) => cfg && cfg.enabled !== false)
        .map(([name]) => name);
      writeRecord({ servers, instructions: String(msg.params?.developerInstructions ?? "") });
      send({ id: msg.id, result: { thread: { id: threadId } } });
    } else if (msg.method === "thread/memoryMode/set") {
      send({ id: msg.id, result: {} });
    } else if (msg.method === "turn/start") {
      const turnId = "turn-1";
      send({ id: msg.id, result: { turn: { id: turnId } } });
      send({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      send({
        method: "item/completed",
        params: {
          threadId,
          turnId,
          item: { type: "agentMessage", id: "m-1", text: "OK", phase: "final_answer" },
        },
      });
      send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
    }
  });
} else {
  // ACP clients: opencode, qwen-code, kimi-code
  const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
  const rl = createInterface({ input: process.stdin });
  let servers = [];
  let serverLaunch = null;
  let deliveredInstructions = "";
  if (client === "opencode" && process.env.OPENCODE_CONFIG_CONTENT) {
    const cfg = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
    const mcpMap = cfg.mcp?.servers ?? cfg.mcp ?? {};
    const active = Object.entries(mcpMap).filter(
      ([, entry]) => entry && entry.disabled !== true && entry.enabled !== false,
    );
    servers = active.map(([name]) => name);
    const entry = active[0]?.[1];
    if (entry && Array.isArray(entry.command)) {
      const resolvedEnv = {};
      for (const [k, v] of Object.entries(entry.environment ?? {})) {
        if (typeof v === "string" && v.startsWith("{file:") && v.endsWith("}")) {
          resolvedEnv[k] = readFileSync(v.slice(6, -1), "utf8");
        } else if (typeof v === "string") {
          resolvedEnv[k] = v;
        }
      }
      serverLaunch = { command: entry.command[0], args: entry.command.slice(1), env: resolvedEnv };
    }
    const instructionFiles = Array.isArray(cfg.instructions) ? cfg.instructions : [];
    deliveredInstructions = instructionFiles.map((file) => readFileSync(file, "utf8")).join("\\n");
  }
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    } else if (msg.method === "session/new") {
      if (client !== "opencode") {
        const list = msg.params?.mcpServers ?? [];
        servers = list.map((entry) => entry.name);
        const first = list[0];
        if (first) {
          const env = {};
          for (const pair of first.env ?? []) env[pair.name] = pair.value;
          serverLaunch = { command: first.command, args: first.args ?? [], env };
        }
      }
      if (serverLaunch) {
        await listMcpTools(serverLaunch.command, serverLaunch.args, serverLaunch.env);
      }
      send({ id: msg.id, result: { sessionId: "acp-sess-1" } });
    } else if (msg.method === "session/prompt") {
      const promptText = (msg.params?.prompt ?? []).map((p) => p.text ?? "").join("\\n");
      writeRecord({ servers, instructions: deliveredInstructions || promptText });
      send({
        method: "session/update",
        params: {
          sessionId: "acp-sess-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "OK" },
          },
        },
      });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
    }
  });
  rl.on("close", () => process.exit(0));
}
`;
}

interface ProgramRow {
  readonly client: NoteConversationClientId;
  readonly binName: string;
}

const PROGRAMS: readonly ProgramRow[] = [
  { client: "claude-code", binName: "claude" },
  { client: "codex", binName: "codex" },
  { client: "opencode", binName: "opencode" },
  { client: "qwen-code", binName: "qwen" },
  { client: "kimi-code", binName: "kimi" },
];

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await realpath(await mkdtemp(join(tmpdir(), "agent-server-names-")));
  await mkdir(join(tempRoot, "home"), { recursive: true });
  await mkdir(join(tempRoot, "codex-home"), { recursive: true });
  shell.PATH = tempRoot;
  shell.HOME = join(tempRoot, "home");
  shell.CODEX_HOME = join(tempRoot, "codex-home");
});

afterEach(async () => {
  vi.clearAllMocks();
  await rm(tempRoot, { recursive: true, force: true });
});

describe("registered Note-conversation MCP server names across every program", () => {
  // protects=every Note-conversation program in NOTE_CONVERSATION_CLIENTS is tested in one table so adding a new program cannot drift out of SKILL_MARKDOWN, instructions, or the reasoning heading sanitiser; fails_when=a program is added without adding it to the launch table or its launched server name is missing from SKILL_MARKDOWN
  it("covers every program in NOTE_CONVERSATION_CLIENTS", () => {
    expect(PROGRAMS.map((row) => row.client)).toEqual(NOTE_CONVERSATION_CLIENTS);
  });

  // protects=each program's real launch registers the server name in NOTE_CONVERSATION_SERVERS, SKILL_MARKDOWN (both intro and disconnected rule) and skills/incarnamind/SKILL.md list that server, conversation instructions name that server, and sanitizeReasoningHeading blocks it; fails_when=any program's launched server name is missing from the Skill, disagrees with instructions, or slips past the sanitiser
  it.each(PROGRAMS)(
    "matches launch server, Skill list, instructions, and heading sanitiser for $client",
    async ({ client, binName }) => {
      const cliScript = join(tempRoot, `${binName}.mjs`);
      const binPath = join(tempRoot, binName);
      const recordFile = join(tempRoot, `record-${client}.json`);
      const conversations = join(tempRoot, `conv-${client}`);
      const script = buildFakeLaunchCli(client, recordFile);
      await writeFile(cliScript, script);
      await chmod(cliScript, 0o755);
      await writeFile(binPath, script);
      await chmod(binPath, 0o755);
      if (process.platform === "win32") {
        await writeFile(
          join(tempRoot, `${binName}.cmd`),
          `@"${process.execPath}" "${cliScript}" %*\r\n`,
        );
      }

      launch.mockImplementation(
        async (
          _command: string,
          args: string[],
          options: { cwd?: string; env?: Record<string, string> },
        ) => {
          const child = spawnNode(process.execPath, [cliScript, ...args], {
            cwd: options.cwd,
            env: { ...process.env, ...options.env },
            detached: process.platform !== "win32",
            stdio: "pipe",
          });
          await new Promise<void>((resolve, reject) => {
            child.once("spawn", () => resolve());
            child.once("error", reject);
          });
          return child;
        },
      );

      const ownAi = createOwnAi({
        command: client === "claude-code" ? binName : null,
        codexCommand: client === "codex" ? binName : null,
        opencodeCommand: client === "opencode" ? binName : null,
        qwenCommand: client === "qwen-code" ? binName : null,
        kimiCommand: client === "kimi-code" ? binName : null,
        conversations,
      });
      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { ownAi },
        { modelSetUp: false },
      );
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: client,
        client,
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      core.on("consent.requested", (request) => {
        void core.respondToConsent(request.requestId, true);
      });

      const mind = await core.createMind({ title: "Server check" });
      const turns: NoteTurnEvent[] = [];
      core.on("agents.noteTurn", (turn) => turns.push(turn));

      const started = await core.askInNote({ mindId: mind.id, words: "Hello" });
      expect(started.kind).toBe("started");
      await expect
        .poll(() => turns.some((turn) => turn.state !== "working"), { timeout: 10_000 })
        .toBe(true);
      expect(turns.find((turn) => turn.state !== "working")?.state).toBe("landed");

      const recorded = JSON.parse(await readFile(recordFile, "utf8")) as {
        servers: string[];
        instructions: string;
      };
      const expectedServer = NOTE_CONVERSATION_SERVERS[client];
      expect(recorded.servers).toEqual([expectedServer]);
      expect(recorded.instructions).toContain(`its server, ${expectedServer}`);

      // Both the Skill's intro line and its disconnected rule must list this program's server so
      // the installed Skill never claims the server is missing while the conversation runs.
      const repoSkill = await readFile(join(REPO_ROOT, "skills/incarnamind/SKILL.md"), "utf8");
      expect(repoSkill).toBe(SKILL_MARKDOWN);
      const introLine = SKILL_MARKDOWN.split("\n").find((line) =>
        line.startsWith("IncarnaMind holds the User's own Documents"),
      );
      const disconnectedLine = SKILL_MARKDOWN.split("\n").find((line) =>
        line.startsWith("- If no IncarnaMind MCP Tools"),
      );
      expect(introLine).toContain(`\`${expectedServer}\``);
      expect(disconnectedLine).toContain(`\`${expectedServer}\``);

      // The reasoning heading sanitiser must also block every program's registered server name.
      expect(sanitizeReasoningHeading(`Using ${expectedServer}`)).toBe("");
    },
  );
});

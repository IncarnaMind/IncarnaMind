import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import {
  asksOutsideNote,
  clientDefinition,
  isCommandInstalled,
  isSealedCheckClient,
} from "../../src/core/agents/clients";
import type { AgentLaunch, NoteAnswer } from "../../src/core/api";
import { processes } from "../../src/main/agentCommand";
import { CURSOR_CLI_SESSIONS } from "../../src/main/conversationsFolder";
import {
  CURSOR_CLI_ACP_PROGRAM,
  CURSOR_CLI_NOTE_SERVER,
  classifyCursorCliError,
  hasStandingCursorServer,
  runCursorCliConversation,
} from "../../src/main/cursorAcp";
import {
  cursorCliStatus,
  cursorCliVersion,
  findCursorCli,
  LOWEST_CURSOR_CLI,
  parseCursorCliVersion,
  probeCursorCliAcp,
} from "../../src/main/cursorCli";
import { createOwnAi } from "../../src/main/ownAi";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import { failureProblemText } from "../../src/renderer/src/components/noteAsk/noteAskProblemText";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";
import { NOTE_SESSION_SERVER } from "../../src/shared/agentSocket";
import { translate } from "../../src/shared/i18n";

const tempDirs: string[] = [];
let fakeHome = "";

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(async () => {
  fakeHome = await makeTempDir("incarnamind-cursor-home-");
  vi.spyOn(processes, "environment").mockImplementation(async () => ({
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
  }));
});

async function writeFakeCli(dir: string, name: string, body: string): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  await chmod(file, 0o755);
  return file;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", ""],
  env: {
    INCARNAMIND_AGENT_SOCKET: "/tmp/dummy.sock",
    INCARNAMIND_AGENT_TOKEN: "cursor-cli-secret-token-never-on-disk",
  },
};

describe("Cursor CLI detection, CalVer floor, and ACP v1 probe", () => {
  it("detects cursor-agent or agent, never the cursor editor launcher", async () => {
    const def = clientDefinition("cursor-cli");
    expect(def).not.toBeNull();
    expect(def?.noteConversation).toBe(true);
    expect(isSealedCheckClient("cursor-cli")).toBe(false);
    expect(asksOutsideNote("cursor-cli")).toBe(false);
    expect(asksOutsideNote("cursor")).toBe(true);
    expect(def?.commands).toEqual(["cursor-agent", "agent"]);

    const places = {
      home: "/home/user",
      platform: "darwin" as const,
      commandFolders: ["/usr/local/bin"],
    };
    const lookWith = (runnable: readonly string[]) => ({
      runnable: async (path: string) => runnable.includes(path),
    });

    if (!def) return;
    expect(await isCommandInstalled(def, places, lookWith(["/usr/local/bin/cursor"]))).toBe(false);
    expect(await isCommandInstalled(def, places, lookWith(["/usr/local/bin/cursor-agent"]))).toBe(
      true,
    );
    expect(await isCommandInstalled(def, places, lookWith(["/usr/local/bin/agent"]))).toBe(true);
    expect(
      await isCommandInstalled(def, places, lookWith(["/home/user/.local/bin/cursor-agent"])),
    ).toBe(true);
  });

  it("parses CalVer versions, enforces 2026.12.04 floor, and rejects unrelated non-CalVer binaries", async () => {
    expect(LOWEST_CURSOR_CLI).toBe("2026.12.04");
    expect(parseCursorCliVersion("2026.12.04-3564be9")).toEqual({
      version: "2026.12.04-3564be9",
      parts: [2026, 12, 4],
    });
    expect(parseCursorCliVersion("2026.01.23-916f423")).toEqual({
      version: "2026.01.23-916f423",
      parts: [2026, 1, 23],
    });
    expect(parseCursorCliVersion("1.2.3")).toBeNull();
    expect(parseCursorCliVersion("unrelated agent 0.9.0")).toBeNull();

    const dir = await makeTempDir("incarnamind-cursor-probe-");
    const good = await writeFakeCli(
      dir,
      "fake-cursor-good.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("2026.12.04-3564be9"); process.exit(0); }
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true } },
            },
          }) + "\\n");
        }
      });
      `,
    );
    const old = await writeFakeCli(
      dir,
      "fake-cursor-old.mjs",
      'if (process.argv.includes("--version")) { console.log("2026.01.23-916f423"); process.exit(0); }',
    );
    const unrelated = await writeFakeCli(
      dir,
      "fake-agent-other.mjs",
      'if (process.argv.includes("--version")) { console.log("agent 1.0.0"); process.exit(0); }',
    );
    const noAcp = await writeFakeCli(
      dir,
      "fake-cursor-no-acp.mjs",
      'if (process.argv.includes("--version")) { console.log("2026.12.04-3564be9"); process.exit(0); } process.exit(1);',
    );

    expect(await cursorCliVersion(good)).toEqual({ kind: "ok", version: "2026.12.04-3564be9" });
    expect(await probeCursorCliAcp(good, undefined, undefined, dir)).toBe(true);
    expect(await cursorCliStatus(good, undefined, undefined, dir)).toEqual({
      status: { kind: "ready" },
      version: "2026.12.04-3564be9",
    });

    expect(await cursorCliVersion(old)).toEqual({
      kind: "too-old",
      found: "2026.01.23-916f423",
      lowest: "2026.12.04",
    });
    expect(await cursorCliStatus(old, undefined, undefined, dir)).toEqual({
      status: { kind: "too-old", found: "2026.01.23-916f423", lowest: "2026.12.04" },
    });
    expect(await cursorCliVersion(unrelated)).toEqual({
      kind: "unsupported",
      found: "agent 1.0.0",
    });
    expect(await cursorCliStatus(noAcp, undefined, undefined, dir)).toEqual({
      status: { kind: "unsupported" },
    });
  });
});

describe("Cursor CLI ACP Note conversation, asks, cancel, and signed-out handling", () => {
  it("attaches per-session MCP server, reads models/modes, surfaces Allow once / Deny asks, and never passes yolo/force flags", async () => {
    const dir = await makeTempDir("incarnamind-cursor-conv-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });
    const recordFile = join(dir, "recorded.json");

    const cli = await writeFakeCli(
      dir,
      "fake-cursor-conv.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const record = { argv: process.argv.slice(2), mcpServers: null, permissionOutcome: null };
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          record.mcpServers = msg.params.mcpServers;
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId: "cursor-sess-1",
              models: {
                currentModelId: "sonnet-4",
                availableModels: [
                  { modelId: "sonnet-4", name: "Sonnet 4" },
                  { modelId: "gpt-5", name: "GPT-5" },
                ],
              },
              modes: {
                currentModeId: "agent",
                availableModes: [
                  { id: "agent", name: "Agent" },
                  { id: "ask", name: "Ask" },
                ],
              },
            },
          });
          return;
        }
        if (msg.method === "session/prompt") {
          send({
            jsonrpc: "2.0",
            id: "perm-1",
            method: "session/request_permission",
            params: {
              sessionId: "cursor-sess-1",
              toolCall: {
                toolCallId: "tc-1",
                title: "Run shell command",
                kind: "execute",
                rawInput: { command: "ls -la" },
              },
              options: [
                { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
                { optionId: "allow-always", name: "Allow always", kind: "allow_always" },
                { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
              ],
            },
          });
          record.promptId = msg.id;
          return;
        }
        if (msg.id === "perm-1" && msg.result) {
          record.permissionOutcome = msg.result.outcome;
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(record));
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "cursor-sess-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Answered from Cursor CLI." },
              },
            },
          });
          send({ jsonrpc: "2.0", id: record.promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const asks: OwnAiAsk[] = [];
    const progress: OwnAiProgress[] = [];
    const kept: string[] = [];

    const ended = await runCursorCliConversation({
      path: cli,
      version: "2026.12.04-3564be9",
      cwd,
      server: DUMMY_SERVER,
      instructions: "Read the Note.",
      prompt: "Summarise it.",
      session: null,
      kept: async (id) => {
        kept.push(id);
      },
      own: {
        ask: async (question): Promise<NoteAnswer> => {
          asks.push(question);
          return "once";
        },
      },
      listModels: true,
      progress: (event) => progress.push(event),
      signal: AbortSignal.timeout(10_000),
      stopSignal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
      settleMs: 2_000,
    });

    expect(ended).toEqual({ kind: "finished", reply: "Answered from Cursor CLI." });
    expect(kept).toEqual(["cursor-sess-1"]);
    expect(asks).toHaveLength(1);
    expect(asks[0]?.suggested).toEqual([]);
    expect(asks[0]?.action.kind).toBe("command");
    expect(progress).toContainEqual({
      kind: "models",
      models: [
        { value: "sonnet-4", displayName: "Sonnet 4", resolvedModel: "sonnet-4", description: "" },
        { value: "gpt-5", displayName: "GPT-5", resolvedModel: "gpt-5", description: "" },
      ],
    });

    const recorded = JSON.parse(await readFile(recordFile, "utf8")) as {
      argv: string[];
      mcpServers: Array<{ name: string; command: string }>;
      permissionOutcome: { outcome: string; optionId?: string };
    };
    expect(recorded.argv).toEqual(["acp"]);
    expect(recorded.argv).not.toContain("--force");
    expect(recorded.argv).not.toContain("-f");
    expect(recorded.argv).not.toContain("--yolo");
    expect(recorded.argv).not.toContain("--approve-mcps");
    expect(recorded.argv).not.toContain("--trust");
    expect(recorded.mcpServers[0]?.name).toBe(CURSOR_CLI_NOTE_SERVER);
    expect(recorded.permissionOutcome).toEqual({ outcome: "selected", optionId: "allow-once" });
  });

  it("stops cleanly through session/cancel when the User presses Stop", async () => {
    const dir = await makeTempDir("incarnamind-cursor-cancel-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });
    const cancelledFile = join(dir, "cancelled.txt");

    const cli = await writeFakeCli(
      dir,
      "fake-cursor-cancel.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let promptId = null;
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "cursor-cancel-1" } });
          return;
        }
        if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "cursor-cancel-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Working..." },
              },
            },
          });
          return;
        }
        if (msg.method === "session/cancel") {
          writeFileSync(${JSON.stringify(cancelledFile)}, msg.params.sessionId);
          send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "cancelled" } });
        }
      });
      `,
    );

    const stop = new AbortController();
    await expect(
      runCursorCliConversation({
        path: cli,
        version: "2026.12.04-3564be9",
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "Long task.",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: (event) => {
          if (event.kind === "said") stop.abort();
        },
        signal: stop.signal,
        stopSignal: stop.signal,
        maxBytes: 1_000_000,
        stallMs: 10_000,
        settleMs: 2_000,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await readFile(cancelledFile, "utf8")).toBe("cursor-cancel-1");
  });

  it("maps Cursor CLI's signed-out -32000 error to signed-out with plain EN/ZH copy telling the User to sign in in Cursor CLI's own window", async () => {
    const dir = await makeTempDir("incarnamind-cursor-auth-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });

    const cli = await writeFakeCli(
      dir,
      "fake-cursor-auth.mjs",
      `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: "Authentication required. Run 'agent login' first." },
          });
        }
      });
      `,
    );

    const ended = await runCursorCliConversation({
      path: cli,
      version: "2026.12.04-3564be9",
      cwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Hello.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      stopSignal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
      settleMs: 2_000,
    });

    expect(ended).toEqual({ kind: "failed", reason: "signed-out" });
    expect(classifyCursorCliError({ message: "Database credentials file missing" })).toBe(
      "service",
    );
    expect(classifyCursorCliError({ message: "Run 'agent login' first" })).toBe("signed-out");
    expect(CURSOR_CLI_NOTE_SERVER).toBe(NOTE_SESSION_SERVER);
    expect(
      failureProblemText((key, params) => translate("en", key, params), "en", {
        problem: "signed-out",
        agent: "Cursor CLI",
        versions: null,
      }),
    ).toBe("Cursor CLI isn’t signed in on this computer.");
    expect(
      failureProblemText((key, params) => translate("zh-CN", key, params), "zh-CN", {
        problem: "signed-out",
        agent: "Cursor CLI",
        versions: null,
      }),
    ).toBe("Cursor CLI 尚未在这台电脑上登录。");
  });

  it("fails closed as standing-server when ~/.cursor/mcp.json has an enabled incarnamind entry or invalid JSON", async () => {
    const dir = await makeTempDir("incarnamind-cursor-standing-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });
    const spawnMarker = join(dir, "spawned.txt");
    const cli = await writeFakeCli(
      dir,
      "fake-cursor-never-spawn.mjs",
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(spawnMarker)}, "ran");`,
    );

    // 1. Absent ~/.cursor/mcp.json -> safe.
    expect(await hasStandingCursorServer(fakeHome)).toBe(false);

    // 2. Enabled standing incarnamind entry -> fail closed BEFORE spawning Cursor CLI.
    await mkdir(join(fakeHome, ".cursor"), { recursive: true });
    await writeFile(
      join(fakeHome, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { incarnamind: { command: "node", args: [] } } }),
    );
    expect(await hasStandingCursorServer(fakeHome)).toBe(true);
    expect(
      await runCursorCliConversation({
        path: cli,
        version: "2026.12.04-3564be9",
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "Hello.",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(5_000),
        maxBytes: 1_000_000,
        stallMs: 5_000,
      }),
    ).toEqual({ kind: "failed", reason: "standing-server" });
    expect(existsSync(spawnMarker)).toBe(false);

    // 3. Invalid JSON in ~/.cursor/mcp.json -> fail closed.
    await writeFile(join(fakeHome, ".cursor", "mcp.json"), "{not-valid-json");
    expect(await hasStandingCursorServer(fakeHome)).toBe(true);

    // 4. Explicitly disabled entry -> allowed.
    await writeFile(
      join(fakeHome, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { incarnamind: { command: "node", disabled: true } } }),
    );
    expect(await hasStandingCursorServer(fakeHome)).toBe(false);
    await writeFile(
      join(fakeHome, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { incarnamind: { command: "node", enabled: false } } }),
    );
    expect(await hasStandingCursorServer(fakeHome)).toBe(false);

    // 5. Problem copy renders cleanly in EN and ZH-CN.
    expect(
      failureProblemText((key, params) => translate("en", key, params), "en", {
        problem: "standing-server",
        agent: "Cursor CLI",
        versions: null,
      }),
    ).toContain("Cursor CLI");
    expect(
      failureProblemText((key, params) => translate("zh-CN", key, params), "zh-CN", {
        problem: "standing-server",
        agent: "Cursor CLI",
        versions: null,
      }),
    ).toContain("Cursor CLI");
  });

  it("wires createOwnAi for cursor-cli, refuses sealed Check, purges .cursor-sessions, and marks steering files", async () => {
    const dir = await makeTempDir("incarnamind-cursor-ownai-");
    const conversations = join(dir, "conversations");
    const cli = await writeFakeCli(
      dir,
      "fake-cursor-ownai.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("2026.12.04-3564be9"); process.exit(0); }
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "cursor-sess-own" } });
          return;
        }
        if (msg.method === "session/prompt") {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "cursor-sess-own",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } },
            },
          });
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      cursorCliCommand: cli,
      conversations,
      acpScratchRoot: dir,
    });
    expect(await runner.installed("cursor-cli")).toBe(true);
    expect(await runner.status("cursor-cli")).toEqual({ kind: "ready" });

    expect(
      await runner.run({
        client: "cursor-cli",
        server: DUMMY_SERVER,
        tools: ["read_mind"],
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(5_000),
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });

    const convKey = "conv-cursor-1";
    expect(
      await runner.run({
        client: "cursor-cli",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Help.",
        prompt: "Hi.",
        conversation: { key: convKey, sessionId: "sess-1", resume: false },
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
      }),
    ).toEqual({ kind: "finished", reply: "OK" });
    const recordPath = join(conversations, CURSOR_CLI_SESSIONS, `${convKey}.json`);
    expect(existsSync(recordPath)).toBe(true);
    expect(await runner.purge(convKey)).toBe(true);
    expect(existsSync(recordPath)).toBe(false);

    const places: Places = { home: dir, folders: [], cursorHome: join(dir, ".cursor") };
    const steering = agentSteering(places);
    expect(steering.mark(join(dir, ".cursor", "mcp.json"), dir)).toEqual({ steers: "cursor-cli" });
    expect(steering.mark(join(dir, ".cursorrules"), dir)).toEqual({ steers: "cursor-cli" });

    expect(
      consentPurposeKey({
        id: "hosted-agents",
        service: { id: "agent:cursor-cli", name: "Cursor CLI", agentClient: "cursor-cli" },
        sends: [],
      }),
    ).toBe("consent.flow.hosted-agents.purpose.cursorCli");
    for (const kind of ["note-requests", "own-ai-context"] as const) {
      expect(dataKindKey("hosted-agents", kind, "cursor-cli")).toBe(
        `consent.data.${kind}.cursor-cli`,
      );
    }
    for (const lang of ["en", "zh-CN"] as const) {
      expect(translate(lang, "consent.data.note-requests.cursor-cli")).toContain("~/.cursor");
      expect(translate(lang, "agents.connect.background.cursorCli")).toContain("Cursor CLI");
      expect(translate(lang, "agents.programs.consent.cursorCli")).toContain("Cursor CLI");
    }
    expect(CURSOR_CLI_ACP_PROGRAM.agent).toBe("Cursor CLI");
  });

  it("follows conversation mode on Cursor CLI: cards in Asks first even for our-shaped asks, allow_once only in confirmed Acts", async () => {
    const dir = await makeTempDir("incarnamind-cursor-modes-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const makeModeCli = (modeId: string) => `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "cur-m", modes: { currentModeId: ${JSON.stringify(modeId)} } } });
          return;
        }
        if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            jsonrpc: "2.0",
            id: 501,
            method: "session/request_permission",
            params: {
              sessionId: "cur-m",
              toolCall: {
                toolCallId: "mcp__${CURSOR_CLI_NOTE_SERVER}__read_mind__1",
                name: "mcp__${CURSOR_CLI_NOTE_SERVER}__read_mind",
                kind: "other",
                rawInput: { mindId: "m1" },
              },
              options: [
                { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
                { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
              ],
            },
          });
          return;
        }
        if (msg.id === 501) {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: "cur-m", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(msg.result) } } },
          });
          send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
        }
      });
    `;

    // 1. In "Asks first" (`agent`), even our-shaped ask surfaces a card.
    const askCli = await writeFakeCli(dir, "cur-ask.mjs", makeModeCli("agent"));
    const asksDefault: OwnAiAsk[] = [];
    const defaultEnd = await runCursorCliConversation({
      path: askCli,
      version: "2026.12.04-3564be9",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Read.",
      session: null,
      kept: async () => {},
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksDefault.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksDefault).toHaveLength(1);
    expect(asksDefault[0]?.action).toMatchObject({
      kind: "tool",
      server: CURSOR_CLI_NOTE_SERVER,
      value: "read_mind",
    });
    expect(defaultEnd).toEqual({
      kind: "finished",
      reply: JSON.stringify({ outcome: { outcome: "selected", optionId: "reject-once" } }),
    });

    // 2. Cursor CLI cannot confirm full access live: offeredModes is ["default"] only, and even if
    // it reports `auto` or `plan` with start:"auto", it fails closed to a card.
    const modeRunner = createOwnAi({ command: null, codexCommand: null });
    expect(modeRunner.choosesModes("cursor-cli")).toBe(true);
    expect(modeRunner.offeredModes?.("cursor-cli")).toEqual(["default"]);

    const actsCli = await writeFakeCli(dir, "cur-acts.mjs", makeModeCli("auto"));
    const asksActs: OwnAiAsk[] = [];
    const actsEnd = await runCursorCliConversation({
      path: actsCli,
      version: "2026.12.04-3564be9",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Act.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksActs.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksActs).toHaveLength(1);
    expect(actsEnd).toEqual({
      kind: "finished",
      reply: JSON.stringify({ outcome: { outcome: "selected", optionId: "reject-once" } }),
    });

    const planCli = await writeFakeCli(dir, "cur-plan.mjs", makeModeCli("plan"));
    const asksPlan: OwnAiAsk[] = [];
    await runCursorCliConversation({
      path: planCli,
      version: "2026.12.04-3564be9",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Plan.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksPlan.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksPlan).toHaveLength(1);

    const { reportableAcpOwnMode } = await import("../../src/main/acpPermissionMode");
    expect(reportableAcpOwnMode("agent", CURSOR_CLI_ACP_PROGRAM.permissionModes)).toBe("default");
    expect(reportableAcpOwnMode("plan", CURSOR_CLI_ACP_PROGRAM.permissionModes)).toBe("plan");
    expect(reportableAcpOwnMode("ask", CURSOR_CLI_ACP_PROGRAM.permissionModes)).toBe("plan");
    expect(reportableAcpOwnMode("auto_review", CURSOR_CLI_ACP_PROGRAM.permissionModes)).toBe(
      "auto_review",
    );
  });
});

describe("Real installed Cursor CLI wire test (initialize only, no model call)", () => {
  it("answers ACP v1 initialize in a temporary home when cursor-agent is installed, skipped otherwise", async (ctx) => {
    const resolved = await findCursorCli();
    if (!resolved) {
      ctx.skip();
      return;
    }
    expect(isAbsolute(resolved)).toBe(true);
    const scratch = await makeTempDir("incarnamind-cursor-real-wire-");
    const version = await cursorCliVersion(resolved, AbortSignal.timeout(10_000));
    if (version.kind === "too-old") {
      ctx.skip();
      return;
    }
    expect(version.kind).toBe("ok");
    expect(await probeCursorCliAcp(resolved, AbortSignal.timeout(15_000), undefined, scratch)).toBe(
      true,
    );
  }, 30_000);
});

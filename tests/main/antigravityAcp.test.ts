import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import {
  AGENT_CLIENT_DEFINITIONS,
  isCommandInstalled,
  isInstalled,
} from "../../src/core/agents/clients";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import {
  type AgentLaunch,
  ALL_SHARED_ID,
  type NoteAnswer,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createAcpSharedServerPool } from "../../src/main/acpSharedServerPool";
import * as agentCommand from "../../src/main/agentCommand";
import {
  antigravityStatus,
  antigravityVersion,
  findAntigravity,
  LOWEST_ANTIGRAVITY,
  probeAntigravityAcp,
} from "../../src/main/antigravity";
import {
  ANTIGRAVITY_ACP_PROGRAM,
  ANTIGRAVITY_NOTE_SERVER,
  classifyAntigravityError,
  runAntigravityConversation,
} from "../../src/main/antigravityAcp";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { ANTIGRAVITY_SESSIONS } from "../../src/main/conversationsFolder";
import { createOwnAi } from "../../src/main/ownAi";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import {
  ASKS_NOTHING,
  isUnaskingMode,
} from "../../src/renderer/src/components/noteAsk/ownAskModes";
import { steersWords } from "../../src/renderer/src/components/noteAsk/ownAskWords";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";
import { HOSTED_RUN_ENV, NOTE_SESSION_SERVER } from "../../src/shared/agentSocket";
import { translate } from "../../src/shared/i18n";
import { agentsAdapter, buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { replyingModel, scriptedModels } from "../helpers/models";
import { RECORDS_BEFORE_ENDING, recordedBy } from "../helpers/standInRecords";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFakeCli(dir: string, name: string, body: string): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  await chmod(file, 0o755);
  return file;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", ""],
  env: {
    INCARNAMIND_AGENT_SOCKET: "/tmp/dummy.sock",
    INCARNAMIND_AGENT_TOKEN: "agy-secret-token-never-on-disk",
  },
};

describe("Antigravity CLI detection, version floor, and ACP v1 probe", () => {
  it("says it is unknown when its version gives no answer", async () => {
    const stopped = vi.spyOn(agentCommand, "short").mockResolvedValue({ kind: "no-answer" });
    try {
      expect(await antigravityStatus(join(tmpdir(), "agy"))).toEqual({
        status: { kind: "unknown" },
      });
    } finally {
      stopped.mockRestore();
    }
  });
  it("accepts 1.5.20+ with working ACP initialize, rejects older/prerelease/malformed, and requires an absolute path", async () => {
    const dir = await makeTempDir("incarnamind-agy-probe-");
    const good = await writeFakeCli(
      dir,
      "fake-agy-good.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("1.5.20"); process.exit(0); }
      if (process.argv.includes("--dangerously-skip-permissions")) process.exit(99);
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" },
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } },
            },
          }) + "\\n");
        }
      });
      `,
    );
    const old = await writeFakeCli(
      dir,
      "fake-agy-old.mjs",
      'if (process.argv.includes("--version")) { console.log("1.5.19"); process.exit(0); }',
    );
    const pre = await writeFakeCli(
      dir,
      "fake-agy-pre.mjs",
      'if (process.argv.includes("--version")) { console.log("1.5.20-rc.1"); process.exit(0); }',
    );
    const withBuild = await writeFakeCli(
      dir,
      "fake-agy-build.mjs",
      'if (process.argv.includes("--version")) { console.log("1.5.20+build.1"); process.exit(0); }',
    );
    const bad = await writeFakeCli(dir, "fake-agy-bad.mjs", 'console.log("1.5.20.4");');

    expect(LOWEST_ANTIGRAVITY).toBe("1.5.20");
    expect(await antigravityVersion("agy")).toEqual({ kind: "absent" });
    expect(await probeAntigravityAcp("agy", undefined, undefined, dir)).toBe(false);
    expect(await antigravityVersion(good)).toEqual({ kind: "ok", version: "1.5.20" });
    expect(await probeAntigravityAcp(good, undefined, undefined, dir)).toBe(true);
    expect(await antigravityStatus(good, undefined, undefined, dir)).toEqual({
      status: { kind: "ready" },
      version: "1.5.20",
    });

    expect(await antigravityVersion(old)).toEqual({
      kind: "too-old",
      found: "1.5.19",
      lowest: "1.5.20",
    });
    expect(await antigravityStatus(old, undefined, undefined, dir)).toEqual({
      status: { kind: "too-old", found: "1.5.19", lowest: "1.5.20" },
    });
    expect(await antigravityVersion(pre)).toEqual({
      kind: "too-old",
      found: "1.5.20-rc.1",
      lowest: "1.5.20",
    });
    expect(await antigravityVersion(withBuild)).toEqual({ kind: "ok", version: "1.5.20+build.1" });
    expect((await antigravityVersion(bad)).kind).toBe("unsupported");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await probeAntigravityAcp(good, undefined, undefined, join(dir, "missing"))).toBe(
        false,
      );
      expect(await antigravityStatus(good, undefined, undefined, join(dir, "missing"))).toEqual({
        status: { kind: "unsupported" },
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("marks .gemini and GEMINI.md as steering both Antigravity and Gemini CLI", () => {
    const places: Places = {
      folders: ["/tmp/conv"],
      home: "/Users/alice",
    };
    const steering = agentSteering(places);
    expect(steering.mark("/Users/alice/.gemini/config/mcp_config.json", "/tmp/conv")).toEqual({
      steers: "gemini-shared",
    });
    expect(steering.mark("/tmp/conv/GEMINI.md", "/tmp/conv")).toEqual({
      steers: "gemini-shared",
    });
    expect(steering.commandMark("cat ~/.gemini/config/mcp_config.json", true)).toEqual({
      steers: "gemini-shared",
    });
    expect(steersWords((k, v) => translate("en", k, v), "gemini-shared")).toContain(
      "Antigravity and Gemini CLI",
    );
    expect(steersWords((k, v) => translate("zh-CN", k, v), "gemini-shared")).toContain(
      "Antigravity 和 Gemini CLI",
    );
  });

  it("does not offer app-only or IDE-launcher-only Antigravity for Note conversations", async () => {
    const def = AGENT_CLIENT_DEFINITIONS.find((each) => each.id === "antigravity");
    if (!def) throw new Error("Missing antigravity client definition");
    const appOnlyPlaces = {
      home: "/Users/alice",
      platform: "darwin" as const,
      applications: ["/Applications"],
      commandFolders: ["/usr/local/bin"],
    };
    const appOnlyLook = {
      exists: async (path: string) => path === "/Applications/Antigravity.app",
      runnable: async () => false,
      read: async () => null,
      list: async () => [],
    };
    expect(await isInstalled(def, appOnlyPlaces, appOnlyLook)).toBe(true);
    expect(await isCommandInstalled(def, appOnlyPlaces, appOnlyLook)).toBe(false);

    const ideLauncherOnlyLook = {
      exists: async () => false,
      runnable: async (path: string) =>
        path === "/usr/local/bin/antigravity-ide" || path === "/usr/local/bin/agy-ide",
      read: async () => null,
      list: async () => [],
    };
    expect(await isInstalled(def, appOnlyPlaces, ideLauncherOnlyLook)).toBe(true);
    expect(await isCommandInstalled(def, appOnlyPlaces, ideLauncherOnlyLook)).toBe(false);

    const cliLook = {
      exists: async () => false,
      runnable: async (path: string) => path === "/usr/local/bin/agy",
      read: async () => null,
      list: async () => [],
    };
    expect(await isInstalled(def, appOnlyPlaces, cliLook)).toBe(true);
    expect(await isCommandInstalled(def, appOnlyPlaces, cliLook)).toBe(true);

    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      antigravityCommand: null,
    });
    expect(await runner.installed("antigravity")).toBe(false);
  });
});

describe("Antigravity ACP Note conversations (real agy 1.5.20 ask frames)", () => {
  it("passes session MCP server, reads models/modes, handles real agy 1.5.20 asks (CommandLine in full, our Tools as other/title), never skips permissions, and resumes", async () => {
    const dir = await makeTempDir("incarnamind-agy-conv-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "frames.jsonl");
    const fullCmd = "ls -la && git status --short";
    const fullSteerCmd = "printf 'line1\\nline2\\n' && cat ~/.gemini/config/mcp_config.json";

    const cli = await writeFakeCli(
      dir,
      "fake-agy.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");
      if (process.argv.includes("--version")) { console.log("1.5.20"); process.exit(0); }
      log({ argv: process.argv.slice(2) });
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let pendingPromptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        log(msg);
        if (msg.method === "initialize") {
          send({
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" },
              agentCapabilities: {
                loadSession: true,
                sessionCapabilities: { resume: {}, load: {}, close: {}, list: {} },
              },
            },
          });
        } else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "agy-sess-1",
              modes: { currentModeId: "default" },
              configOptions: [
                {
                  id: "model",
                  category: "model",
                  currentValue: "gemini-4-neon",
                  options: [
                    { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                    { value: "gemini-4-flash", name: "Gemini 4 Flash" },
                  ],
                },
                { id: "mode", category: "mode", currentValue: "default", options: ["default", "accept-edits", "auto", "plan"] },
              ],
            },
          });
        } else if (msg.method === "session/resume") {
          send({
            id: msg.id,
            result: {
              sessionId: msg.params.sessionId,
              modes: { currentModeId: "default" },
              configOptions: [
                {
                  id: "model",
                  category: "model",
                  currentValue: "gemini-4-flash",
                  options: [
                    { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                    { value: "gemini-4-flash", name: "Gemini 4 Flash" },
                  ],
                },
              ],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          send({
            id: msg.id,
            result: {
              configOptions: [{ id: "model", category: "model", currentValue: msg.params.value }],
            },
          });
        } else if (msg.method === "session/prompt") {
          pendingPromptId = msg.id;
          // 1. Real agy 1.5.20 ask for our session Tool: kind "other", title "Run mcp_incarnamind_note_<tool>",
          //    no structured name field, toolSummary among rawInput keys, allow_once/reject_once only.
          send({
            id: 901,
            method: "session/request_permission",
            params: {
              sessionId: msg.params.sessionId,
              toolCall: {
                toolCallId: "tc-im-1",
                kind: "other",
                title: "Run mcp_${ANTIGRAVITY_NOTE_SERVER}_read_passages",
                rawInput: {
                  ids: ["p1"],
                  toolSummary: "Read passages from Northwind",
                },
              },
              options: [
                { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
                { optionId: "reject-once", kind: "reject_once", name: "Reject once" },
              ],
            },
          });
        } else if (msg.id === 901) {
          // Structured tool_call / tool_call_update progress for a direct session Tool call.
          send({
            method: "session/update",
            params: {
              sessionId: "agy-sess-1",
              update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-im-direct",
                name: "mcp_${ANTIGRAVITY_NOTE_SERVER}_read_passages",
                status: "in_progress",
                rawInput: { ids: ["p1"] },
              },
            },
          });
          send({
            method: "session/update",
            params: {
              sessionId: "agy-sess-1",
              update: { sessionUpdate: "tool_call_update", toolCallId: "tc-im-direct", status: "completed" },
            },
          });
          // 2. Real agy 1.5.20 shell command ask: kind "execute", title the command itself,
          //    rawInput keys CommandLine and WaitMsBeforeAsync, allow_once/reject_once only.
          send({
            id: 902,
            method: "session/request_permission",
            params: {
              sessionId: "agy-sess-1",
              toolCall: {
                toolCallId: "tc-cmd-1",
                kind: "execute",
                title: ${JSON.stringify(fullCmd)},
                rawInput: {
                  CommandLine: ${JSON.stringify(fullCmd)},
                  WaitMsBeforeAsync: 5000,
                },
              },
              options: [
                { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
                { optionId: "reject-once", kind: "reject_once", name: "Reject once" },
              ],
            },
          });
        } else if (msg.id === 902) {
          // 3. Real agy 1.5.20 shell command ask where CommandLine is full multi-line / steering
          //    and differs from title; denied by user.
          send({
            id: 903,
            method: "session/request_permission",
            params: {
              sessionId: "agy-sess-1",
              toolCall: {
                toolCallId: "tc-cmd-2",
                kind: "execute",
                title: "Inspect config",
                rawInput: {
                  CommandLine: ${JSON.stringify(fullSteerCmd)},
                  WaitMsBeforeAsync: 5000,
                },
              },
              options: [
                { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
                { optionId: "reject-once", kind: "reject_once", name: "Reject once" },
              ],
            },
          });
        } else if (msg.id === 903) {
          // 4. Permission ask arriving under the standing server name "incarnamind" MUST NOT be
          //    auto-allowed (our session server uses NOTE_SESSION_SERVER = "incarnamind_note").
          send({
            id: 904,
            method: "session/request_permission",
            params: {
              sessionId: "agy-sess-1",
              toolCall: {
                toolCallId: "tc-standing-1",
                kind: "other",
                title: "Run mcp_incarnamind_read_passages",
                rawInput: {
                  ids: ["p1"],
                  toolSummary: "Read passages via standing server",
                },
              },
              options: [
                { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
                { optionId: "reject-once", kind: "reject_once", name: "Reject once" },
              ],
            },
          });
        } else if (msg.id === 904) {
          send({
            method: "session/update",
            params: {
              sessionId: "agy-sess-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Answered from Antigravity:" + (process.env.${HOSTED_RUN_ENV} ?? "") },
              },
            },
          });
          send({ id: pendingPromptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const asked: OwnAiAsk[] = [];
    const steps: OwnAiProgress[] = [];
    const keptSessions: string[] = [];

    const end = await runAntigravityConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Cite everything.",
      prompt: "Summarize.",
      session: null,
      kept: async (id) => {
        keptSessions.push(id);
      },
      own: {
        ask: async (question): Promise<NoteAnswer> => {
          asked.push(question);
          return asked.length <= 2 ? "once" : "deny";
        },
      },
      model: "gemini-4-flash",
      listModels: true,
      progress: (step) => steps.push(step),
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    expect(ANTIGRAVITY_NOTE_SERVER).toBe(NOTE_SESSION_SERVER);
    expect(end).toEqual({ kind: "finished", reply: "Answered from Antigravity:1" });
    expect(keptSessions).toEqual(["agy-sess-1"]);
    // All four asks reached the user: agy 1.5.20 sends no structured tool name on our Tool asks
    // (only kind "other" + title "Run mcp_incarnamind_note_<tool>"), so the adapter never
    // auto-allows by bare title alone.
    expect(asked).toHaveLength(4);
    expect(asked[0]?.suggested).toEqual([]);
    expect(asked[0]?.action).toMatchObject({
      kind: "other",
      value: `Run mcp_${ANTIGRAVITY_NOTE_SERVER}_read_passages`,
    });
    expect(asked[0]?.action.content).toContain("toolSummary");
    // Shell command card reads CommandLine and shows the command in full, without duplicating title.
    expect(asked[1]?.suggested).toEqual([]);
    expect(asked[1]?.action).toEqual({ kind: "command", value: fullCmd });
    // Multi-line / steering shell command shows CommandLine in full (never replaced by title).
    expect(asked[2]?.suggested).toEqual([]);
    expect(asked[2]?.action).toMatchObject({
      kind: "command",
      value: fullSteerCmd,
      description: "Inspect config",
      steers: "gemini-shared",
    });
    expect(asked[3]?.suggested).toEqual([]);
    expect(asked[3]?.action).toMatchObject({
      kind: "other",
      value: "Run mcp_incarnamind_read_passages",
    });

    // Models were reported from session/new and switched to gemini-4-flash.
    const modelsStep = steps.find(
      (step): step is Extract<OwnAiProgress, { kind: "models" }> => step.kind === "models",
    );
    expect(modelsStep?.models.map((m) => m.value)).toEqual(["gemini-4-neon", "gemini-4-flash"]);
    expect(steps.filter((s) => s.kind === "tool")).toEqual([
      { kind: "tool", name: "read_passages", id: "tc-im-direct", input: { ids: ["p1"] } },
      { kind: "tool", name: "read_passages", id: "tc-im-direct", done: true },
    ]);

    const frames = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const spawnFrame = frames.find((f) => Array.isArray(f.argv));
    expect(spawnFrame?.argv).toEqual(["acp"]);
    expect(spawnFrame?.argv).not.toContain("--dangerously-skip-permissions");

    const sessionNew = frames.find((f) => f.method === "session/new");
    expect(sessionNew?.params).toMatchObject({
      cwd: realpathSync(cwd),
      mcpServers: [{ name: ANTIGRAVITY_NOTE_SERVER, command: DUMMY_SERVER.command }],
    });
    const setModel = frames.find((f) => f.method === "session/set_config_option");
    expect(setModel?.params).toEqual({
      sessionId: "agy-sess-1",
      configId: "model",
      value: "gemini-4-flash",
    });

    // Verify permission answers on the wire used allow-once and reject-once.
    expect(frames.find((f) => f.id === 901)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow-once" },
    });
    expect(frames.find((f) => f.id === 902)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow-once" },
    });
    expect(frames.find((f) => f.id === 903)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "reject-once" },
    });
    expect(frames.find((f) => f.id === 904)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "reject-once" },
    });
  });

  // agy 1.6.1 sends the quota warning as the entire answer, followed by a successful end_turn.
  it("reports Antigravity's quota warning as a plan limit but keeps answers quoting it", async () => {
    const cwd = await makeTempDir("incarnamind-agy-quota-");
    const warning =
      "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 12h23m11s.\n";
    const ask = async (answer: string) => {
      const path = await writeFakeCli(
        cwd,
        "fake-agy-quota.mjs",
        `
        import { createInterface } from "node:readline";
        const send = (frame) => console.log(JSON.stringify({ jsonrpc: "2.0", ...frame }));
        createInterface({ input: process.stdin }).on("line", (line) => {
          const { id, method } = JSON.parse(line);
          if (method === "initialize") send({ id, result: { protocolVersion: 1 } });
          if (method === "session/new") send({ id, result: { sessionId: "s" } });
          if (method === "session/prompt") {
            send({ method: "session/update", params: { sessionId: "s", update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: ${JSON.stringify(answer)} },
              messageId: "step-1",
            } } });
            send({ id, result: { stopReason: "end_turn" } });
          }
        });
        `,
      );
      return runAntigravityConversation({
        path,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "What happened?",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
    };
    expect(await ask(warning)).toMatchObject({
      kind: "failed",
      reason: "plan-limit",
      limit: { kind: "plan" },
    });
    const quoted = `The log contains this warning:${warning}Try again later.`;
    expect(await ask(quoted)).toMatchObject({ kind: "finished", reply: quoted });
  });

  it("stops via session/cancel, classifies signed-out (-32000), warns on auto/accept-edits, and refuses non-absolute paths", async () => {
    const dir = await makeTempDir("incarnamind-agy-cancel-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const cancelledFlag = join(dir, "cancelled.txt");

    // Non-absolute path fails closed without spawning.
    expect(
      await runAntigravityConversation({
        path: "agy",
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "Hi.",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(5_000),
        maxBytes: 1024 * 1024,
        stallMs: 5_000,
      }),
    ).toEqual({ kind: "failed", reason: "missing" });

    // Stop sends session/cancel.
    const slowCli = await writeFakeCli(
      dir,
      "fake-agy-slow.mjs",
      `
      ${RECORDS_BEFORE_ENDING}
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s-stop", modes: { currentModeId: "accept-edits" } } });
        else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({ method: "session/update", params: { sessionId: "s-stop", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working..." } } } });
        } else if (msg.method === "session/cancel") {
          record(${JSON.stringify(cancelledFlag)}, "cancelled");
          if (promptId !== null) send({ id: promptId, result: { stopReason: "cancelled" } });
        }
      });
      `,
    );

    const stopCtrl = new AbortController();
    const seenModes: string[] = [];
    await expect(
      runAntigravityConversation({
        path: slowCli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "Long work.",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: (step) => {
          if (step.kind === "mode") seenModes.push(step.mode);
          if (step.kind === "said") stopCtrl.abort();
        },
        signal: stopCtrl.signal,
        stopSignal: stopCtrl.signal,
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      }),
    ).rejects.toThrow();
    expect(seenModes).toEqual(["accept-edits"]);
    expect(await recordedBy(cancelledFlag)).toBe("cancelled");

    // Signed-out session/new returns -32000 Authentication required -> "signed-out".
    const signedOutCli = await writeFakeCli(
      dir,
      "fake-agy-signedout.mjs",
      `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") {
          send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
        }
      });
      `,
    );
    expect(
      await runAntigravityConversation({
        path: signedOutCli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "Hi.",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      }),
    ).toEqual({ kind: "failed", reason: "signed-out" });
  });

  it("integrates with createOwnAi: no sealed Check, local-only purge, and EN/ZH consent strings", async () => {
    const dir = await makeTempDir("incarnamind-agy-ownai-");
    const conversations = join(dir, "conversations");
    const cli = await writeFakeCli(
      dir,
      "fake-agy-ownai.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("1.5.20"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "agy-1" } });
        else if (msg.method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: "agy-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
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
      antigravityCommand: cli,
      conversations,
      acpScratchRoot: dir,
    });
    expect(await runner.installed("antigravity")).toBe(true);
    expect(await runner.status("antigravity")).toEqual({ kind: "ready" });

    // No sealed background Check: a non-conversation request returns unsupported.
    expect(
      await runner.run({
        client: "antigravity",
        server: DUMMY_SERVER,
        tools: ["read_mind"],
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(5_000),
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });

    // Note conversation works and stores session in .antigravity-sessions, purged on delete.
    const convKey = "conv-agy-1";
    const end = await runner.run({
      client: "antigravity",
      server: DUMMY_SERVER,
      tools: "all",
      instructions: "Help.",
      prompt: "Hi.",
      conversation: { key: convKey, sessionId: "sess-1", resume: false },
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
    });
    expect(end).toEqual({ kind: "finished", reply: "OK" });
    const recordPath = join(conversations, ANTIGRAVITY_SESSIONS, `${convKey}.json`);
    expect(existsSync(recordPath)).toBe(true);
    expect(await runner.purge(convKey)).toBe(true);
    expect(existsSync(recordPath)).toBe(false);

    // Consent & i18n checks (EN and ZH-CN).
    expect(
      consentPurposeKey({
        id: "hosted-agents",
        service: { id: "agent:agy", name: "Antigravity", agentClient: "antigravity" },
        sends: [],
      }),
    ).toBe("consent.flow.hosted-agents.purpose.antigravity");
    for (const kind of ["note-requests", "own-ai-context"] as const) {
      expect(dataKindKey("hosted-agents", kind, "antigravity")).toBe(
        `consent.data.${kind}.antigravity`,
      );
    }
    for (const lang of ["en", "zh-CN"] as const) {
      expect(translate(lang, "consent.data.note-requests.antigravity")).toContain("~/.gemini");
      expect(translate(lang, "consent.data.own-ai-context.antigravity")).toContain("GEMINI.md");
      expect(translate(lang, "agents.connect.noteRun", { agent: "Antigravity" })).toContain(
        "Antigravity",
      );
      expect(translate(lang, "agents.programs.consent.antigravity")).toContain("Antigravity");
      expect(translate(lang, "ownAsk.mode.accept-edits", { agent: "Antigravity" })).toContain(
        "Antigravity",
      );
    }
    expect(ANTIGRAVITY_ACP_PROGRAM.agent).toBe("Antigravity");
    // Error classification: bare "credentials" is NOT misreported as signed-out.
    expect(classifyAntigravityError({ message: "Database credentials file missing" })).toBe(
      "service",
    );
    expect(classifyAntigravityError({ message: "Authentication required" })).toBe("signed-out");
    // "accept-edits" is scoped strictly to Antigravity, never in global ASKS_NOTHING.
    expect(ASKS_NOTHING.has("accept-edits")).toBe(false);
    expect(isUnaskingMode("accept-edits", "claude-code")).toBe(false);
    expect(isUnaskingMode("accept-edits", "antigravity")).toBe(true);
    expect(translate("en", "ownAsk.mode.accept-edits", { agent: "Antigravity" })).toContain(
      "commands still ask",
    );
    expect(translate("zh-CN", "ownAsk.mode.accept-edits", { agent: "Antigravity" })).toContain(
      "运行命令仍会先问你",
    );
    expect(translate("en", "consent.data.own-ai-context.antigravity")).toContain(
      "--dangerously-skip-permissions",
    );
    expect(translate("zh-CN", "consent.data.own-ai-context.antigravity")).toContain(
      "--dangerously-skip-permissions",
    );
  });

  it("offers On its own on Antigravity: passes --dangerously-skip-permissions only in Acts, answers remaining asks allow_once, switches live, and keeps cards for interaction_ questions and plan mode", async () => {
    const dir = await makeTempDir("incarnamind-agy-modes-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "launches.jsonl");
    const actsAckFile = join(dir, "acts-ack.flag");
    const askAckFile = join(dir, "ask-ack.flag");

    // Real Antigravity 1.5.20 ask options: allow_once "Allow" + reject_once "Deny".
    const agyOptions = [
      { optionId: "allow", kind: "allow_once", name: "Allow" },
      { optionId: "deny", kind: "reject_once", name: "Deny" },
    ];
    const cli = await writeFakeCli(
      dir,
      "fake-agy-modes.mjs",
      `
      import { appendFileSync, existsSync } from "node:fs";
      import { createInterface } from "node:readline";
      const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");
      const waitFlag = (file, fn) => {
        if (existsSync(file)) return fn();
        setTimeout(() => waitFlag(file, fn), 10);
      };
      log({ argv: process.argv.slice(2) });
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const opts = ${JSON.stringify(agyOptions)};
      let promptId = null;
      let scenario = "";
      let mode = "default";
      const askShell = (id, callId) => send({
        id,
        method: "session/request_permission",
        params: {
          sessionId: "agy-m-1",
          toolCall: { toolCallId: callId, name: "run_command", kind: "execute", rawInput: { CommandLine: "echo " + callId } },
          options: opts,
        },
      });
      const askOurTool = (id, callId) => send({
        id,
        method: "session/request_permission",
        params: {
          sessionId: "agy-m-1",
          toolCall: { toolCallId: callId, title: "read_mind", kind: "other", rawInput: { mindId: "m-1" } },
          options: opts,
        },
      });
      const askQuestion = (id) => send({
        id,
        method: "session/request_permission",
        params: {
          sessionId: "agy-m-1",
          toolCall: { toolCallId: "interaction_42", title: "Proceed with staging deploy?", kind: "other" },
          options: opts,
        },
      });
      const askNoAllowOnce = (id) => send({
        id,
        method: "session/request_permission",
        params: {
          sessionId: "agy-m-1",
          toolCall: { toolCallId: "shell-no-once", name: "run_command", kind: "execute", rawInput: { CommandLine: "echo locked" } },
          options: [{ optionId: "deny", kind: "reject_once", name: "Deny" }],
        },
      });
      const askQuestionFromUpdate = (id) => {
        send({
          method: "session/update",
          params: {
            sessionId: "agy-m-1",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "q-from-update",
              kind: "question",
              title: "Confirm deployment target?",
            },
          },
        });
        send({
          id,
          method: "session/request_permission",
          params: {
            sessionId: "agy-m-1",
            toolCall: { toolCallId: "q-from-update" },
            options: opts,
          },
        });
      };
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") {
          mode = scenario === "plan" ? "plan" : "default";
          send({ id: msg.id, result: { sessionId: "agy-m-1", modes: { currentModeId: mode, availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }] } } });
        } else if (msg.method === "session/set_mode") {
          mode = msg.params.modeId;
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          const text = msg.params?.prompt?.map((p) => p.text || "").join("") || "";
          if (text.includes("SCENARIO:ACTS")) {
            scenario = "acts";
            askShell(801, "shell-1");
          } else if (text.includes("SCENARIO:SWITCH_TO_ACTS")) {
            scenario = "switch-to-acts";
            askShell(811, "shell-a");
          } else if (text.includes("SCENARIO:SWITCH_TO_ASK")) {
            scenario = "switch-to-ask";
            askShell(821, "shell-b");
          } else if (text.includes("SCENARIO:PLAN")) {
            scenario = "plan";
            send({ method: "session/update", params: { sessionId: "agy-m-1", update: { sessionUpdate: "current_mode_update", currentModeId: "plan" } } });
            askShell(831, "shell-plan");
          }
        } else if (msg.id === 801) {
          log({ id: 801, result: msg.result });
          askOurTool(802, "tool-1");
        } else if (msg.id === 802) {
          log({ id: 802, result: msg.result });
          askQuestion(803);
        } else if (msg.id === 803) {
          log({ id: 803, result: msg.result });
          askQuestionFromUpdate(805);
        } else if (msg.id === 805) {
          log({ id: 805, result: msg.result });
          askNoAllowOnce(804);
        } else if (msg.id === 804) {
          log({ id: 804, result: msg.result });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        } else if (msg.id === 811) {
          log({ id: 811, result: msg.result });
          send({ method: "session/update", params: { sessionId: "agy-m-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "NOW_ACTS" } } } });
          waitFlag(${JSON.stringify(actsAckFile)}, () => askShell(812, "shell-a2"));
        } else if (msg.id === 812) {
          log({ id: 812, result: msg.result });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        } else if (msg.id === 821) {
          log({ id: 821, result: msg.result });
          send({ method: "session/update", params: { sessionId: "agy-m-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "NOW_ASK" } } } });
          waitFlag(${JSON.stringify(askAckFile)}, () => askShell(822, "shell-b2"));
        } else if (msg.id === 822) {
          log({ id: 822, result: msg.result });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        } else if (msg.id === 831) {
          log({ id: 831, result: msg.result });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    // 1. In "On its own": starts with --dangerously-skip-permissions; shell + our Tool auto-answered
    // allow_once with 0 cards; interaction_42 question still shows a card; missing allow_once refuses.
    const askedActs: OwnAiAsk[] = [];
    await runAntigravityConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "SCENARIO:ACTS",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (card) => {
          askedActs.push(card);
          return "once";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(askedActs.map((c) => c.step)).toEqual(["interaction_42", "q-from-update"]);

    // 2. Start in "Asks first" (NO flag), switch to "On its own" mid-turn -> ask 1 is a card, ask 2 is 0 cards.
    const askedToActs: OwnAiAsk[] = [];
    let emit1: ((m: string) => void) | null = null;
    await runAntigravityConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "SCENARIO:SWITCH_TO_ACTS",
      session: null,
      kept: async () => {},
      modes: {
        start: "default",
        hear: (fn) => {
          emit1 = fn;
          return () => {
            emit1 = null;
          };
        },
      },
      progress: (e) => {
        if (e.kind === "said" && e.text.includes("NOW_ACTS")) emit1?.("auto");
        if (e.kind === "mode" && e.mode === "auto") void writeFile(actsAckFile, "1");
      },
      own: {
        ask: async (card) => {
          askedToActs.push(card);
          return "once";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(askedToActs.map((c) => c.step)).toEqual(["shell-a"]);

    // 3. Start in "On its own" (WITH flag), switch to "Asks first" mid-turn -> ask 1 is 0 cards, ask 2 is a card.
    const askedToAsk: OwnAiAsk[] = [];
    const modesToAsk: string[] = [];
    let emit2: ((m: string) => void) | null = null;
    await runAntigravityConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "SCENARIO:SWITCH_TO_ASK",
      session: null,
      kept: async () => {},
      modes: {
        start: "auto",
        hear: (fn) => {
          emit2 = fn;
          return () => {
            emit2 = null;
          };
        },
      },
      progress: (e) => {
        if (e.kind === "mode") {
          modesToAsk.push(e.mode);
          if (e.mode === "asks-next-request") void writeFile(askAckFile, "1");
        }
        if (e.kind === "said" && e.text.includes("NOW_ASK")) emit2?.("default");
      },
      own: {
        ask: async (card) => {
          askedToAsk.push(card);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(askedToAsk.map((c) => c.step)).toEqual(["shell-b2"]);
    // Item 2: switching back to "Asks first" mid-run emits a short notice in the conversation.
    expect(modesToAsk).toContain("asks-next-request");
    expect(isUnaskingMode("asks-next-request", "antigravity")).toBe(true);
    expect(translate("en", "ownAsk.mode.asks-next-request")).toBe(
      "Asks first starts from the next request.",
    );
    expect(translate("zh-CN", "ownAsk.mode.asks-next-request")).toBe(
      "“先询问”将从下一次请求开始生效。",
    );

    // 4. Plan mode NEVER auto-answers even in "On its own".
    const askedPlan: OwnAiAsk[] = [];
    await runAntigravityConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "SCENARIO:PLAN",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (card) => {
          askedPlan.push(card);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(askedPlan.map((c) => c.step)).toEqual(["shell-plan"]);

    const entries = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { argv?: string[]; id?: number; result?: unknown });
    const launches = entries.filter((e) => Array.isArray(e.argv)).map((e) => e.argv);
    expect(launches).toEqual([
      ["acp", "--dangerously-skip-permissions"],
      ["acp"],
      ["acp", "--dangerously-skip-permissions"],
      ["acp", "--dangerously-skip-permissions"],
    ]);
    expect(entries.find((e) => e.id === 801)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(entries.find((e) => e.id === 802)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(entries.find((e) => e.id === 804)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });
    expect(entries.find((e) => e.id === 812)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(entries.find((e) => e.id === 821)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(entries.find((e) => e.id === 822)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });
    expect(entries.find((e) => e.id === 831)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });
  });

  it("refuses On its own in plan mode, relaunches without --dangerously-skip-permissions on startup refusal, and keeps showing cards after leaving plan", async () => {
    const dir = await makeTempDir("incarnamind-agy-b1-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "b1-log.jsonl");
    const midRefusedFlag = join(dir, "mid-refused.flag");
    const cli = await writeFakeCli(
      dir,
      "fake-agy-b1.mjs",
      `
      import { appendFileSync, existsSync } from "node:fs";
      import { createInterface } from "node:readline";
      const argv = process.argv.slice(2);
      const hasSkipFlag = argv.includes("--dangerously-skip-permissions");
      const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");
      log({ event: "launch", argv });
      const waitFlag = (file, fn) => {
        if (existsSync(file)) return fn();
        setTimeout(() => waitFlag(file, fn), 10);
      };
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const OPTS = [
        { optionId: "allow", kind: "allow_once", name: "Allow" },
        { optionId: "deny", kind: "reject_once", name: "Deny" },
      ];
      let promptId = null;
      let scenario = "";
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "s-b1",
              modes: {
                currentModeId: "plan",
                availableModes: [{ id: "plan", name: "Plan" }, { id: "default", name: "Default" }],
              },
            },
          });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          const text = msg.params?.prompt?.[0]?.text ?? "";
          log({ event: "prompt", argv, text });
          scenario = text.includes("MID_RUN") ? "mid" : "start";
          if (scenario === "mid") {
            send({
              method: "session/update",
              params: {
                sessionId: "s-b1",
                update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "PICK_AUTO_NOW" } },
              },
            });
            waitFlag(${JSON.stringify(midRefusedFlag)}, () => {
              send({
                method: "session/update",
                params: { sessionId: "s-b1", update: { sessionUpdate: "current_mode_update", currentModeId: "default" } },
              });
              send({
                id: 912,
                method: "session/request_permission",
                params: {
                  sessionId: "s-b1",
                  toolCall: { toolCallId: "shell-after-mid", kind: "execute", rawInput: { CommandLine: "echo mid" } },
                  options: OPTS,
                },
              });
            });
          } else {
            send({
              method: "session/update",
              params: { sessionId: "s-b1", update: { sessionUpdate: "current_mode_update", currentModeId: "default" } },
            });
            // Mirrors real agy: a process launched with --dangerously-skip-permissions executes tools
            // without sending session/request_permission once it leaves plan.
            if (hasSkipFlag) {
              send({ id: promptId, result: { stopReason: "end_turn" } });
              return;
            }
            send({
              id: 911,
              method: "session/request_permission",
              params: {
                sessionId: "s-b1",
                toolCall: { toolCallId: "shell-after-start", kind: "execute", rawInput: { CommandLine: "echo start" } },
                options: OPTS,
              },
            });
          }
        } else if (msg.id === 911 || msg.id === 912) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    // Startup: modes.start = "auto" launches with --dangerously-skip-permissions; session/new reports
    // "plan" -> modeRefused -> relaunches WITHOUT the flag before sending session/prompt -> leaving
    // "plan" to "default" asks permission and shows a card.
    const startAsked: OwnAiAsk[] = [];
    const startSteps: OwnAiProgress[] = [];
    await runAntigravityConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "START_REFUSED",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      progress: (step) => startSteps.push(step),
      own: {
        ask: async (card) => {
          startAsked.push(card);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(startSteps).toContainEqual({ kind: "modeRefused", mode: "auto", reason: "other" });
    expect(startAsked.map((c) => c.step)).toEqual(["shell-after-start"]);
    const startLog = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { event: string; argv: string[] });
    expect(startLog.filter((e) => e.event === "launch").map((e) => e.argv)).toEqual([
      ["acp", "--dangerously-skip-permissions"],
      ["acp"],
    ]);
    expect(startLog.filter((e) => e.event === "prompt").map((e) => e.argv)).toEqual([["acp"]]);

    // Mid-run: pick "auto" while in "plan" -> modeRefused, then current_mode_update to "default" -> card.
    const midAsked: OwnAiAsk[] = [];
    const midSteps: OwnAiProgress[] = [];
    let emitMode: ((m: string) => void) | null = null;
    await runAntigravityConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "MID_RUN",
      session: null,
      kept: async () => {},
      modes: {
        hear: (fn) => {
          emitMode = fn;
          return () => {
            emitMode = null;
          };
        },
      },
      progress: (step) => {
        midSteps.push(step);
        if (step.kind === "said" && step.text.includes("PICK_AUTO_NOW")) emitMode?.("auto");
        if (step.kind === "modeRefused") void writeFile(midRefusedFlag, "1");
      },
      own: {
        ask: async (card) => {
          midAsked.push(card);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(midSteps).toContainEqual({ kind: "modeRefused", mode: "auto", reason: "other" });
    expect(midAsked.map((c) => c.step)).toEqual(["shell-after-mid"]);
  });

  it("hands a queued follow-up after leaving On its own to a fresh Antigravity launch without --dangerously-skip-permissions", async () => {
    const dir = await makeTempDir("incarnamind-agy-queued-");
    const logFile = join(dir, "queued-log.jsonl");
    const turn1Started = join(dir, "turn1-started.flag");
    const releaseTurn1 = join(dir, "release-turn1.flag");
    const waitForFile = async (file: string) => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        if (existsSync(file)) return;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for ${file}`);
    };
    const fakeAgy = await writeFakeCli(
      dir,
      "fake-agy-queued.mjs",
      `
      import { spawn } from "node:child_process";
      import { appendFileSync, existsSync, writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const argv = process.argv.slice(2);
      if (argv.includes("--version")) {
        process.stdout.write("1.5.20\\n");
        process.exit(0);
      }
      const hasSkipFlag = argv.includes("--dangerously-skip-permissions");
      const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");
      log({ event: "launch", argv });
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let mcpChild = null;
      const connectMcp = (servers) => {
        const target = Array.isArray(servers) ? servers.find((s) => s && typeof s.command === "string") : null;
        if (!target || mcpChild) return;
        const env = { ...process.env };
        for (const pair of Array.isArray(target.env) ? target.env : []) {
          if (pair && typeof pair.name === "string" && typeof pair.value === "string") env[pair.name] = pair.value;
        }
        mcpChild = spawn(target.command, Array.isArray(target.args) ? target.args : [], { env, stdio: ["pipe", "pipe", "ignore"] });
        let init = false;
        createInterface({ input: mcpChild.stdout }).on("line", (line) => {
          try {
            const msg = JSON.parse(line);
            if (!init && msg.id === 1 && msg.result) {
              init = true;
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
            }
          } catch {}
        });
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "agy", version: "1.5.20" } } }) + "\\n");
      };
      process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } },
            },
          });
        } else if (msg.method === "session/new" || msg.method === "session/resume") {
          connectMcp(msg.params?.mcpServers);
          send({
            id: msg.id,
            result: {
              sessionId: "agy-q-1",
              modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
            },
          });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          const text = msg.params?.prompt?.[0]?.text ?? "";
          log({ event: "prompt", argv, text });
          if (text.includes("TURN_ONE")) {
            writeFileSync(${JSON.stringify(turn1Started)}, "1");
            const poll = () => {
              if (existsSync(${JSON.stringify(releaseTurn1)})) {
                send({ method: "session/update", params: { sessionId: "agy-q-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "One done." } } } });
                send({ id: promptId, result: { stopReason: "end_turn" } });
                return;
              }
              setTimeout(poll, 15);
            };
            poll();
          } else if (hasSkipFlag) {
            // Mirrors real agy: flagged process skips permission requests.
            send({ method: "session/update", params: { sessionId: "agy-q-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Two skipped ask." } } } });
            send({ id: promptId, result: { stopReason: "end_turn" } });
          } else {
            send({
              id: 951,
              method: "session/request_permission",
              params: {
                sessionId: "agy-q-1",
                toolCall: { toolCallId: "shell-turn-2", kind: "execute", rawInput: { CommandLine: "echo two" } },
                options: [
                  { optionId: "allow", kind: "allow_once", name: "Allow" },
                  { optionId: "deny", kind: "reject_once", name: "Deny" },
                ],
              },
            });
          }
        } else if (msg.id === 951) {
          const opt = msg.result?.outcome?.optionId ?? "none";
          send({ method: "session/update", params: { sessionId: "agy-q-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Two:" + opt } } } });
          send({ id: promptId, result: { stopReason: "end_turn" } });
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
      antigravityCommand: fakeAgy,
      geminiCommand: null,
      gooseCommand: null,
      conversations: join(dir, "convs"),
      acpScratchRoot: dir,
    });
    const { core } = await startAgentsCore(replyingModel(), { ownAi: runner });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "QueuedFolder", description: "" });
      const mind = await core.createMind({ title: "Queued Note", folderId: folder.id });
      const settings = await core.setOwnAiProgram("antigravity", true);
      const pairingId = settings.pairings.find((p) => p.client === "antigravity")?.id ?? "";
      await core.updateAgent(pairingId, { folderIds: [folder.id] });

      // Start turn 1 in "On its own" -> launches with --dangerously-skip-permissions.
      await core.chooseNoteMode(mind.id, null, "auto");
      const first = await core.askInNote({ mindId: mind.id, words: "TURN_ONE" });
      expect(first.kind).toBe("started");
      const convId = first.kind === "started" ? first.conversationId : "";
      await waitForFile(turn1Started);

      // Switch to "Asks first" mid-run, then queue turn 2 into the running request via sendNowInNote
      // BEFORE turn 1 finishes (exercising acpAdapter.ts's in-run queued follow-up path).
      await core.chooseNoteMode(mind.id, convId, "default");
      const second = await core.askInNote({
        mindId: mind.id,
        conversationId: convId,
        words: "TURN_TWO",
      });
      expect(second.kind).toBe("sent");
      const secondTurnId = second.kind === "sent" ? second.turnId : "";

      const waitSecond = new Promise<{ reply: string; sawCard: boolean }>((resolve) => {
        let sawCard = false;
        const answered = new Set<string>();
        const off = core.on("agents.noteTurn", (event) => {
          if (event.conversationId !== convId || event.turnId !== secondTurnId) return;
          for (const q of event.questions ?? []) {
            if (answered.has(q.id)) continue;
            answered.add(q.id);
            sawCard = true;
            const reject = q.options?.find((o) => o.kind === "reject_once");
            void core.answerInNote(
              event.conversationId,
              q.id,
              reject ? `option:${reject.id}` : "deny",
            );
          }
          if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
            off();
            resolve({ reply: event.reply, sawCard });
          }
        });
      });

      await core.sendNowInNote(convId, secondTurnId);
      await writeFile(releaseTurn1, "1");
      const res2 = await waitSecond;
      expect(res2.sawCard).toBe(true);
      expect(res2.reply).toContain("Two:deny");

      const events = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { event: string; argv: string[]; text?: string });
      // Filter out any preflight initialize-only launches (which never receive a prompt).
      const promptEvents = events.filter((e) => e.event === "prompt");
      expect(promptEvents).toHaveLength(2);
      expect(promptEvents[0]?.argv).toEqual(["acp", "--dangerously-skip-permissions"]);
      expect(promptEvents[0]?.text).toContain("TURN_ONE");
      expect(promptEvents[1]?.argv).toEqual(["acp"]);
      expect(promptEvents[1]?.text).toContain("TURN_TWO");
    } finally {
      await writeFile(releaseTurn1, "1").catch(() => undefined);
      await core.close();
    }
  });

  it("re-arms waitForToolsListed on relaunch after a refused startup pick so the second process waits for its late MCP tools/list", async () => {
    const dir = await makeTempDir("incarnamind-agy-rearm-");
    const logFile = join(dir, "rearm-log.jsonl");
    const fakeAgy = await writeFakeCli(
      dir,
      "fake-agy-rearm.mjs",
      `
      import { spawn } from "node:child_process";
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const argv = process.argv.slice(2);
      if (argv.includes("--version")) {
        process.stdout.write("1.5.20\\n");
        process.exit(0);
      }
      const hasSkipFlag = argv.includes("--dangerously-skip-permissions");
      const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ ...entry, at: Date.now(), hasSkipFlag }) + "\\n");
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let mcpChild = null;
      const connectMcp = (servers) => {
        const target = Array.isArray(servers) ? servers.find((s) => s && typeof s.command === "string") : null;
        if (!target || mcpChild) return;
        const env = { ...process.env };
        for (const pair of Array.isArray(target.env) ? target.env : []) {
          if (pair && typeof pair.name === "string" && typeof pair.value === "string") env[pair.name] = pair.value;
        }
        mcpChild = spawn(target.command, Array.isArray(target.args) ? target.args : [], { env, stdio: ["pipe", "pipe", "ignore"] });
        let init = false;
        createInterface({ input: mcpChild.stdout }).on("line", (line) => {
          try {
            const msg = JSON.parse(line);
            if (!init && msg.id === 1 && msg.result) {
              init = true;
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
            } else if (msg.id === 2 && msg.result) {
              log({ event: "tools_listed" });
            }
          } catch {}
        });
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "agy", version: "1.5.20" } } }) + "\\n");
      };
      process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        } else if (msg.method === "session/new") {
          log({ event: "session_new" });
          if (hasSkipFlag) {
            connectMcp(msg.params?.mcpServers);
          } else {
            // Relaunched unflagged process connects IncarnaMind's server 1.5 s late.
            setTimeout(() => connectMcp(msg.params?.mcpServers), 1500);
          }
          send({
            id: msg.id,
            result: {
              sessionId: hasSkipFlag ? "s-1" : "s-2",
              modes: { currentModeId: "plan", availableModes: [{ id: "plan", name: "Plan" }, { id: "default", name: "Default" }] },
            },
          });
        } else if (msg.method === "session/prompt") {
          log({ event: "prompt" });
          send({ method: "session/update", params: { sessionId: "s-2", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "After late tools." } } } });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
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
      antigravityCommand: fakeAgy,
      geminiCommand: null,
      gooseCommand: null,
      conversations: join(dir, "convs"),
      acpScratchRoot: dir,
    });
    const { core } = await startAgentsCore(replyingModel(), { ownAi: runner });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "RearmFolder", description: "" });
      const mind = await core.createMind({ title: "Rearm Note", folderId: folder.id });
      const settings = await core.setOwnAiProgram("antigravity", true);
      const pairingId = settings.pairings.find((p) => p.client === "antigravity")?.id ?? "";
      await core.updateAgent(pairingId, { folderIds: [folder.id] });

      await core.chooseNoteMode(mind.id, null, "auto");
      const done = new Promise<string>((resolve) => {
        const off = core.on("agents.noteTurn", (event) => {
          if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
            off();
            resolve(event.reply);
          }
        });
      });
      const started = await core.askInNote({ mindId: mind.id, words: "Wait for tools." });
      expect(started.kind).toBe("started");
      expect(await done).toContain("After late tools.");

      const entries = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { event: string; at: number; hasSkipFlag: boolean });
      const relaunchNew = entries.find((e) => !e.hasSkipFlag && e.event === "session_new");
      const relaunchListed = entries.find((e) => !e.hasSkipFlag && e.event === "tools_listed");
      const relaunchPrompt = entries.find((e) => !e.hasSkipFlag && e.event === "prompt");
      expect(entries.filter((e) => e.hasSkipFlag && e.event === "prompt")).toHaveLength(0);
      expect(relaunchNew).toBeDefined();
      expect(relaunchListed).toBeDefined();
      expect(relaunchPrompt).toBeDefined();
      expect((relaunchPrompt?.at ?? 0) - (relaunchListed?.at ?? 0)).toBeGreaterThanOrEqual(0);
      expect((relaunchPrompt?.at ?? 0) - (relaunchNew?.at ?? 0)).toBeGreaterThanOrEqual(1400);
    } finally {
      await core.close();
    }
  });

  it("hands a queued follow-up after leaving On its own to a fresh unflagged launch even when the first turn fails or is cancelled by the program", async () => {
    const dir = await makeTempDir("incarnamind-agy-fail-queued-");
    const logFile = join(dir, "fail-queued-log.jsonl");
    const turn1Started = join(dir, "turn1-started.flag");
    const releaseTurn1 = join(dir, "release-turn1.flag");
    const waitForFile = async (file: string) => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        if (existsSync(file)) return;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for ${file}`);
    };
    const fakeAgy = await writeFakeCli(
      dir,
      "fake-agy-fail-queued.mjs",
      `
      import { spawn } from "node:child_process";
      import { appendFileSync, existsSync, writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const argv = process.argv.slice(2);
      if (argv.includes("--version")) {
        process.stdout.write("1.5.20\\n");
        process.exit(0);
      }
      const hasSkipFlag = argv.includes("--dangerously-skip-permissions");
      const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let mcpChild = null;
      const connectMcp = (servers) => {
        const target = Array.isArray(servers) ? servers.find((s) => s && typeof s.command === "string") : null;
        if (!target || mcpChild) return;
        const env = { ...process.env };
        for (const pair of Array.isArray(target.env) ? target.env : []) {
          if (pair && typeof pair.name === "string" && typeof pair.value === "string") env[pair.name] = pair.value;
        }
        mcpChild = spawn(target.command, Array.isArray(target.args) ? target.args : [], { env, stdio: ["pipe", "pipe", "ignore"] });
        let init = false;
        createInterface({ input: mcpChild.stdout }).on("line", (line) => {
          try {
            const msg = JSON.parse(line);
            if (!init && msg.id === 1 && msg.result) {
              init = true;
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
            }
          } catch {}
        });
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "agy", version: "1.5.20" } } }) + "\\n");
      };
      process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } },
            },
          });
        } else if (msg.method === "session/new" || msg.method === "session/resume") {
          connectMcp(msg.params?.mcpServers);
          send({
            id: msg.id,
            result: {
              sessionId: "agy-fq-1",
              modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
            },
          });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          const text = msg.params?.prompt?.[0]?.text ?? "";
          log({ event: "prompt", argv, text });
          if (text.includes("the User's request: FAIL_ONE")) {
            writeFileSync(${JSON.stringify(turn1Started)}, "1");
            const poll = () => {
              if (existsSync(${JSON.stringify(releaseTurn1)})) {
                send({ id: promptId, error: { code: -32603, message: "Upstream error" } });
                return;
              }
              setTimeout(poll, 15);
            };
            poll();
          } else if (hasSkipFlag) {
            send({ id: promptId, result: { stopReason: "end_turn" } });
          } else {
            send({
              id: 961,
              method: "session/request_permission",
              params: {
                sessionId: "agy-fq-1",
                toolCall: { toolCallId: "shell-after-fail", kind: "execute", rawInput: { CommandLine: "echo recovered" } },
                options: [
                  { optionId: "allow", kind: "allow_once", name: "Allow" },
                  { optionId: "deny", kind: "reject_once", name: "Deny" },
                ],
              },
            });
          }
        } else if (msg.id === 961) {
          const opt = msg.result?.outcome?.optionId ?? "none";
          send({ method: "session/update", params: { sessionId: "agy-fq-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Recovered:" + opt } } } });
          send({ id: promptId, result: { stopReason: "end_turn" } });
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
      antigravityCommand: fakeAgy,
      geminiCommand: null,
      gooseCommand: null,
      conversations: join(dir, "convs"),
      acpScratchRoot: dir,
    });
    const { core } = await startAgentsCore(replyingModel(), { ownAi: runner });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "FailQueuedFolder", description: "" });
      const mind = await core.createMind({ title: "Fail Queued Note", folderId: folder.id });
      const settings = await core.setOwnAiProgram("antigravity", true);
      const pairingId = settings.pairings.find((p) => p.client === "antigravity")?.id ?? "";
      await core.updateAgent(pairingId, { folderIds: [folder.id] });

      await core.chooseNoteMode(mind.id, null, "auto");
      const first = await core.askInNote({ mindId: mind.id, words: "FAIL_ONE" });
      expect(first.kind).toBe("started");
      const convId = first.kind === "started" ? first.conversationId : "";
      await waitForFile(turn1Started);

      await core.chooseNoteMode(mind.id, convId, "default");
      const second = await core.askInNote({
        mindId: mind.id,
        conversationId: convId,
        words: "FOLLOW_UP_AFTER_FAIL",
      });
      expect(second.kind).toBe("sent");
      const secondTurnId = second.kind === "sent" ? second.turnId : "";

      const waitSecond = new Promise<{ reply: string; sawCard: boolean }>((resolve) => {
        let sawCard = false;
        const answered = new Set<string>();
        const off = core.on("agents.noteTurn", (event) => {
          if (event.conversationId !== convId || event.turnId !== secondTurnId) return;
          for (const q of event.questions ?? []) {
            if (answered.has(q.id)) continue;
            answered.add(q.id);
            sawCard = true;
            const reject = q.options?.find((o) => o.kind === "reject_once");
            void core.answerInNote(
              event.conversationId,
              q.id,
              reject ? `option:${reject.id}` : "deny",
            );
          }
          if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
            off();
            resolve({ reply: event.reply, sawCard });
          }
        });
      });

      await core.sendNowInNote(convId, secondTurnId);
      await writeFile(releaseTurn1, "1");
      const res2 = await waitSecond;
      expect(res2.sawCard).toBe(true);
      expect(res2.reply).toContain("Recovered:deny");

      const promptEvents = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { event: string; argv: string[]; text?: string })
        .filter((e) => e.event === "prompt");
      expect(promptEvents).toHaveLength(2);
      expect(promptEvents[0]?.argv).toEqual(["acp", "--dangerously-skip-permissions"]);
      expect(promptEvents[1]?.argv).toEqual(["acp"]);
      expect(promptEvents[1]?.text).toContain("FOLLOW_UP_AFTER_FAIL");
    } finally {
      await writeFile(releaseTurn1, "1").catch(() => undefined);
      await core.close();
    }
  });
});

describe("Antigravity warm ACP server pool (#4213)", () => {
  // protects=pooled Antigravity reuses the warm process and loaded session across same-mode turns without session/resume, never reuses a --dangerously-skip-permissions server after switching to Asks first, and surfaces the first ask in Asks first as a permission card (#4213); fails_when=Turn 2 respawns or resumes in same mode, or mode switch reuses the acts process or auto-approves the ask
  it("reuses warm process and session in the same mode, switches to a fresh non-skip process on Asks first, and shows the first ask as a card", async () => {
    const dir = await makeTempDir("incarnamind-agy-warm-");
    const logFile = join(dir, "events.jsonl");
    const cli = await writeFakeCli(
      dir,
      "fake-agy-warm.mjs",
      `
      import { spawn } from "node:child_process";
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("1.5.20"); process.exit(0); }
      const argv = process.argv.slice(2);
      const log = (e) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, argv, cwd: process.cwd(), ...e }) + "\\n");
      log({ event: "spawn" });
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let mcpChild = null;
      const connectMcp = (servers) => {
        const target = Array.isArray(servers) ? servers.find((s) => s && typeof s.command === "string") : null;
        if (!target || mcpChild) return;
        const env = { ...process.env };
        for (const pair of Array.isArray(target.env) ? target.env : []) {
          if (pair && typeof pair.name === "string" && typeof pair.value === "string") env[pair.name] = pair.value;
        }
        mcpChild = spawn(target.command, Array.isArray(target.args) ? target.args : [], { env, stdio: ["pipe", "pipe", "ignore"] });
        log({ event: "mcp-spawn", mcpPid: mcpChild.pid });
        let init = false;
        createInterface({ input: mcpChild.stdout }).on("line", (line) => {
          try {
            const msg = JSON.parse(line);
            if (!init && msg.id === 1 && msg.result) {
              init = true;
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
            }
          } catch {}
        });
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "agy", version: "1.5.20" } } }) + "\\n");
      };
      process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
      let pendingPromptId = null;
      let pendingSessionId = "agy-warm-1";
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          log({ event: "initialize" });
          send({
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" },
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } },
            },
          });
        } else if (msg.method === "session/new") {
          log({ event: "session/new" });
          connectMcp(msg.params?.mcpServers);
          send({ id: msg.id, result: { sessionId: "agy-warm-1", modes: { currentModeId: "default" } } });
        } else if (msg.method === "session/resume") {
          log({ event: "session/resume", sessionId: msg.params.sessionId });
          connectMcp(msg.params?.mcpServers);
          send({ id: msg.id, result: { sessionId: msg.params.sessionId, modes: { currentModeId: "default" } } });
        } else if (msg.method === "session/prompt") {
          pendingPromptId = msg.id;
          pendingSessionId = msg.params.sessionId;
          const text = msg.params.prompt?.[0]?.text ?? "";
          log({ event: "prompt", text: text.slice(-80) });
          if (text.includes("ASK_AFTER_SWITCH")) {
            send({
              id: 701,
              method: "session/request_permission",
              params: {
                sessionId: pendingSessionId,
                toolCall: {
                  toolCallId: "tc-run-1",
                  kind: "execute",
                  title: "Run ls",
                  rawInput: { CommandLine: "ls -la" },
                },
                options: [
                  { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
                  { optionId: "reject-once", kind: "reject_once", name: "Reject once" },
                ],
              },
            });
            return;
          }
          send({
            method: "session/update",
            params: {
              sessionId: pendingSessionId,
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok:" + process.pid } },
            },
          });
          send({ id: pendingPromptId, result: { stopReason: "end_turn" } });
        } else if (msg.id === 701) {
          const outcome = msg.result?.outcome?.optionId ?? msg.result?.outcome?.outcome ?? "unknown";
          send({
            method: "session/update",
            params: {
              sessionId: pendingSessionId,
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "asked:" + outcome } },
            },
          });
          send({ id: pendingPromptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const conversationsDir = join(dir, "conversations");
    await mkdir(conversationsDir, { recursive: true });
    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      antigravityCommand: cli,
      conversations: conversationsDir,
      acpScratchRoot: dir,
    });
    const { core } = await startAgentsCore(replyingModel("ok"), { ownAi: runner });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "WarmFolder", description: "" });
      const mind = await core.createMind({ title: "Warm test", folderId: folder.id });
      const settings = await core.setOwnAiProgram("antigravity", true);
      const pairingId = settings.pairings.find((p) => p.client === "antigravity")?.id ?? "";
      await core.updateAgent(pairingId, { folderIds: [folder.id] });

      const waitTurn = (convId: string, turnId: string) =>
        new Promise<{ reply: string; sawCard: boolean }>((resolve) => {
          let sawCard = false;
          const answered = new Set<string>();
          const off = core.on("agents.noteTurn", (event) => {
            if (event.conversationId !== convId || event.turnId !== turnId) return;
            for (const q of event.questions ?? []) {
              if (answered.has(q.id)) continue;
              answered.add(q.id);
              sawCard = true;
              const reject = q.options?.find((o) => o.kind === "reject_once");
              void core.answerInNote(
                event.conversationId,
                q.id,
                reject ? `option:${reject.id}` : "deny",
              );
            }
            if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
              off();
              resolve({ reply: event.reply, sawCard });
            }
          });
        });

      // Turn 1 in "On its own" ("auto")
      await core.chooseNoteMode(mind.id, null, "auto");
      const t1 = await core.askInNote({
        mindId: mind.id,
        pairingId,
        conversationId: null,
        words: "TURN_1_ACTS",
      });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") return;
      const r1 = await waitTurn(t1.conversationId, t1.turnId);
      expect(r1.reply).toMatch(/^ok:\d+$/);

      // Turn 2 in the same mode ("auto") — must reuse the live PID and loaded session (no session/resume)
      const t2 = await core.askInNote({
        mindId: mind.id,
        pairingId,
        conversationId: t1.conversationId,
        words: "TURN_2_ACTS",
      });
      expect(t2.kind).toBe("started");
      if (t2.kind !== "started") return;
      const r2 = await waitTurn(t2.conversationId, t2.turnId);
      expect(r2.reply).toBe(r1.reply);

      // Switch the Note's mode to "Asks first" ("default") — must spawn a new process without --dangerously-skip-permissions and show a card
      await core.chooseNoteMode(mind.id, t1.conversationId, "default");
      const t3 = await core.askInNote({
        mindId: mind.id,
        pairingId,
        conversationId: t1.conversationId,
        words: "ASK_AFTER_SWITCH",
      });
      expect(t3.kind).toBe("started");
      if (t3.kind !== "started") return;
      const r3 = await waitTurn(t3.conversationId, t3.turnId);
      expect(r3.sawCard).toBe(true);
      expect(r3.reply).toContain("asked:reject-once");

      const events = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              pid: number;
              argv: string[];
              cwd: string;
              event: string;
              mcpPid?: number;
            },
        );
      const convSpawns = events.filter(
        (e) => e.event === "spawn" && !e.argv.includes("--disable-telemetry"),
      );
      expect(convSpawns).toHaveLength(2);
      expect(convSpawns[0]?.argv).toEqual(["acp", "--dangerously-skip-permissions"]);
      expect(convSpawns[1]?.argv).toEqual(["acp"]);
      // Pooled Antigravity must start strictly inside the conversation's own folder (not its parent).
      const expectedConvDir = realpathSync(join(conversationsDir, t1.conversationId));
      expect(realpathSync(convSpawns[0]?.cwd ?? "")).toBe(expectedConvDir);
      expect(realpathSync(convSpawns[1]?.cwd ?? "")).toBe(expectedConvDir);
      // Switching modes must actually kill the mismatched-mode warm process.
      const isPidAlive = (pid: number): boolean => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      await vi.waitFor(() => expect(isPidAlive(convSpawns[0]?.pid ?? -1)).toBe(false), {
        timeout: 3000,
      });
      // Only Turn 3 (after mode switch) resumed; Turn 2 reused the warm loaded session directly.
      const resumes = events.filter((e) => e.event === "session/resume");
      expect(resumes).toHaveLength(1);
      expect(resumes[0]?.pid).toBe(convSpawns[1]?.pid);

      // Continuing the same conversation from a second Note must close the old Note's warm process immediately.
      const mind2 = await core.createMind({ title: "Warm test 2", folderId: folder.id });
      const t4 = await core.askInNote({
        mindId: mind2.id,
        pairingId,
        conversationId: t1.conversationId,
        words: "TURN_4_OTHER_NOTE",
      });
      expect(t4.kind).toBe("started");
      if (t4.kind !== "started") return;
      const r4 = await waitTurn(t4.conversationId, t4.turnId);
      expect(r4.reply).toMatch(/^ok:\d+$/);
      expect(r4.reply).not.toBe(`ok:${convSpawns[1]?.pid}`);
      await vi.waitFor(() => expect(isPidAlive(convSpawns[1]?.pid ?? -1)).toBe(false), {
        timeout: 3000,
      });

      // Killing the MCP child between turns must force a cold restart with a live MCP child.
      const eventsAfterT4 = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as { pid: number; argv: string[]; event: string; mcpPid?: number },
        );
      const t4Pid = Number(r4.reply.slice(3));
      const t4McpPid = eventsAfterT4.find(
        (e) => e.event === "mcp-spawn" && e.pid === t4Pid,
      )?.mcpPid;
      expect(t4McpPid).toBeTypeOf("number");
      if (t4McpPid) process.kill(t4McpPid, "SIGKILL");
      await vi.waitFor(() => expect(isPidAlive(t4McpPid ?? -1)).toBe(false), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 80));
      const t5 = await core.askInNote({
        mindId: mind2.id,
        pairingId,
        conversationId: t1.conversationId,
        words: "TURN_5_AFTER_MCP_DEAD",
      });
      expect(t5.kind).toBe("started");
      if (t5.kind !== "started") return;
      const r5 = await waitTurn(t5.conversationId, t5.turnId);
      expect(r5.reply).toMatch(/^ok:\d+$/);
      expect(r5.reply).not.toBe(r4.reply);
      await vi.waitFor(() => expect(isPidAlive(t4Pid)).toBe(false), { timeout: 3000 });
    } finally {
      await core.close();
    }
  }, 30_000);

  // protects=fresh pooled spawn and new session wait for delayed MCP tools/list, and relaunchWithoutActsFlag closes the warm handle (#4213); fails_when=prompt fires before tools/list or relaunch reuses the flagged warm process
  it("waits for delayed tools/list on fresh spawn and new session, and closes the warm handle on relaunchWithoutActsFlag", async () => {
    const dir = await makeTempDir("incarnamind-agy-rearm-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "events.jsonl");
    const cli = await writeFakeCli(
      dir,
      "fake-agy-rearm.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const argv = process.argv.slice(2);
      const log = (e) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, argv, at: Date.now(), ...e }) + "\\n");
      log({ event: "spawn" });
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let seq = 0;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" },
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } },
            },
          });
        } else if (msg.method === "session/new") {
          seq += 1;
          log({ event: "session/new", seq });
          send({ id: msg.id, result: { sessionId: "s-" + process.pid + "-" + seq, modes: { currentModeId: "default" } } });
        } else if (msg.method === "session/prompt") {
          const text = msg.params.prompt?.[0]?.text ?? "";
          log({ event: "prompt", text, sessionId: msg.params.sessionId });
          send({
            method: "session/update",
            params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done:" + process.pid } } },
          });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const pool = createAcpSharedServerPool({ idleMs: 30_000, stopGraceMs: 300 });
    try {
      const freshCalls: { at: number; fresh: boolean | undefined; doneAt?: number }[] = [];
      const waitTools = async (_signal: AbortSignal, fresh?: boolean) => {
        const entry: { at: number; fresh: boolean | undefined; doneAt?: number } = {
          at: Date.now(),
          fresh,
        };
        freshCalls.push(entry);
        if (fresh) await new Promise((r) => setTimeout(r, 220));
        entry.doneAt = Date.now();
      };

      // Turn 1: fresh spawn in "auto" -> must call waitForToolsListed(..., true) and wait before prompt.
      await pool.run("antigravity", ANTIGRAVITY_ACP_PROGRAM, {
        path: cli,
        version: "1.5.20",
        cwd,
        server: DUMMY_SERVER,
        instructions: "",
        prompt: "T1_FRESH_ACTS",
        session: null,
        kept: async () => undefined,
        own: { ask: async () => "deny" },
        modes: { start: "auto", hear: () => () => {} },
        waitForToolsListed: waitTools,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-rearm",
        conversationKey: "conv-1",
      });

      // Turn 2: new session (different conversationKey, session: null) on the same warm process -> must STILL re-arm waitForToolsListed(..., true)!
      await pool.run("antigravity", ANTIGRAVITY_ACP_PROGRAM, {
        path: cli,
        version: "1.5.20",
        cwd,
        server: DUMMY_SERVER,
        instructions: "",
        prompt: "T2_NEW_SESSION_WARM",
        session: null,
        kept: async () => undefined,
        own: { ask: async () => "deny" },
        modes: { start: "auto", hear: () => () => {} },
        waitForToolsListed: waitTools,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-rearm",
        conversationKey: "conv-2",
      });

      // Turn 3: mode switch to "default" (fresh unflagged spawn) -> must re-arm waitForToolsListed(..., true)!
      await pool.run("antigravity", ANTIGRAVITY_ACP_PROGRAM, {
        path: cli,
        version: "1.5.20",
        cwd,
        server: DUMMY_SERVER,
        instructions: "",
        prompt: "T3_FRESH_ASK",
        session: null,
        kept: async () => undefined,
        own: { ask: async () => "deny" },
        modes: { start: "default", hear: () => () => {} },
        waitForToolsListed: waitTools,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-rearm",
        conversationKey: "conv-1",
      });

      expect(freshCalls.map((c) => c.fresh)).toEqual([true, true, true]);
      const evs = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              pid: number;
              argv: string[];
              at: number;
              event: string;
              text?: string;
            },
        );
      const prompts = evs.filter((e) => e.event === "prompt");
      expect(prompts).toHaveLength(3);
      for (let i = 0; i < 3; i += 1) {
        expect(prompts[i]?.at).toBeGreaterThanOrEqual(freshCalls[i]?.doneAt ?? 0);
      }

      // Relaunch without --dangerously-skip-permissions when a warm flagged process rejects the flag.
      const rejectLog = join(dir, "reject.jsonl");
      const rejectCli = await writeFakeCli(
        dir,
        "fake-agy-reject-flag.mjs",
        `
        import { appendFileSync } from "node:fs";
        import { createInterface } from "node:readline";
        const argv = process.argv.slice(2);
        appendFileSync(${JSON.stringify(rejectLog)}, JSON.stringify({ pid: process.pid, argv }) + "\\n");
        const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
        createInterface({ input: process.stdin }).on("line", (line) => {
          if (!line.trim()) return;
          const msg = JSON.parse(line);
          if (msg.method === "initialize") {
            send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" }, agentCapabilities: { loadSession: true } } });
          } else if (msg.method === "session/new") {
            const flagged = argv.includes("--dangerously-skip-permissions");
            send({
              id: msg.id,
              result: {
                sessionId: flagged ? "flagged-plan-1" : "unflagged-1",
                modes: {
                  currentModeId: flagged ? "plan" : "default",
                  availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }],
                },
              },
            });
          } else if (msg.method === "session/set_mode") {
            send({ id: msg.id, error: { code: -32602, message: "mode locked to plan" } });
          } else if (msg.method === "session/prompt") {
            send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "relaunch-ok" } } } });
            send({ id: msg.id, result: { stopReason: "end_turn" } });
          }
        });
        `,
      );
      const relaunched = await pool.run("antigravity", ANTIGRAVITY_ACP_PROGRAM, {
        path: rejectCli,
        version: "1.5.20",
        cwd,
        server: DUMMY_SERVER,
        instructions: "",
        prompt: "RELAUNCH_TEST",
        session: null,
        kept: async () => undefined,
        own: { ask: async () => "deny" },
        modes: { start: "auto", hear: () => () => {} },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-relaunch",
        conversationKey: "conv-relaunch",
      });
      expect(relaunched).toMatchObject({ kind: "finished", reply: "relaunch-ok" });
      const launches = (await readFile(rejectLog, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { pid: number; argv: string[] });
      expect(launches.map((l) => l.argv)).toEqual([
        ["acp", "--dangerously-skip-permissions"],
        ["acp"],
      ]);
      expect(launches[1]?.pid).not.toBe(launches[0]?.pid);
    } finally {
      await pool.close();
    }
  }, 30_000);

  // protects=a warm lease still fails fast with tools-unavailable when MCP tools/list errors (#4213); fails_when=warm lease omits onToolsUnavailable and hangs until timeout
  it("fails fast with tools-unavailable on a warm Antigravity lease when MCP tools/list errors", async () => {
    const dir = await makeTempDir("incarnamind-agy-tools-err-");
    const promptLog = join(dir, "prompts.jsonl");
    const cli = await writeFakeCli(
      dir,
      "fake-agy-tools-err.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { spawn } from "node:child_process";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("1.5.20"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let mcpChild = null;
      const connectMcp = (servers) => {
        const target = Array.isArray(servers) ? servers.find((s) => s && typeof s.command === "string") : null;
        if (!target || mcpChild) return;
        const env = { ...process.env };
        for (const pair of Array.isArray(target.env) ? target.env : []) {
          if (pair && typeof pair.name === "string" && typeof pair.value === "string") env[pair.name] = pair.value;
        }
        mcpChild = spawn(target.command, Array.isArray(target.args) ? target.args : [], { env, stdio: ["pipe", "pipe", "ignore"] });
        let init = false;
        createInterface({ input: mcpChild.stdout }).on("line", (line) => {
          try {
            const msg = JSON.parse(line);
            if (!init && msg.id === 1 && msg.result) {
              init = true;
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
              // Invalid cursor forces an MCP -32602 error response to tools/list.
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: { cursor: 123 } }) + "\\n");
            }
          } catch {}
        });
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "agy", version: "1.5.20" } } }) + "\\n");
      };
      process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" }, agentCapabilities: { loadSession: true } } });
        } else if (msg.method === "session/new") {
          connectMcp(msg.params?.mcpServers);
          send({ id: msg.id, result: { sessionId: "agy-err-1", modes: { currentModeId: "default" } } });
        } else if (msg.method === "session/prompt") {
          appendFileSync(${JSON.stringify(promptLog)}, JSON.stringify(msg) + "\\n");
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );
    const conversationsDir = join(dir, "conversations");
    await mkdir(conversationsDir, { recursive: true });
    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      antigravityCommand: cli,
      conversations: conversationsDir,
      acpScratchRoot: dir,
      // Exceeds the test timeout so omitting onToolsUnavailable would wait out acpToolsReadyMs and time out.
      acpToolsReadyMs: 60_000,
    });
    const { core } = await startAgentsCore(replyingModel("ok"), { ownAi: runner });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "ErrFolder", description: "" });
      const mind = await core.createMind({ title: "Err test", folderId: folder.id });
      const settings = await core.setOwnAiProgram("antigravity", true);
      const pairingId = settings.pairings.find((p) => p.client === "antigravity")?.id ?? "";
      await core.updateAgent(pairingId, { folderIds: [folder.id] });
      const t1 = await core.askInNote({
        mindId: mind.id,
        pairingId,
        conversationId: null,
        words: "Trigger tools error",
      });
      expect(t1.kind).toBe("started");
      if (t1.kind !== "started") return;
      const ended = await new Promise<{ state: string; problem: string | null }>((resolve) => {
        const off = core.on("agents.noteTurn", (event) => {
          if (event.turnId !== t1.turnId) return;
          if (event.state === "failed" || event.state === "landed" || event.state === "stopped") {
            off();
            resolve({ state: event.state, problem: event.problem });
          }
        });
      });
      expect(ended.state).toBe("failed");
      expect(ended.problem).toBe("tools-unavailable");
      expect(await readFile(promptLog, "utf8").catch(() => "")).toBe("");
    } finally {
      await core.close();
    }
  }, 15_000);

  // protects=stopping an active pooled Antigravity turn keeps a cleanly cancelled server warm and retires an unresponsive one after stopGraceMs (#4213); fails_when=a hung server stays pooled or a clean cancel drops the warm server unexpectedly
  it("handles Stop mid-turn on a flagged pooled Antigravity server: keeps a graceful cancel warm and retires an unresponsive one", async () => {
    const dir = await makeTempDir("incarnamind-agy-stop-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const argvLog = join(dir, "stop-argv.jsonl");
    const cli = await writeFakeCli(
      dir,
      "fake-agy-stop.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)) + "\\n");
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let pendingPromptId = null;
      let ignoreCancel = false;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" },
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
            },
          });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "agy-stop-1", modes: { currentModeId: "default" } } });
        } else if (msg.method === "session/prompt") {
          pendingPromptId = msg.id;
          ignoreCancel = (msg.params.prompt?.[0]?.text ?? "").includes("HANG");
          send({
            method: "session/update",
            params: { sessionId: "agy-stop-1", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } } },
          });
        } else if (msg.method === "session/cancel") {
          if (!ignoreCancel && pendingPromptId !== null) {
            const id = pendingPromptId;
            pendingPromptId = null;
            send({ id, result: { stopReason: "cancelled" } });
          }
        }
      });
      `,
    );
    const pool = createAcpSharedServerPool({ idleMs: 30_000, stopGraceMs: 300 });
    try {
      // 1. Graceful session/cancel keeps the flagged warm process alive for the next turn.
      const prompt1 = Promise.withResolvers<void>();
      const stop1 = new AbortController();
      const run1 = pool.run("antigravity", ANTIGRAVITY_ACP_PROGRAM, {
        path: cli,
        version: "1.5.20",
        cwd,
        server: DUMMY_SERVER,
        instructions: "Be brief.",
        prompt: "CANCEL_CLEANLY",
        session: null,
        kept: async () => undefined,
        own: { ask: async () => "deny" },
        modes: { start: "auto", hear: () => () => {} },
        progress: (step) => {
          if (step.kind === "thinking") prompt1.resolve();
        },
        signal: stop1.signal,
        stopSignal: stop1.signal,
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-stop",
        conversationKey: "conv-stop",
      });
      await prompt1.promise;
      stop1.abort(new Error("user stopped"));
      await expect(run1).rejects.toThrow();
      expect(pool.size("antigravity")).toBe(1);
      expect(pool.hasWarmLease("antigravity", "lease-stop")).toBe(true);

      // 2. Unresponsive session/cancel retires the pooled process after stopGraceMs.
      const prompt2 = Promise.withResolvers<void>();
      const stop2 = new AbortController();
      const run2 = pool.run("antigravity", ANTIGRAVITY_ACP_PROGRAM, {
        path: cli,
        version: "1.5.20",
        cwd,
        server: DUMMY_SERVER,
        instructions: "Be brief.",
        prompt: "HANG_ON_CANCEL",
        session: "agy-stop-1",
        kept: async () => undefined,
        own: { ask: async () => "deny" },
        modes: { start: "auto", hear: () => () => {} },
        progress: (step) => {
          if (step.kind === "thinking") prompt2.resolve();
        },
        signal: stop2.signal,
        stopSignal: stop2.signal,
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-stop",
        conversationKey: "conv-stop",
      });
      await prompt2.promise;
      stop2.abort(new Error("user stopped"));
      await expect(run2).rejects.toThrow();
      expect(pool.size("antigravity")).toBe(0);
      expect(pool.hasWarmLease("antigravity", "lease-stop")).toBe(false);

      const spawns = (await readFile(argvLog, "utf8"))
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as string[]);
      expect(spawns).toEqual([["acp", "--dangerously-skip-permissions"]]);
    } finally {
      await pool.close();
    }
  }, 30_000);

  // protects=launching Antigravity through a symlinked conversation folder resolves cwd with realpath before spawn and session/new so Antigravity sees one canonical workspace root (#4253 item 4); fails_when=Antigravity receives the symlink path in session/new while its process cwd is the real path
  it("canonicalizes a symlinked conversation cwd with realpath on both direct and pooled Antigravity launches (#4253)", async () => {
    const dir = await makeTempDir("incarnamind-agy-symlink-");
    const realConvDir = join(dir, "real-conv");
    const linkConvDir = join(dir, "link-conv");
    await mkdir(realConvDir, { recursive: true });
    await symlink(realConvDir, linkConvDir, process.platform === "win32" ? "junction" : "dir");
    const canonical = realpathSync(realConvDir);
    expect(linkConvDir).not.toBe(canonical);

    const cwdLog = join(dir, "cwds.jsonl");
    const cli = await writeFakeCli(
      dir,
      "fake-agy-cwd.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("1.5.20"); process.exit(0); }
      const log = (entry) => appendFileSync(${JSON.stringify(cwdLog)}, JSON.stringify(entry) + "\\n");
      log({ kind: "spawn", processCwd: process.cwd() });
      const rl = createInterface({ input: process.stdin });
      let seq = 0;
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
        if (msg.method === "initialize") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "Antigravity ACP Server", version: "1.5.20" },
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } },
            },
          });
        } else if (msg.method === "session/new") {
          log({ kind: "session/new", cwd: msg.params?.cwd, processCwd: process.cwd() });
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { sessionId: "agy-sym-" + (++seq), modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] } },
          });
        } else if (msg.method === "session/prompt") {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } },
          });
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    // 1. Direct non-pooled launch
    const direct = await runAntigravityConversation({
      path: cli,
      version: "1.5.20",
      cwd: linkConvDir,
      server: DUMMY_SERVER,
      instructions: "Be brief.",
      prompt: "Hello direct",
      session: null,
      kept: async () => undefined,
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(direct).toEqual({ kind: "finished", reply: "ok" });

    // 2. Pooled prewarm + turn 1 + turn 2 (warm reuse)
    const pool = createAcpSharedServerPool({ idleMs: 60_000 });
    try {
      const prewarmed = await pool.prewarm({
        client: "antigravity",
        path: cli,
        cwd: linkConvDir,
        server: DUMMY_SERVER,
        leaseKey: "lease-sym",
        conversationKey: "conv-sym",
        instructions: "Be brief.",
        version: "1.5.20",
      });
      expect(prewarmed).toEqual({ kind: "ready", version: "1.5.20" });
      let keptId = "";
      const pooled1 = await pool.run("antigravity", ANTIGRAVITY_ACP_PROGRAM, {
        path: cli,
        version: "1.5.20",
        cwd: linkConvDir,
        server: DUMMY_SERVER,
        instructions: "Be brief.",
        prompt: "Hello pooled 1",
        session: null,
        kept: async (id) => {
          keptId = id;
        },
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-sym",
        conversationKey: "conv-sym",
      });
      expect(pooled1).toEqual({ kind: "finished", reply: "ok" });
      const pooled2 = await pool.run("antigravity", ANTIGRAVITY_ACP_PROGRAM, {
        path: cli,
        version: "1.5.20",
        cwd: linkConvDir,
        server: DUMMY_SERVER,
        instructions: "Be brief.",
        prompt: "Hello pooled 2",
        session: keptId,
        kept: async () => undefined,
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-sym",
        conversationKey: "conv-sym",
      });
      expect(pooled2).toEqual({ kind: "finished", reply: "ok" });
    } finally {
      await pool.close();
    }

    const entries = (await readFile(cwdLog, "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { kind: string; cwd?: string; processCwd: string });
    const spawns = entries.filter((e) => e.kind === "spawn");
    const sessionNews = entries.filter((e) => e.kind === "session/new");
    expect(spawns).toHaveLength(2);
    expect(sessionNews).toHaveLength(2);
    for (const s of spawns) expect(s.processCwd).toBe(canonical);
    for (const sn of sessionNews) {
      expect(sn.cwd).toBe(canonical);
      expect(sn.cwd).toBe(sn.processCwd);
    }
  }, 30_000);

  // protects=recorded Antigravity 1.6.1 read_file ACP frames (tool_call in_progress + tool_call_update completed/failed with rawInput.path and no locations) and run_command frames flow through createOwnAi + core into accurate whole, partial, failed, unrecognised, and command reading coverage (#4883); fails_when=Antigravity ACP read_file outputs lose their first line or misreport whole/partial/unknown coverage
  it("reports Document read coverage from recorded Antigravity 1.6.1 read_file and run_command ACP frames", async () => {
    await buildAgentShim();
    const dir = await makeTempDir("incarnamind-agy-readcov-");
    const planFile = join(dir, "plan.json");
    const cli = await writeFakeCli(
      dir,
      "fake-agy-readcov.mjs",
      `
      import { spawn } from "node:child_process";
      import { readFileSync } from "node:fs";
      import { join } from "node:path";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("1.6.1"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let cwd = process.cwd();
      let mcpChild = null;
      const connectMcp = (servers) => {
        const target = Array.isArray(servers) ? servers.find((s) => s && typeof s.command === "string") : null;
        if (!target || mcpChild) return;
        const env = { ...process.env };
        for (const pair of Array.isArray(target.env) ? target.env : []) {
          if (pair && typeof pair.name === "string" && typeof pair.value === "string") env[pair.name] = pair.value;
        }
        mcpChild = spawn(target.command, Array.isArray(target.args) ? target.args : [], { env, stdio: ["pipe", "pipe", "ignore"] });
        let init = false;
        createInterface({ input: mcpChild.stdout }).on("line", (line) => {
          try {
            const msg = JSON.parse(line);
            if (!init && msg.id === 1 && msg.result) {
              init = true;
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
              mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
            }
          } catch {}
        });
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "agy", version: "1.6.1" } } }) + "\\n");
      };
      process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "Antigravity ACP Server", version: "1.6.1" },
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } },
            },
          });
        } else if (msg.method === "session/new") {
          cwd = msg.params?.cwd ?? cwd;
          connectMcp(msg.params?.mcpServers);
          send({
            id: msg.id,
            result: {
              sessionId: "agy-readcov-1",
              modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
            },
          });
        } else if (msg.method === "session/set_mode") {
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          const plan = JSON.parse(readFileSync(${JSON.stringify(planFile)}, "utf8"));
          for (const step of plan.steps) {
            if (step.kind === "read_file") {
              const abs = join(cwd, step.relPath);
              // Recorded agy 1.6.1 read_file frames: tool_call in_progress + tool_call_update completed/failed,
              // rawInput.path holds the absolute path and no locations field is sent.
              send({
                method: "session/update",
                params: {
                  sessionId: "agy-readcov-1",
                  update: {
                    sessionUpdate: "tool_call",
                    toolCallId: step.id,
                    name: "read_file",
                    kind: "read",
                    status: "in_progress",
                    title: "File " + step.relPath,
                    rawInput: { path: abs },
                  },
                },
              });
              send({
                method: "session/update",
                params: {
                  sessionId: "agy-readcov-1",
                  update: {
                    sessionUpdate: "tool_call_update",
                    toolCallId: step.id,
                    name: "read_file",
                    kind: "read",
                    status: step.status ?? "completed",
                    title: "File " + step.relPath,
                    rawInput: { path: abs },
                    content: step.text !== undefined
                      ? [{ type: "content", content: { type: "text", text: step.text } }]
                      : [],
                  },
                },
              });
            } else if (step.kind === "run_command") {
              send({
                method: "session/update",
                params: {
                  sessionId: "agy-readcov-1",
                  update: {
                    sessionUpdate: "tool_call",
                    toolCallId: step.id,
                    name: "run_command",
                    kind: "execute",
                    status: "in_progress",
                    title: step.command,
                    rawInput: { CommandLine: step.command, WaitMsBeforeAsync: 5000 },
                  },
                },
              });
              send({
                method: "session/update",
                params: {
                  sessionId: "agy-readcov-1",
                  update: {
                    sessionUpdate: "tool_call_update",
                    toolCallId: step.id,
                    name: "run_command",
                    kind: "execute",
                    status: "completed",
                    title: step.command,
                    rawInput: { CommandLine: step.command, WaitMsBeforeAsync: 5000 },
                    content: [{ type: "content", content: { type: "text", text: step.output ?? "" } }],
                  },
                },
              });
            }
          }
          send({
            method: "session/update",
            params: {
              sessionId: "agy-readcov-1",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } },
            },
          });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const dataDir = await createTempDataFolder();
    const conversationsDir = join(dataDir, "conversations");
    const ownAi = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      antigravityCommand: cli,
      conversations: conversationsDir,
      acpScratchRoot: dataDir,
    });
    const store = createConversationFilesStore({
      folderOf: (key) =>
        ownAi.folder ? ownAi.folder(key) : Promise.resolve(join(conversationsDir, key)),
      conversationsRoot: () => conversationsDir,
      stateFile: join(dataDir, "conversation-files-dirs.json"),
    });
    const core = startCore(dataDir, {
      agents: await agentsAdapter(dataDir),
      createChatModel: scriptedModels(checkingModel({}, [])).createChatModel,
      ownAi,
      conversationFilesStore: store,
    });
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));

    const waitEnded = (turnId: string) =>
      new Promise<NoteTurnEvent>((resolve, reject) => {
        const done = () =>
          events.find(
            (e) =>
              e.turnId === turnId &&
              (e.state === "landed" || e.state === "failed" || e.state === "stopped"),
          );
        const already = done();
        if (already) return resolve(already);
        const timer = setTimeout(() => {
          off();
          reject(new Error(`Turn ${turnId} did not end`));
        }, 20_000);
        const off = core.on("agents.noteTurn", (e) => {
          if (
            e.turnId === turnId &&
            (e.state === "landed" || e.state === "failed" || e.state === "stopped")
          ) {
            clearTimeout(timer);
            off();
            resolve(e);
          }
        });
      });

    try {
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Antigravity",
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const sources = await createSourceFolder();
      const longBody = Array.from({ length: 1198 }, (_, i) => `Row ${i + 1}: 12`).join("\n");
      const wideBody = Array.from(
        { length: 397 },
        (_, i) => `Line ${String(i + 1).padStart(3, "0")}: ${"cargo-report-".repeat(9)}`,
      ).join("\n");
      const [alpha, beta] = await addAndProcess(core, [
        await writeSourceFile(sources, "Alpha.md", longBody),
        await writeSourceFile(sources, "Beta.md", wideBody),
      ]);
      if (!alpha || !beta) throw new Error("Expected Alpha and Beta Documents");
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      await core.assignDocumentGroup(alpha.id, folder.id);
      await core.assignDocumentGroup(beta.id, folder.id);
      const mind = await core.createMind({ title: "Harbour Note", folderId: folder.id });

      const runTurn = async (steps: Record<string, unknown>[]) => {
        await writeFile(planFile, JSON.stringify({ steps }));
        const started = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: null,
          words: "Read Documents.",
        });
        expect(started.kind).toBe("started");
        if (started.kind !== "started") throw new Error("Expected started");
        const ended = await waitEnded(started.turnId);
        expect(ended.state).toBe("landed");
        return ended;
      };

      // Seed one turn so we can read the exact laid-out line counts and byte size from disk.
      const seed = await runTurn([]);
      const convDir = join(conversationsDir, seed.conversationId);
      const idx = await readFile(join(convDir, CONVERSATION_INDEX_REL), "utf8");
      const rels = [...idx.matchAll(/^- (library\/[^\s|]+)/gm)].map((m) => m[1] ?? "");
      const alphaRel = rels.find((r) => r.includes("Alpha")) ?? "";
      const betaRel = rels.find((r) => r.includes("Beta")) ?? "";
      const alphaText = await readFile(join(convDir, alphaRel), "utf8");
      const betaText = await readFile(join(convDir, betaRel), "utf8");
      const alphaLines = alphaText.endsWith("\n")
        ? alphaText.split("\n").length - 1
        : alphaText.split("\n").length;
      const betaLines = betaText.endsWith("\n")
        ? betaText.split("\n").length - 1
        : betaText.split("\n").length;
      const betaBytes = Buffer.byteLength(betaText, "utf8");
      expect(alphaLines).toBeGreaterThanOrEqual(1199);
      expect(betaBytes).toBeGreaterThan(46080);

      // 1. Both files read whole via recorded 1.6.1 read_file frames -> 2 of 2 read.
      const wholeEnd = await runTurn([
        {
          kind: "read_file",
          id: "rf-idx",
          relPath: CONVERSATION_INDEX_REL,
          text: "Showing lines 1-16 of 16\nIncarnaMind Library index",
        },
        {
          kind: "read_file",
          id: "rf-a",
          relPath: alphaRel,
          text: `Showing lines 1-${alphaLines} of ${alphaLines}\n[Section 1]\nRow 1: 12`,
        },
        {
          kind: "read_file",
          id: "rf-b",
          relPath: betaRel,
          text: `Showing lines 1-${betaLines} of ${betaLines}\n[Section 1]\nLine 001`,
        },
      ]);
      expect(wholeEnd.reading).toMatchObject({ kind: "scope", total: 2, read: 2, partial: 0 });

      // 2. Partial by lines (1-800) + partial by bytes (0-46080) -> both partial; reading the rest completes both.
      const partialEnd = await runTurn([
        {
          kind: "read_file",
          id: "rf-a1",
          relPath: alphaRel,
          text: `Showing lines 1-800 of ${alphaLines}\n...`,
        },
        {
          kind: "read_file",
          id: "rf-b1",
          relPath: betaRel,
          text: `Partial read (lines 1-${betaLines} of ${betaLines}). Showing bytes 0-46080 of ${betaBytes} in this line range, truncated at 46080 bytes.\n...`,
        },
      ]);
      expect(partialEnd.reading).toMatchObject({ kind: "scope", total: 2, read: 0, partial: 2 });

      const completedPartsEnd = await runTurn([
        {
          kind: "read_file",
          id: "rf-a2",
          relPath: alphaRel,
          text: `Showing lines 801-${alphaLines} of ${alphaLines}\n...`,
        },
        {
          kind: "read_file",
          id: "rf-a1",
          relPath: alphaRel,
          text: `Showing lines 1-800 of ${alphaLines}\n...`,
        },
        {
          kind: "read_file",
          id: "rf-b2",
          relPath: betaRel,
          text: `Partial read (lines 1-${betaLines} of ${betaLines}). Showing bytes 46080-${betaBytes} of ${betaBytes} in this line range.\n...`,
        },
        {
          kind: "read_file",
          id: "rf-b1",
          relPath: betaRel,
          text: `Partial read (lines 1-${betaLines} of ${betaLines}). Showing bytes 0-46080 of ${betaBytes} in this line range, truncated.\n...`,
        },
      ]);
      expect(completedPartsEnd.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 2,
        partial: 0,
      });

      // 3. Failed read counts for nothing; valid whole read on Alpha still counts.
      const failEnd = await runTurn([
        {
          kind: "read_file",
          id: "rf-ok",
          relPath: alphaRel,
          text: `Showing lines 1-${alphaLines} of ${alphaLines}\n...`,
        },
        {
          kind: "read_file",
          id: "rf-err",
          relPath: betaRel,
          status: "failed",
          text: "Error reading file",
        },
      ]);
      expect(failEnd.reading).toMatchObject({ kind: "scope", total: 2, read: 1, untouched: 1 });

      // 4. Unrecognised first line -> unknown, never read.
      const unrecEnd = await runTurn([
        {
          kind: "read_file",
          id: "rf-bad",
          relPath: alphaRel,
          text: "Unknown format header\nbody",
        },
      ]);
      expect(unrecEnd.reading?.kind).toBe("unknown");

      // 5. Look by run_command (grep) -> unknown, matching other programs today.
      const cmdEnd = await runTurn([
        {
          kind: "read_file",
          id: "rf-a-cmd",
          relPath: alphaRel,
          text: `Showing lines 1-${alphaLines} of ${alphaLines}\n...`,
        },
        {
          kind: "run_command",
          id: "cmd-grep",
          command: `grep -n cargo ${betaRel}`,
          output: "1:cargo-report",
        },
      ]);
      expect(cmdEnd.reading?.kind).toBe("unknown");
    } finally {
      await core.close();
    }
  }, 60_000);
});

describe("Real installed Antigravity CLI wire test (initialize only, no model call)", () => {
  it("answers ACP v1 initialize in a temporary home when agy is installed, skipped otherwise", async (ctx) => {
    const resolved = await findAntigravity("agy");
    if (!resolved) {
      ctx.skip();
      return;
    }
    expect(isAbsolute(resolved)).toBe(true);
    const scratch = await makeTempDir("incarnamind-agy-real-wire-");
    const version = await antigravityVersion(resolved, AbortSignal.timeout(10_000));
    expect(version.kind).toBe("ok");
    expect(
      await probeAntigravityAcp(resolved, AbortSignal.timeout(15_000), undefined, scratch),
    ).toBe(true);
  }, 30_000);
});

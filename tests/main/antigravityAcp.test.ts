import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import {
  AGENT_CLIENT_DEFINITIONS,
  isCommandInstalled,
  isInstalled,
} from "../../src/core/agents/clients";
import type { AgentLaunch, NoteAnswer } from "../../src/core/api";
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
    if (dir) await rm(dir, { recursive: true, force: true });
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
      cwd,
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
      import { writeFileSync } from "node:fs";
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
          writeFileSync(${JSON.stringify(cancelledFlag)}, "cancelled");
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
    expect(existsSync(cancelledFlag)).toBe(true);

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
      expect(translate(lang, "agents.connect.background.antigravity")).toContain("Antigravity");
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

    // Real Antigravity 1.5.20 ask options: allow_once "Allow" + reject_once "Deny".
    const agyOptions = [
      { optionId: "allow", kind: "allow_once", name: "Allow" },
      { optionId: "deny", kind: "reject_once", name: "Deny" },
    ];
    const cli = await writeFakeCli(
      dir,
      "fake-agy-modes.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");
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
          askNoAllowOnce(804);
        } else if (msg.id === 804) {
          log({ id: 804, result: msg.result });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        } else if (msg.id === 811) {
          log({ id: 811, result: msg.result });
          send({ method: "session/update", params: { sessionId: "agy-m-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "NOW_ACTS" } } } });
          setTimeout(() => askShell(812, "shell-a2"), 60);
        } else if (msg.id === 812) {
          log({ id: 812, result: msg.result });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        } else if (msg.id === 821) {
          log({ id: 821, result: msg.result });
          send({ method: "session/update", params: { sessionId: "agy-m-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "NOW_ASK" } } } });
          setTimeout(() => askShell(822, "shell-b2"), 60);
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
    expect(askedActs.map((c) => c.step)).toEqual(["interaction_42"]);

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
        if (e.kind === "mode") modesToAsk.push(e.mode);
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

  it("refuses On its own in plan mode and keeps showing cards if Antigravity later leaves plan on its own (startup and mid-run)", async () => {
    const dir = await makeTempDir("incarnamind-agy-b1-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const cli = await writeFakeCli(
      dir,
      "fake-agy-b1.mjs",
      `
      import { createInterface } from "node:readline";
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
          scenario = text.includes("MID_RUN") ? "mid" : "start";
          if (scenario === "mid") {
            send({
              method: "session/update",
              params: {
                sessionId: "s-b1",
                update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "PICK_AUTO_NOW" } },
              },
            });
            setTimeout(() => {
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
            }, 60);
          } else {
            send({
              method: "session/update",
              params: { sessionId: "s-b1", update: { sessionUpdate: "current_mode_update", currentModeId: "default" } },
            });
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

    // Startup: modes.start = "auto" while session/new reports "plan" -> modeRefused,
    // then current_mode_update to "default" -> shell ask still gets a card.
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

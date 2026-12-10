/**
 * Tests for "Another program…" (user-configured ACP v1 command-line AI; #4049, ADR-0022,
 * ADR-0026, ADR-0034):
 * - shell-free command splitting (`splitCommand`) with quotes, spaces, and shell-operator rejection
 * - ACP `initialize` probing (ready, wrong protocol, no-session-server, non-ACP, missing, invalid)
 * - Note conversation execution over scripted ACP binary (server per session, asks, Stop, models,
 *   no sealed Check, purge)
 * - core persistence in device settings and hydration across restarts
 */
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiAsk } from "../../src/core/adapters";
import {
  isNoteConversationClient,
  isSealedCheckClient,
} from "../../src/core/agents/clientDefinitions";
import {
  applyCustomAcpCommand,
  sanitizeCustomProgramName,
} from "../../src/core/agents/customAcpCore";
import type { AgentLaunch } from "../../src/core/api";
import { CUSTOM_ACP_SESSIONS } from "../../src/main/conversationsFolder";
import {
  CUSTOM_ACP_NOTE_SERVER,
  classifyCustomAcpError,
  probeCustomAcp,
  runCustomAcpConversation,
} from "../../src/main/customAcp";
import { createOwnAi } from "../../src/main/ownAi";
import { failureProblemText } from "../../src/renderer/src/components/noteAsk/noteAskProblemText";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";
import { HOSTED_RUN_ENV, NOTE_SESSION_SERVER } from "../../src/shared/agentSocket";
import { translate } from "../../src/shared/i18n";
import { splitCommand } from "../../src/shared/splitCommand";
import { startAgentsCore } from "../helpers/agents";
import { startCore } from "../helpers/core";
import { replyingModel } from "../helpers/models";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "incarnamind-custom-acp-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const FAKE_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", "process.exit(0)"],
  env: { INCARNAMIND_AGENT_TOKEN: "tok-custom-acp-test" },
};

async function writeFakeProgram(dir: string, filename: string, body: string): Promise<string> {
  const file = join(dir, filename);
  await writeFile(file, `#!/usr/bin/env node\n${body}\n`, "utf8");
  await chmod(file, 0o755);
  return file;
}

function makeFakeAcpScript(
  options: {
    protocolVersion?: number | string | null;
    mcpCapabilities?: unknown;
    nonAcp?: boolean;
    agentName?: string;
    agentVersion?: string;
    askShell?: boolean;
    hangUntilCancel?: boolean;
    logFile?: string;
  } = {},
): string {
  return `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logFile = ${JSON.stringify(options.logFile ?? "")};
const log = (entry) => {
  if (logFile) appendFileSync(logFile, JSON.stringify(entry) + "\\n");
};

if (${JSON.stringify(Boolean(options.nonAcp))}) {
  process.stdout.write("hello world\\n");
  process.exit(0);
}

log({ event: "spawn", argv: process.argv.slice(2), hostedRun: process.env.INCARNAMIND_HOSTED_RUN ?? null });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
let nextId = 50;
const pending = new Map();
const askClient = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });

let activePromptId = null;
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined && pending.has(msg.id)) {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
    return;
  }
  if (msg.method === "initialize") {
    const caps = {};
    const mcpCaps = ${JSON.stringify(options.mcpCapabilities === undefined ? null : options.mcpCapabilities)};
    if (mcpCaps !== null) caps.mcpCapabilities = mcpCaps;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: ${JSON.stringify(options.protocolVersion === undefined ? 1 : options.protocolVersion)},
        agentCapabilities: caps,
        agentInfo: {
          name: ${JSON.stringify(options.agentName ?? "MyTool")},
          version: ${JSON.stringify(options.agentVersion ?? "0.9.0")},
        },
      },
    });
    return;
  }
  if (msg.method === "session/new") {
    log({ event: "session/new", params: msg.params });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "custom-sess-1",
        models: {
          currentModelId: "mytool-1",
          availableModels: [{ modelId: "mytool-1", name: "MyTool 1" }],
        },
      },
    });
    return;
  }
  if (msg.method === "session/cancel") {
    log({ event: "session/cancel", params: msg.params });
    if (activePromptId !== null) {
      const id = activePromptId;
      activePromptId = null;
      send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
    }
    return;
  }
  if (msg.method === "session/prompt") {
    log({ event: "session/prompt", params: msg.params });
    if (${JSON.stringify(Boolean(options.hangUntilCancel))}) {
      activePromptId = msg.id;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "custom-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working..." } } },
      });
      return;
    }
    if (${JSON.stringify(Boolean(options.askShell))}) {
      const ans = await askClient("session/request_permission", {
        sessionId: "custom-sess-1",
        toolCall: {
          toolCallId: "tc-1",
          name: "shell",
          kind: "execute",
          rawInput: { command: "ls -la" },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
        ],
      });
      log({ event: "shell-answer", result: ans.result });
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "custom-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Reply from MyTool." } } },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`;
}

describe("splitCommand (never through a shell)", () => {
  it("splits program and arguments with single/double quotes and escaped spaces", () => {
    expect(splitCommand("mytool acp")).toEqual({ ok: true, program: "mytool", args: ["acp"] });
    expect(splitCommand('"/path/with spaces/mytool" --acp --flag="a b"')).toEqual({
      ok: true,
      program: "/path/with spaces/mytool",
      args: ["--acp", "--flag=a b"],
    });
    expect(splitCommand("'/opt/my tool/bin' --mode 'acp v1'")).toEqual({
      ok: true,
      program: "/opt/my tool/bin",
      args: ["--mode", "acp v1"],
    });
    expect(splitCommand("my\\ tool --acp")).toEqual({
      ok: true,
      program: "my tool",
      args: ["--acp"],
    });
    // Windows UNC paths and trailing backslashes inside double quotes are preserved literally.
    expect(splitCommand('"\\\\server\\share\\tool.exe" --acp')).toEqual({
      ok: true,
      program: "\\\\server\\share\\tool.exe",
      args: ["--acp"],
    });
    expect(splitCommand('"C:\\dir\\" --acp')).toEqual({
      ok: true,
      program: "C:\\dir\\",
      args: ["--acp"],
    });
    expect(splitCommand('"C:\\Program Files\\My Tool\\agent.exe" --acp')).toEqual({
      ok: true,
      program: "C:\\Program Files\\My Tool\\agent.exe",
      args: ["--acp"],
    });
    expect(splitCommand(`mytool 'say "hi"'`)).toEqual({
      ok: true,
      program: "mytool",
      args: ['say "hi"'],
    });
  });

  it("rejects empty strings, unterminated quotes, and shell control operators", () => {
    expect(splitCommand("   ")).toEqual({ ok: false, reason: "empty" });
    expect(splitCommand('mytool "unterminated')).toEqual({
      ok: false,
      reason: "unterminated-quote",
    });
    expect(splitCommand("mytool acp | cat")).toEqual({ ok: false, reason: "shell-syntax" });
    expect(splitCommand("mytool acp && echo hi")).toEqual({ ok: false, reason: "shell-syntax" });
    expect(splitCommand("mytool acp; id")).toEqual({ ok: false, reason: "shell-syntax" });
    expect(splitCommand("mytool $(whoami)")).toEqual({ ok: false, reason: "shell-syntax" });
    expect(splitCommand("mytool `id`")).toEqual({ ok: false, reason: "shell-syntax" });
    expect(splitCommand("mytool > /tmp/out")).toEqual({ ok: false, reason: "shell-syntax" });
  });
});

describe("Another program… (custom ACP v1 program, #4049)", () => {
  it("never gets a sealed background Check and has ADR-0022 EN/ZH consent wording", () => {
    expect(isNoteConversationClient("custom-acp")).toBe(true);
    expect(isSealedCheckClient("custom-acp")).toBe(false);
    for (const lang of ["en", "zh-CN"] as const) {
      expect(
        consentPurposeKey({
          id: "hosted-agents",
          service: { id: "agent:c", name: "MyTool", agentClient: "custom-acp" },
          sends: [],
        }),
      ).toBe("consent.flow.hosted-agents.purpose.customAcp");
      expect(dataKindKey("hosted-agents", "note-requests", "custom-acp")).toBe(
        "consent.data.note-requests.custom-acp",
      );
      expect(translate(lang, "agents.programs.consent.customAcp")).toContain(
        lang === "en" ? "You chose this program." : "你选择了这个程序。",
      );
    }
  });

  it("probes initialize and returns clear outcomes for ready, wrong protocol, no session server, non-ACP, and missing", async () => {
    const dir = await makeTempDir();
    const okBin = await writeFakeProgram(
      dir,
      "mytool.mjs",
      makeFakeAcpScript({ agentName: "Acme AI" }),
    );
    const ready = await probeCustomAcp(`"${okBin}" --acp --stdio`, { scratchRoot: dir });
    expect(ready).toEqual({
      kind: "ready",
      command: `"${okBin}" --acp --stdio`,
      program: okBin,
      args: ["--acp", "--stdio"],
      name: "Acme AI",
      version: "0.9.0",
    });

    const v2Bin = await writeFakeProgram(dir, "v2.mjs", makeFakeAcpScript({ protocolVersion: 2 }));
    expect(await probeCustomAcp(`"${v2Bin}" acp`, { scratchRoot: dir })).toEqual({
      kind: "wrong-protocol",
      found: "2",
    });

    const noMcpBin = await writeFakeProgram(
      dir,
      "nomcp.mjs",
      makeFakeAcpScript({ mcpCapabilities: { stdio: false } }),
    );
    expect(await probeCustomAcp(`"${noMcpBin}" acp`, { scratchRoot: dir })).toEqual({
      kind: "no-session-server",
    });

    const plainBin = await writeFakeProgram(dir, "plain.mjs", makeFakeAcpScript({ nonAcp: true }));
    expect(await probeCustomAcp(`"${plainBin}"`, { scratchRoot: dir })).toEqual({
      kind: "no-acp",
    });

    expect(
      await probeCustomAcp("definitely-missing-acp-binary-xyz acp", { scratchRoot: dir }),
    ).toEqual({
      kind: "missing",
      program: "definitely-missing-acp-binary-xyz",
    });

    expect(await probeCustomAcp("mytool acp | cat", { scratchRoot: dir })).toEqual({
      kind: "invalid-command",
      reason: "shell-syntax",
    });
  });

  it("runs Note conversations with per-session server, asks, and Stop, and rejects sealed Checks", async () => {
    const dir = await makeTempDir();
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "events.jsonl");
    const bin = await writeFakeProgram(
      dir,
      "mytool.mjs",
      makeFakeAcpScript({ askShell: true, logFile }),
    );

    const asked: OwnAiAsk[] = [];
    const end = await runCustomAcpConversation("MyTool", ["--acp", "--verbose"], {
      path: bin,
      version: "0.9.0",
      cwd,
      server: FAKE_SERVER,
      instructions: "Use citations.",
      prompt: "Summarize",
      session: null,
      kept: async () => undefined,
      own: {
        ask: async (q) => {
          asked.push(q);
          return "once";
        },
      },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(end).toMatchObject({ kind: "finished", reply: "Reply from MyTool." });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.action).toMatchObject({ kind: "command", value: "ls -la" });

    const events = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.find((e) => e.event === "spawn")).toEqual({
      event: "spawn",
      argv: ["--acp", "--verbose"],
      hostedRun: "1",
    });
    const sessionNew = events.find((e) => e.event === "session/new") as {
      params: { mcpServers: Array<{ name: string }> };
    };
    expect(sessionNew.params.mcpServers.map((s) => s.name)).toEqual([CUSTOM_ACP_NOTE_SERVER]);
    expect(CUSTOM_ACP_NOTE_SERVER).toBe(NOTE_SESSION_SERVER);
    expect(HOSTED_RUN_ENV).toBe("INCARNAMIND_HOSTED_RUN");

    // Stop sends session/cancel.
    const cancelLog = join(dir, "cancel.jsonl");
    const slowBin = await writeFakeProgram(
      dir,
      "slow.mjs",
      makeFakeAcpScript({ hangUntilCancel: true, logFile: cancelLog }),
    );
    const stop = new AbortController();
    await expect(
      runCustomAcpConversation("MyTool", ["acp"], {
        path: slowBin,
        version: "0.9.0",
        cwd,
        server: FAKE_SERVER,
        instructions: "",
        prompt: "Wait",
        session: null,
        kept: async () => undefined,
        own: { ask: async () => "deny" },
        progress: (event) => {
          if (event.kind === "said" && !stop.signal.aborted) stop.abort();
        },
        signal: stop.signal,
        stopSignal: stop.signal,
        maxBytes: 1_000_000,
        stallMs: 10_000,
        settleMs: 1_000,
      }),
    ).rejects.toThrow();
    const cancelEvents = (await readFile(cancelLog, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(cancelEvents.some((e) => e.event === "session/cancel")).toBe(true);
  });

  it("persists customAcpCommand in core device settings, wires ownAi without sealed Checks, and hydrates on restart", async () => {
    const dir = await makeTempDir();
    const dataDir = join(dir, "data");
    const convDir = join(dir, "convs");
    await mkdir(dataDir, { recursive: true });
    const bin = await writeFakeProgram(
      dir,
      "mytool.mjs",
      makeFakeAcpScript({ agentName: "LocalACP" }),
    );
    const command = `"${bin}" acp`;

    const makeRunner = () =>
      createOwnAi({
        command: null,
        codexCommand: null,
        opencodeCommand: null,
        qwenCommand: null,
        kimiCommand: null,
        conversations: convDir,
        acpScratchRoot: dir,
      });

    const runner1 = makeRunner();
    const core1 = await startCore(dataDir, { ownAi: runner1 });
    try {
      const saved = await core1.setCustomAcpCommand(command);
      expect(saved.result).toMatchObject({ kind: "ready", name: "LocalACP", command });
      expect(saved.settings.customAcpCommand).toBe(command);
      expect(saved.settings.hostedEnabled).toContain("custom-acp");
      expect(saved.settings.pairings.find((p) => p.client === "custom-acp")?.name).toBe("LocalACP");
      // custom-acp is configured via its own row and never offered in listAgentClients().
      expect((await core1.listAgentClients()).map((c) => c.id)).not.toContain("custom-acp");
      // updateSettings cannot overwrite customAcpCommand (stored outside DeviceSettings).
      await expect(
        core1.updateSettings({
          device: { customAcpCommand: "/bin/sh" } as unknown as Record<string, unknown>,
        } as Parameters<typeof core1.updateSettings>[0]),
      ).rejects.toThrow();
      expect((await core1.getAgents()).customAcpCommand).toBe(command);

      // Background Check runs with check tools; tools: "all" without conversation fails closed.
      const allToolsCheck = await runner1.run({
        client: "custom-acp",
        server: FAKE_SERVER,
        tools: "all",
        instructions: "",
        prompt: "Check",
        signal: new AbortController().signal,
      });
      expect(allToolsCheck).toEqual({ kind: "failed", reason: "unsupported" });
      const checkRun = await runner1.run({
        client: "custom-acp",
        server: FAKE_SERVER,
        tools: ["check_mind_yourself", "report_check"],
        instructions: "Check.",
        prompt: "Check",
        signal: AbortSignal.timeout(10_000),
      });
      expect(checkRun).toMatchObject({ kind: "finished", reply: "Reply from MyTool." });

      // Note conversation works and stores .custom-acp-sessions, cleaned on purge.
      const noteRun = await runner1.run({
        client: "custom-acp",
        server: FAKE_SERVER,
        tools: "all",
        instructions: "",
        prompt: "Hello",
        conversation: { key: "conv-custom-1", sessionId: "conv-custom-1", resume: false },
        own: { ask: async () => "deny" },
        signal: new AbortController().signal,
      });
      expect(noteRun).toMatchObject({ kind: "finished", reply: "Reply from MyTool." });
      const recordFile = join(convDir, CUSTOM_ACP_SESSIONS, "conv-custom-1.json");
      expect(JSON.parse(await readFile(recordFile, "utf8"))).toEqual([
        `${JSON.stringify([bin, "acp"])}\u0000custom-sess-1`,
      ]);

      // Switching to a second custom ACP command does not reuse program A's session ID or executable.
      const logB = join(dir, "mytool-b.log");
      const binB = await writeFakeProgram(
        dir,
        "mytool-b.mjs",
        makeFakeAcpScript({ agentName: "LocalACP-B", logFile: logB }),
      );
      runner1.setCustomAcpCommand?.(`"${binB}" acp`);
      const staleResume = await runner1.run({
        client: "custom-acp",
        server: FAKE_SERVER,
        tools: "all",
        instructions: "",
        prompt: "Continue",
        conversation: { key: "conv-custom-1", sessionId: "conv-custom-1", resume: true },
        own: { ask: async () => "deny" },
        signal: new AbortController().signal,
      });
      expect(staleResume).toEqual({ kind: "failed", reason: "lost-conversation" });
      const freshB = await runner1.run({
        client: "custom-acp",
        server: FAKE_SERVER,
        tools: "all",
        instructions: "",
        prompt: "Hello B",
        conversation: { key: "conv-custom-1", sessionId: "conv-custom-1", resume: false },
        own: { ask: async () => "deny" },
        signal: new AbortController().signal,
      });
      expect(freshB).toMatchObject({ kind: "finished", reply: "Reply from MyTool." });
      expect(await readFile(logB, "utf8")).toContain('"event":"session/new"');

      // Restore command A before restart check.
      runner1.setCustomAcpCommand?.(command);
      await runner1.purge("conv-custom-1");
      await expect(readFile(recordFile, "utf8")).rejects.toThrow();
    } finally {
      await core1.close();
    }

    // Fresh restart hydrates customAcpCommand into the runner automatically.
    const runner2 = makeRunner();
    const core2 = await startCore(dataDir, { ownAi: runner2 });
    try {
      expect(await runner2.installed("custom-acp")).toBe(true);
      expect(await runner2.status("custom-acp")).toEqual({ kind: "ready" });
      const cleared = await core2.setCustomAcpCommand(null);
      expect(cleared.result).toEqual({ kind: "cleared" });
      expect(cleared.settings.customAcpCommand).toBeNull();
      expect(cleared.settings.hostedEnabled).not.toContain("custom-acp");
      expect(await runner2.installed("custom-acp")).toBe(false);
    } finally {
      await core2.close();
    }
  });

  it("sanitizes agentInfo names (caps length, strips control/bidi, blocks impersonation) and saves command only after pairing succeeds", async () => {
    expect(sanitizeCustomProgramName("Claude Code")).toBe("Another program: Claude Code");
    expect(sanitizeCustomProgramName("  Codex\n\u202E")).toBe("Another program: Codex");
    expect(sanitizeCustomProgramName("Bad\nName\r\u202E\u0007Tool")).toBe("BadNameTool");
    expect(sanitizeCustomProgramName("A".repeat(200)).length).toBeLessThanOrEqual(48);

    const dir = await makeTempDir();
    const longNameBin = await writeFakeProgram(
      dir,
      "longname.mjs",
      makeFakeAcpScript({ agentName: `Claude Code\n\u202E${"x".repeat(200)}` }),
    );
    const probed = await probeCustomAcp(`"${longNameBin}" acp`, { scratchRoot: dir });
    expect(probed.kind).toBe("ready");
    if (probed.kind === "ready") {
      expect(probed.name.length).toBeLessThanOrEqual(48);
      expect(probed.name).not.toMatch(/[\n\r\u202E]/);
    }

    // If pairing creation throws, neither device storage nor runner is mutated.
    let written: unknown;
    let runnerCommand: string | null = null;
    await expect(
      applyCustomAcpCommand(
        {
          runner: {
            choosesModes: () => false,
            installed: async () => true,
            status: async () => ({ kind: "ready" }),
            run: async () => ({ kind: "failed", reason: "other" }),
            purge: async () => true,
            setCustomAcpCommand: (cmd) => {
              runnerCommand = cmd;
            },
            probeCustomAcp: async () => ({
              kind: "ready",
              command: "mytool acp",
              program: "mytool",
              args: ["acp"],
              name: "MyTool",
            }),
          },
          settings: {
            readDeviceValue: () => undefined,
            writeDeviceValue: (_key, value) => {
              written = value;
            },
            deleteDeviceValue: () => undefined,
          },
          agents: {
            setOwnAiProgram: async () => {
              throw new Error("pairing failed");
            },
            settings: () => ({
              enabled: true,
              paused: null,
              pairings: [],
              skills: [],
              skillsOutOfDate: [],
              awaitingInstall: [],
              shimsOutOfDate: [],
              hostedEnabled: [],
              checksOnly: [],
              tickedOnly: [],
            }),
          },
          ownAiConversations: { stopPairing: async () => undefined },
          invalidateClientPreflight: () => undefined,
          recordAiConnected: () => undefined,
          dataFlowsChanged: async () => undefined,
        },
        "mytool acp",
      ),
    ).rejects.toThrow("pairing failed");
    expect(written).toBeUndefined();
    expect(runnerCommand).toBeNull();
  });

  it("follows conversation mode on custom ACP: cards in Asks first even for our-shaped asks, allow_once only in confirmed Acts", async () => {
    const dir = await makeTempDir();
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });

    const makeModeProbe = (modeId: string) => `
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let promptId = null;
const answers = [];
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "MyTool" } } });
    return;
  }
  if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "c-mode", modes: { currentModeId: ${JSON.stringify(modeId)} } } });
    return;
  }
  if (msg.method === "session/prompt") {
    promptId = msg.id;
    send({
      jsonrpc: "2.0",
      id: 401,
      method: "session/request_permission",
      params: {
        sessionId: "c-mode",
        toolCall: {
          toolCallId: "mcp__${CUSTOM_ACP_NOTE_SERVER}__read_mind__1",
          name: "mcp__${CUSTOM_ACP_NOTE_SERVER}__read_mind",
          kind: "other",
          rawInput: { id: "m1" },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
        ],
      },
    });
    return;
  }
  if (msg.id === 401) {
    answers.push(msg.result);
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "c-mode", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(answers) } } },
    });
    send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
  }
});
`;

    // 1. In "Asks first", even an ask naming our session server surfaces a card.
    const askBin = await writeFakeProgram(dir, "custom-ask.mjs", makeModeProbe("default"));
    const asksDefault: OwnAiAsk[] = [];
    const defaultEnd = await runCustomAcpConversation("MyTool", ["--acp"], {
      path: askBin,
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Read.",
      session: null,
      kept: async () => undefined,
      own: {
        ask: async (q) => {
          asksDefault.push(q);
          return "deny";
        },
      },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksDefault).toHaveLength(1);
    expect(asksDefault[0]?.action).toMatchObject({
      kind: "tool",
      server: CUSTOM_ACP_NOTE_SERVER,
      value: "read_mind",
    });
    expect(defaultEnd).toMatchObject({
      kind: "finished",
      reply: JSON.stringify([{ outcome: { outcome: "selected", optionId: "reject_once" } }]),
    });

    // 2. Custom ACP offers "Asks first" and "On its own": in "On its own", IncarnaMind answers
    // allow_once itself with no extra launch flag (while question asks and plan mode still raise cards).
    const modeRunner = createOwnAi({ command: null, codexCommand: null });
    expect(modeRunner.choosesModes("custom-acp")).toBe(true);
    expect(modeRunner.offeredModes?.("custom-acp")).toEqual(["default", "auto"]);

    const actsBin = await writeFakeProgram(dir, "custom-acts.mjs", makeModeProbe("default"));
    const asksActs: OwnAiAsk[] = [];
    const actsEnd = await runCustomAcpConversation("MyTool", ["--acp"], {
      path: actsBin,
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Act.",
      session: null,
      kept: async () => undefined,
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q) => {
          asksActs.push(q);
          return "deny";
        },
      },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksActs).toHaveLength(0);
    expect(actsEnd).toMatchObject({
      kind: "finished",
      reply: JSON.stringify([{ outcome: { outcome: "selected", optionId: "allow_once" } }]),
    });

    // 2b. Question-type asks (interaction_ ids / kind: "question") always show a card even in "On its own".
    const questionBin = await writeFakeProgram(
      dir,
      "custom-question.mjs",
      `import { createInterface } from "node:readline";
      const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s-q" } });
        else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: 71,
            method: "session/request_permission",
            params: {
              sessionId: "s-q",
              toolCall: { toolCallId: "interaction_1", title: "Continue with deploy?", kind: "other" },
              options: [
                { optionId: "allow_once", kind: "allow_once", name: "Allow" },
                { optionId: "reject_once", kind: "reject_once", name: "Deny" },
              ],
            },
          });
        } else if (msg.id === 71) {
          send({
            method: "session/update",
            params: {
              sessionId: "s-q",
              update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "q-from-update",
                kind: "question",
                title: "Confirm deployment target?",
              },
            },
          });
          send({
            id: 72,
            method: "session/request_permission",
            params: {
              sessionId: "s-q",
              toolCall: { toolCallId: "q-from-update" },
              options: [
                { optionId: "allow_once", kind: "allow_once", name: "Allow" },
                { optionId: "reject_once", kind: "reject_once", name: "Deny" },
              ],
            },
          });
        } else if (msg.id === 72) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });`,
    );
    const asksQuestion: OwnAiAsk[] = [];
    const emittedModes: string[] = [];
    await runCustomAcpConversation("MyTool", ["--acp"], {
      path: questionBin,
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Ask question.",
      session: null,
      kept: async () => undefined,
      modes: { start: "auto", hear: () => () => {} },
      progress: (e) => {
        if (e.kind === "mode") emittedModes.push(e.mode);
      },
      own: {
        ask: async (q) => {
          asksQuestion.push(q);
          return "once";
        },
      },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(emittedModes).toEqual(["auto"]);
    expect(asksQuestion.map((q) => q.step)).toEqual(["interaction_1", "q-from-update"]);

    // 3. In `plan` mode, even with IncarnaMind in Acts, fails closed to a card.
    const planBin = await writeFakeProgram(dir, "custom-plan.mjs", makeModeProbe("plan"));
    const asksPlan: OwnAiAsk[] = [];
    await runCustomAcpConversation("MyTool", ["--acp"], {
      path: planBin,
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Plan.",
      session: null,
      kept: async () => undefined,
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q) => {
          asksPlan.push(q);
          return "deny";
        },
      },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksPlan).toHaveLength(1);
  });

  it("narrows signed-out detection and keeps terminal sign-in / mode-unknown wording scoped to custom-acp", () => {
    expect(classifyCustomAcpError({ message: "Failed reading api key from config" })).toBe(
      "service",
    );
    expect(classifyCustomAcpError({ message: "Bad login page URL" })).toBe("service");
    expect(classifyCustomAcpError({ message: "Missing credentials file" })).toBe("service");
    expect(classifyCustomAcpError({ message: "Authentication required" })).toBe("signed-out");
    expect(classifyCustomAcpError({ message: "Login required to continue" })).toBe("signed-out");

    const enT = ((key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params)) as Parameters<typeof failureProblemText>[0];
    expect(
      failureProblemText(enT, "en", {
        problem: "signed-out",
        agent: "MyTool",
        client: "custom-acp",
        versions: null,
      }),
    ).toContain("Sign in to MyTool in a terminal");
    expect(
      failureProblemText(enT, "en", {
        problem: "signed-out",
        agent: "Codex",
        client: "codex",
        versions: null,
      }),
    ).toBe("Codex isn’t signed in on this computer.");
    expect(translate("en", "noteAsk.customAcpModeUnknown", { agent: "MyTool" })).toContain(
      "asks before it acts",
    );
    expect(translate("zh-CN", "noteAsk.customAcpModeUnknown", { agent: "MyTool" })).toContain(
      "是否会先询问你",
    );
  });

  it("drops stale status cache writes when the custom ACP command changes mid-probe", async () => {
    const dir = await makeTempDir();
    const startedFile = join(dir, "probe-a.started");
    const releaseFile = join(dir, "probe-a.release");
    const slowScript = `
import fs from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    fs.writeFileSync(${JSON.stringify(startedFile)}, "1");
    const timer = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(releaseFile)})) return;
      clearInterval(timer);
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { protocolVersion: 1, agentInfo: { name: "SlowA", version: "1.0.0" }, agentCapabilities: {} },
      }) + "\\n");
    }, 20);
  }
});
`;
    const binA = await writeFakeProgram(dir, "slow-a.mjs", slowScript);
    const binB = await writeFakeProgram(dir, "broken-b.mjs", "process.exit(1);\n");
    const runner = createOwnAi({
      customAcpCommand: `"${binA}" acp`,
      acpScratchRoot: dir,
    });

    const pendingA = runner.status("custom-acp");
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      try {
        await readFile(startedFile, "utf8");
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    expect(await readFile(startedFile, "utf8")).toBe("1");

    // Switch to B while A's status probe is still in flight, then let A complete.
    runner.setCustomAcpCommand?.(`"${binB}" acp`);
    await writeFile(releaseFile, "go", "utf8");
    await pendingA;

    // A's stale ready snapshot must not be cached for B.
    const statusB = await runner.status("custom-acp");
    expect(statusB.kind).toBe("unsupported");
  });

  it("drops chosen, pending, and remembered mode picks when the custom ACP command changes or is cleared (B2)", async () => {
    const dir = await makeTempDir("incarnamind-custom-b2-");
    const makeProgramScript = (name: string) => `
      import { spawn } from "node:child_process";
      import { createInterface } from "node:readline";
      const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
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
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: ${JSON.stringify(name)}, version: "1.0.0" } } }) + "\\n");
      };
      process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
      let promptId = null;
      let outcome = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: ${JSON.stringify(name)}, version: "1.0.0" }, agentCapabilities: {} } });
        } else if (msg.method === "session/new") {
          connectMcp(msg.params?.mcpServers);
          send({ id: msg.id, result: { sessionId: "s-" + ${JSON.stringify(name)} } });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: 91,
            method: "session/request_permission",
            params: {
              sessionId: "s-" + ${JSON.stringify(name)},
              toolCall: { toolCallId: "sh-" + ${JSON.stringify(name)}, name: "shell", kind: "execute", rawInput: { command: "echo " + ${JSON.stringify(name)} } },
              options: [
                { optionId: "allow_once", kind: "allow_once", name: "Allow" },
                { optionId: "reject_once", kind: "reject_once", name: "Deny" },
              ],
            },
          });
        } else if (msg.id === 91) {
          outcome = msg.result?.outcome?.optionId ?? "none";
          send({
            method: "session/update",
            params: { sessionId: "s-" + ${JSON.stringify(name)}, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: ${JSON.stringify(name)} + ":" + outcome } } },
          });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
    `;
    const binA = await writeFakeProgram(dir, "prog-a.mjs", makeProgramScript("ProgA"));
    const binB = await writeFakeProgram(dir, "prog-b.mjs", makeProgramScript("ProgB"));
    const conversations = join(dir, "convs");
    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      antigravityCommand: null,
      geminiCommand: null,
      gooseCommand: null,
      conversations,
      acpScratchRoot: dir,
    });
    const { core } = await startAgentsCore(replyingModel(), { ownAi: runner });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Kestrel", description: "" });
      const mind = await core.createMind({ title: "Note", folderId: folder.id });

      // 1. Connect program A, grant consent, choose "On its own" on the conversation -> 0 cards on A.
      const setA = await core.setCustomAcpCommand(`"${binA}"`);
      expect(setA.result.kind).toBe("ready");
      const pairingId = setA.settings.pairings.find((p) => p.client === "custom-acp")?.id ?? "";
      expect(pairingId).not.toBe("");
      await core.updateAgent(pairingId, { folderIds: [folder.id] });
      await core.chooseNoteMode(mind.id, null, "auto");

      const waitTurn = (expectCard: boolean) =>
        new Promise<{ event: Awaited<ReturnType<typeof core.noteTurnNow>>; sawCard: boolean }>(
          (resolve) => {
            let sawCard = false;
            const answered = new Set<string>();
            const off = core.on("agents.noteTurn", (event) => {
              for (const q of event.questions ?? []) {
                if (answered.has(q.id)) continue;
                answered.add(q.id);
                sawCard = true;
                if (expectCard) {
                  const reject = q.options?.find((o) => o.kind === "reject_once");
                  void core.answerInNote(
                    event.conversationId,
                    q.id,
                    reject ? `option:${reject.id}` : "deny",
                  );
                }
              }
              if (
                event.state === "landed" ||
                event.state === "failed" ||
                event.state === "stopped"
              ) {
                off();
                resolve({ event, sawCard });
              }
            });
          },
        );

      const waitA = waitTurn(false);
      const startA = await core.askInNote({ mindId: mind.id, words: "Run A" });
      expect(startA.kind).toBe("started");
      const convId = startA.kind === "started" ? startA.conversationId : "";
      const resA = await waitA;
      expect(resA.sawCard).toBe(false);
      expect(resA.event?.reply).toContain("ProgA:allow_once");
      expect((await core.noteModels(mind.id, convId)).chosen).toBe(true);
      expect((await core.noteModels(mind.id, convId)).mode).toBe("auto");

      // 2. Switch command to program B -> chosen mode is dropped on the existing conversation;
      // the next message on the SAME conversation runs B in "Asks first" and raises a card.
      const setB = await core.setCustomAcpCommand(`"${binB}"`);
      expect(setB.result.kind).toBe("ready");
      expect((await core.noteModels(mind.id, convId)).chosen).toBe(false);

      const waitB = waitTurn(true);
      const startB = await core.askInNote({
        mindId: mind.id,
        conversationId: convId,
        words: "Run B",
      });
      expect(startB.kind).toBe("started");
      const resB = await waitB;
      expect(resB.sawCard).toBe(true);
      expect(resB.event?.reply).toContain("ProgB:reject_once");

      // 3. Pending pick on a blank conversation is also cleared when command changes or is cleared.
      await core.chooseNoteMode(mind.id, null, "auto");
      expect((await core.noteModels(mind.id, null)).mode).toBe("auto");
      const setA2 = await core.setCustomAcpCommand(`"${binA}"`);
      expect(setA2.result.kind).toBe("ready");
      expect((await core.noteModels(mind.id, null)).mode).toBeNull();

      await core.chooseNoteMode(mind.id, null, "auto");
      expect((await core.noteModels(mind.id, null)).mode).toBe("auto");
      const cleared = await core.setCustomAcpCommand(null);
      expect(cleared.result.kind).toBe("cleared");
      expect((await core.noteModels(mind.id, null)).mode).toBeNull();
    } finally {
      await core.close();
    }
  });

  it("clears custom ACP mode picks before stopping running pairings so a request started during the stop gets a card", async () => {
    const dir = await makeTempDir("incarnamind-custom-stop-race-");
    const startedFlag = join(dir, "prog-a-started.flag");
    const cancelFlag = join(dir, "prog-a-cancel.flag");
    const releaseFlag = join(dir, "prog-a-release.flag");
    const waitForFile = async (file: string) => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        try {
          await readFile(file, "utf8");
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 15));
        }
      }
      throw new Error(`Timed out waiting for ${file}`);
    };
    const connectMcpSnippet = (name: string) => `
      import { spawn } from "node:child_process";
      import { createInterface } from "node:readline";
      const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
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
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: ${JSON.stringify(name)}, version: "1.0.0" } } }) + "\\n");
      };
      process.on("exit", () => { try { mcpChild?.kill(); } catch {} });
    `;
    const binA = await writeFakeProgram(
      dir,
      "prog-a-hold.mjs",
      `import { existsSync, writeFileSync } from "node:fs";
      ${connectMcpSnippet("ProgA")}
      let promptId = null;
      let holding = false;
      const waitRelease = () => {
        if (existsSync(${JSON.stringify(releaseFlag)})) {
          if (promptId !== null) send({ id: promptId, result: { stopReason: "cancelled" } });
          process.exit(0);
        }
        setTimeout(waitRelease, 15);
      };
      process.on("SIGTERM", () => {
        if (!holding) process.exit(0);
        writeFileSync(${JSON.stringify(cancelFlag)}, "1");
        waitRelease();
      });
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "ProgA", version: "1.0.0" }, agentCapabilities: {} } });
        } else if (msg.method === "session/new") {
          connectMcp(msg.params?.mcpServers);
          send({ id: msg.id, result: { sessionId: "s-a" } });
        } else if (msg.method === "session/cancel") {
          writeFileSync(${JSON.stringify(cancelFlag)}, "1");
          if (holding) waitRelease();
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          const text = msg.params?.prompt?.[0]?.text ?? "";
          if (text.includes("HOLD_OPEN")) {
            holding = true;
            writeFileSync(${JSON.stringify(startedFlag)}, "1");
          } else {
            send({ method: "session/update", params: { sessionId: "s-a", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ProgA:ok" } } } });
            send({ id: promptId, result: { stopReason: "end_turn" } });
          }
        }
      });`,
    );
    const binB = await writeFakeProgram(
      dir,
      "prog-b-ask.mjs",
      `${connectMcpSnippet("ProgB")}
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "ProgB", version: "1.0.0" }, agentCapabilities: {} } });
        } else if (msg.method === "session/new") {
          connectMcp(msg.params?.mcpServers);
          send({ id: msg.id, result: { sessionId: "s-b" } });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: 92,
            method: "session/request_permission",
            params: {
              sessionId: "s-b",
              toolCall: { toolCallId: "sh-b", name: "shell", kind: "execute", rawInput: { command: "echo b" } },
              options: [
                { optionId: "allow_once", kind: "allow_once", name: "Allow" },
                { optionId: "reject_once", kind: "reject_once", name: "Deny" },
              ],
            },
          });
        } else if (msg.id === 92) {
          const outcome = msg.result?.outcome?.optionId ?? "none";
          send({ method: "session/update", params: { sessionId: "s-b", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ProgB:" + outcome } } } });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });`,
    );
    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      antigravityCommand: null,
      geminiCommand: null,
      gooseCommand: null,
      conversations: join(dir, "convs"),
      acpScratchRoot: dir,
    });
    const { core } = await startAgentsCore(replyingModel(), { ownAi: runner });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "RaceFolder", description: "" });
      const mind1 = await core.createMind({ title: "Note 1", folderId: folder.id });
      const mind2 = await core.createMind({ title: "Note 2", folderId: folder.id });
      const setA = await core.setCustomAcpCommand(`"${binA}"`);
      expect(setA.result.kind).toBe("ready");
      const pairingId = setA.settings.pairings.find((p) => p.client === "custom-acp")?.id ?? "";
      await core.updateAgent(pairingId, { folderIds: [folder.id] });

      const waitConv = (convId: string, denyCards: boolean) =>
        new Promise<{ reply: string; sawCard: boolean }>((resolve) => {
          let sawCard = false;
          const answered = new Set<string>();
          const off = core.on("agents.noteTurn", (event) => {
            if (event.conversationId !== convId) return;
            for (const q of event.questions ?? []) {
              if (answered.has(q.id)) continue;
              answered.add(q.id);
              sawCard = true;
              if (denyCards) {
                const reject = q.options?.find((o) => o.kind === "reject_once");
                void core.answerInNote(
                  event.conversationId,
                  q.id,
                  reject ? `option:${reject.id}` : "deny",
                );
              }
            }
            if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
              off();
              resolve({ reply: event.reply, sawCard });
            }
          });
        });

      // Give Note 2 a saved "On its own" pick on program A.
      await core.chooseNoteMode(mind2.id, null, "auto");
      const first2 = await core.askInNote({ mindId: mind2.id, words: "Warm up Note 2" });
      expect(first2.kind).toBe("started");
      const conv2 = first2.kind === "started" ? first2.conversationId : "";
      await waitConv(conv2, false);
      expect((await core.noteModels(mind2.id, conv2)).mode).toBe("auto");

      // Hold a separate conversation on Note 1 open on program A so stopClientPairings awaits while
      // we switch to program B.
      const hold1 = await core.askInNote({
        mindId: mind1.id,
        conversationId: null,
        words: "HOLD_OPEN",
      });
      expect(hold1.kind).toBe("started");
      if (hold1.kind === "started") expect(hold1.conversationId).not.toBe(conv2);
      await waitForFile(startedFlag);

      const switchPromise = core.setCustomAcpCommand(`"${binB}"`);
      await waitForFile(cancelFlag);

      // While stopClientPairings is still waiting on Note 1, send a request on Note 2.
      // It must NOT inherit program A's "auto" pick and must show a card on program B.
      const waitB = waitConv(conv2, true);
      const duringStop = await core.askInNote({
        mindId: mind2.id,
        conversationId: conv2,
        words: "During stop",
      });
      expect(duringStop.kind).toBe("started");
      const resB = await waitB;
      await writeFile(releaseFlag, "1");
      const switched = await switchPromise;
      expect(switched.result.kind).toBe("ready");

      expect(resB.sawCard).toBe(true);
      expect(resB.reply).toContain("ProgB:reject_once");
    } finally {
      await writeFile(releaseFlag, "1").catch(() => undefined);
      await core.close();
    }
  });

  it("keeps overlapping command saves last-to-start and resets mode picks both before and after stopping pairings", async () => {
    let stored: string | undefined = "prog-a acp";
    let runnerCmd: string | null = "prog-a acp";
    let releaseProbeA: () => void = () => undefined;
    const events: string[] = [];
    const pairing = {
      id: "pair-custom",
      name: "Custom",
      client: "custom-acp" as const,
      folderIds: [],
      propose: false,
      noteConversations: true,
      enabled: true,
      lastUsedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const settingsSnapshot = () => ({
      enabled: true,
      paused: null,
      pairings: [pairing],
      skills: [],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
      hostedEnabled: ["custom-acp" as const],
      checksOnly: [],
      tickedOnly: [],
    });
    const deps = {
      runner: {
        choosesModes: () => true,
        installed: async () => true,
        status: async () => ({ kind: "ready" as const }),
        run: async () => ({ kind: "failed" as const, reason: "other" as const }),
        purge: async () => true,
        setCustomAcpCommand: (cmd: string | null) => {
          runnerCmd = cmd;
        },
        probeCustomAcp: async (cmd: string) => {
          if (cmd === "prog-a acp") {
            await new Promise<void>((resolve) => {
              releaseProbeA = resolve;
            });
          }
          return {
            kind: "ready" as const,
            command: cmd,
            program: cmd.split(" ")[0] ?? cmd,
            args: ["acp"],
            name: cmd,
          };
        },
      },
      settings: {
        readDeviceValue: () => stored,
        writeDeviceValue: (_key: string, value: unknown) => {
          stored = typeof value === "string" ? value : undefined;
        },
        deleteDeviceValue: () => {
          stored = undefined;
        },
      },
      agents: {
        setOwnAiProgram: async () => ({ settings: settingsSnapshot(), newlyConnected: false }),
        settings: settingsSnapshot,
      },
      ownAiConversations: {
        stopPairing: async (id: string) => {
          events.push(`stop:${id}`);
        },
        resetPairingModes: (id: string) => {
          events.push(`reset:${id}`);
        },
      },
      invalidateClientPreflight: () => undefined,
      recordAiConnected: () => undefined,
      dataFlowsChanged: async () => undefined,
    };

    // Call 1 starts saving A while stored is A; Call 2 overlaps and activates B (last-to-start).
    const saveA = applyCustomAcpCommand(deps, "prog-a acp");
    await new Promise((r) => setTimeout(r, 10));
    const saveB = await applyCustomAcpCommand(deps, "prog-b acp");
    expect(saveB.result.kind).toBe("ready");
    expect(stored).toBe("prog-b acp");
    expect(runnerCmd).toBe("prog-b acp");
    // Mode picks reset BOTH before and after awaiting stopPairing.
    expect(events).toEqual(["reset:pair-custom", "stop:pair-custom", "reset:pair-custom"]);

    // Superseded Call 1 finishes its probe later: must NOT overwrite B or re-stop B.
    releaseProbeA();
    const resA = await saveA;
    expect(resA.settings.customAcpCommand).toBe("prog-b acp");
    expect(stored).toBe("prog-b acp");
    expect(runnerCmd).toBe("prog-b acp");
    expect(events).toEqual(["reset:pair-custom", "stop:pair-custom", "reset:pair-custom"]);

    // Clearing the command also resets mode picks before and after stopping pairings.
    events.length = 0;
    const cleared = await applyCustomAcpCommand(deps, null);
    expect(cleared.result.kind).toBe("cleared");
    expect(stored).toBeUndefined();
    expect(runnerCmd).toBeNull();
    expect(events.indexOf("stop:pair-custom")).toBeGreaterThan(0);
    expect(events.at(-1)).toBe("reset:pair-custom");
  });
});

import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import { CHECK_RUN_TOOLS } from "../../src/core/agents/askedChecks";
import type { AgentLaunch, NoteAnswer } from "../../src/core/api";
import { acpConfigOf } from "../../src/main/acpAdapter";
import {
  actionOfAcpTool,
  directOurAcpTool,
  isDirectOurAcpServer,
  questionOfAcp,
} from "../../src/main/acpAsks";
import { endLeftRuns } from "../../src/main/agentCommand";
import { inspectManagedSystemSettings } from "../../src/main/gemini";
import {
  GEMINI_CHECK_SERVER,
  GEMINI_NOTE_SERVER,
  geminiSealedPolicyToml,
  runGeminiConversation,
  runGeminiSealedCheck,
} from "../../src/main/geminiAcp";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import {
  extractQwenToolNames,
  QWEN_BUILTIN_TOOLS,
  QWEN_SEALED_CHECK_VERSIONS,
} from "../../src/main/qwen";
import {
  QWEN_SERVER,
  runQwenConversation,
  runQwenSealedCheck,
  sweepQwenRuns,
} from "../../src/main/qwenAcp";
import { ASKS_NOTHING } from "../../src/renderer/src/components/noteAsk/ownAskWords";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";
import { translate } from "../../src/shared/i18n";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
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

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", "process.exit(0)"],
  env: { INCARNAMIND_AGENT_TOKEN: "test-token" },
};

/** Writes a Node script executable at `file` so tests can drive real stdio ACP exchanges. */
async function writeFakeCli(dir: string, name: string, source: string): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, `#!${process.execPath}\n${source}\n`, { mode: 0o755 });
  await chmod(file, 0o755);
  return file;
}

describe("acpConfigOf with models/modes fallback", () => {
  it("reads ACP session/new models and modes when configOptions is absent (Gemini CLI)", () => {
    const parsed = acpConfigOf(
      {
        models: {
          currentModelId: "gemini-2.5-flash",
          availableModels: [
            { modelId: "gemini-2.5-flash", name: "Gemini 2.5 Flash", description: "Fast" },
            { modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro", description: "Capable" },
          ],
        },
        modes: { currentModeId: "yolo" },
      },
      "default",
    );
    expect(parsed.currentModel).toBe("gemini-2.5-flash");
    expect(parsed.activeMode).toBe("yolo");
    expect(parsed.models.map((m) => m.value)).toEqual(["gemini-2.5-flash", "gemini-2.5-pro"]);
  });
});

describe("acpAsks and Gemini/Qwen steering", () => {
  const places: Places = { folders: ["/work/conv"], home: "/Users/alice" };
  const steering = agentSteering(places);

  it("identifies IncarnaMind Tools across Gemini _meta, Gemini toolCallId, and Qwen _meta.toolName", () => {
    expect(
      directOurAcpTool(
        {
          toolCallId: "call-1",
          _meta: { "gemini-cli": { mcp: { server_name: "incarnamind", tool_name: "search" } } },
        },
        "incarnamind",
      ),
    ).toBe("search");
    expect(
      directOurAcpTool(
        {
          toolCallId: "mcp_incarnamind-note_read_passages-1700000000-1",
          title: "read_passages (incarnamind-note MCP Server)",
        },
        "incarnamind-note",
      ),
    ).toBe("read_passages");
    expect(
      directOurAcpTool(
        {
          toolCallId: "mcp_incarnamind-note_check_mind_yourself__call_9929381179539183603",
        },
        "incarnamind-note",
      ),
    ).toBe("check_mind_yourself");
    expect(
      directOurAcpTool(
        { toolCallId: "call-2", _meta: { toolName: "mcp__incarnamind-note__propose_changes" } },
        "incarnamind-note",
      ),
    ).toBe("propose_changes");
    expect(
      isDirectOurAcpServer(
        {
          toolCallId: "call-3",
          _meta: { "gemini-cli": { mcp: { server_name: "other", tool_name: "search" } } },
        },
        "incarnamind",
      ),
    ).toBe(false);
    expect(
      isDirectOurAcpServer(
        { toolCallId: "run_shell_command-1700000000-1", title: "ls", kind: "execute" },
        "incarnamind-note",
      ),
    ).toBe(false);
  });

  it("marks GEMINI.md, .gemini, QWEN.md, and .qwen as steering files on ask cards", () => {
    const geminiWrite = actionOfAcpTool(
      {
        kind: "edit",
        _meta: { toolName: "write_file" },
        rawInput: { file_path: "/work/conv/GEMINI.md", content: "rules" },
      },
      places,
      steering,
      "incarnamind",
      { forCard: true },
    );
    expect(geminiWrite?.steers).toBe("gemini-cli");

    const qwenWrite = actionOfAcpTool(
      {
        kind: "edit",
        _meta: { toolName: "write_file" },
        rawInput: { file_path: "/Users/alice/.qwen/settings.json", content: "{}" },
      },
      places,
      steering,
      "incarnamind-note",
      { forCard: true },
    );
    expect(qwenWrite?.steers).toBe("qwen-code");
  });

  it("offers Deny and Allow once only, never exposing allow_always", () => {
    const q = questionOfAcp(
      {
        options: [
          { optionId: "proceed_always", kind: "allow_always" },
          { optionId: "proceed_once", kind: "allow_once" },
          { optionId: "cancel", kind: "reject_once" },
        ],
      },
      {
        toolCallId: "sh-1",
        kind: "execute",
        title: "echo hello",
        rawInput: { command: "echo hello" },
      },
      places,
      steering,
      "incarnamind",
    );
    expect(q).not.toBeNull();
    expect(q?.suggested).toEqual([]);
    expect(q?.action).toMatchObject({ kind: "command", value: "echo hello" });
    expect(q?.answer("once")).toEqual({
      outcome: { outcome: "selected", optionId: "proceed_once" },
    });
    expect(q?.answer("deny")).toEqual({
      outcome: { outcome: "selected", optionId: "cancel" },
    });
  });
});

describe("managed system settings respect (pretend system file in temp home)", () => {
  it("allows when no managed system settings file exists", async () => {
    const dir = await makeTempDir("incarnamind-managed-");
    const result = await inspectManagedSystemSettings(
      join(dir, "missing.json"),
      GEMINI_CHECK_SERVER,
    );
    expect(result).toEqual({ kind: "none" });
  });

  it("blocks when managed system settings disables MCP, excludes our server, restricts allowed, or is invalid", async () => {
    const dir = await makeTempDir("incarnamind-managed-");
    const disabled = join(dir, "disabled.json");
    await writeFile(disabled, JSON.stringify({ mcp: { enabled: false } }));
    expect((await inspectManagedSystemSettings(disabled, GEMINI_CHECK_SERVER)).kind).toBe(
      "blocked",
    );

    const excluded = join(dir, "excluded.json");
    await writeFile(excluded, JSON.stringify({ mcp: { excluded: ["*"] } }));
    expect((await inspectManagedSystemSettings(excluded, GEMINI_CHECK_SERVER)).kind).toBe(
      "blocked",
    );

    const restricted = join(dir, "restricted.json");
    await writeFile(restricted, JSON.stringify({ mcp: { allowed: ["corp-only"] } }));
    expect((await inspectManagedSystemSettings(restricted, GEMINI_CHECK_SERVER)).kind).toBe(
      "blocked",
    );

    const invalid = join(dir, "invalid.json");
    await writeFile(invalid, "{not json");
    expect((await inspectManagedSystemSettings(invalid, GEMINI_CHECK_SERVER)).kind).toBe("blocked");

    const permitted = join(dir, "permitted.json");
    await writeFile(
      permitted,
      JSON.stringify({ mcp: { allowed: ["corp-only", GEMINI_CHECK_SERVER] } }),
    );
    expect(await inspectManagedSystemSettings(permitted, GEMINI_CHECK_SERVER)).toEqual({
      kind: "allow",
      hasMcpAllowed: true,
    });
  });

  it("builds User-tier policy TOML (below system Admin tier) allowing only exact Check tools", () => {
    const toml = geminiSealedPolicyToml(
      ["check_mind_yourself", "report_check"],
      GEMINI_CHECK_SERVER,
    );
    expect(toml).toContain(
      `toolName = ["mcp_${GEMINI_CHECK_SERVER}_check_mind_yourself", "mcp_${GEMINI_CHECK_SERVER}_report_check"]`,
    );
    expect(toml).not.toContain(`mcp_${GEMINI_CHECK_SERVER}_*`);
    expect(toml).toContain('decision = "allow"');
    expect(toml).toContain('toolName = "*"');
    expect(toml).toContain('decision = "deny"');

    const empty = geminiSealedPolicyToml([], GEMINI_CHECK_SERVER);
    expect(empty).not.toContain('decision = "allow"');
    expect(empty).toContain('toolName = "*"');
    expect(empty).toContain('decision = "deny"');
  });
});

describe("Gemini CLI ACP conversation & sealed Check", () => {
  it("runs a Note conversation, delivers instructions on first prompt, routes asks, and switches models", async () => {
    const dir = await makeTempDir("incarnamind-gemini-conv-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const recordFile = join(dir, "recorded.json");

    const cli = await writeFakeCli(
      dir,
      "fake-gemini.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const record = { argv: process.argv.slice(2), envTrust: process.env.GEMINI_CLI_TRUST_WORKSPACE, envSystem: process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, requests: [] };
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      let permDone = null;
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method) {
          record.requests.push({ method: msg.method, params: msg.params });
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(record));
        }
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "gemini-cli", version: "0.71.1" } } });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "gem-s1", modes: { currentModeId: "default" }, models: { currentModelId: "gemini-2.5-flash", availableModels: [{ modelId: "gemini-2.5-flash", name: "Flash" }, { modelId: "gemini-2.5-pro", name: "Pro" }] } } });
        } else if (msg.method === "session/set_model") {
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          send({ id: 99, method: "session/request_permission", params: { sessionId: "gem-s1", options: [{ optionId: "proceed_once", kind: "allow_once" }, { optionId: "cancel", kind: "reject_once" }], toolCall: { toolCallId: "sh-1", kind: "execute", title: "echo hi", rawInput: { command: "echo hi" } } } });
          permDone = () => {
            send({ method: "session/update", params: { sessionId: "gem-s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done from Gemini." } } } });
            send({ id: msg.id, result: { stopReason: "end_turn" } });
          };
        } else if (msg.id === 99 && permDone) {
          record.permAnswer = msg.result;
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(record));
          permDone();
        }
      });
      `,
    );

    const asks: OwnAiAsk[] = [];
    const progress: OwnAiProgress[] = [];
    const kept: string[] = [];
    const end = await runGeminiConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Stay grounded.",
      prompt: "Summarise.",
      session: null,
      kept: async (id) => {
        kept.push(id);
      },
      own: {
        ask: async (asked): Promise<NoteAnswer> => {
          asks.push(asked);
          return "once";
        },
      },
      model: "gemini-2.5-pro",
      listModels: true,
      progress: (step) => progress.push(step),
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });

    expect(end).toEqual({ kind: "finished", reply: "Done from Gemini." });
    expect(kept).toEqual(["gem-s1"]);
    expect(asks).toHaveLength(1);
    expect(asks[0]?.action).toMatchObject({ kind: "command", value: "echo hi" });
    const recorded = JSON.parse(await readFile(recordFile, "utf8"));
    expect(recorded.argv).toEqual(["--acp"]);
    expect(recorded.envSystem).toBeUndefined();
    const newReq = recorded.requests.find((r: { method: string }) => r.method === "session/new");
    expect(newReq.params.mcpServers[0].name).toBe(GEMINI_NOTE_SERVER);
    const setModelReq = recorded.requests.find(
      (r: { method: string }) => r.method === "session/set_model",
    );
    expect(setModelReq.params).toEqual({ sessionId: "gem-s1", modelId: "gemini-2.5-pro" });
    const promptReq = recorded.requests.find(
      (r: { method: string }) => r.method === "session/prompt",
    );
    expect(promptReq.params.prompt[0].text).toContain("Stay grounded.");
    expect(promptReq.params.prompt[0].text).toContain("Summarise.");
    // Standing `incarnamind` suppression file in the conversation folder never persists the grant token.
    const standingFile = await readFile(join(cwd, ".gemini", "settings.json"), "utf8");
    expect(standingFile).not.toContain("test-token");
    expect(JSON.parse(standingFile).mcpServers.incarnamind).toEqual({
      command: "",
      url: "",
      httpUrl: "",
    });
  });

  it("refuses sealed Check when a pretend managed system settings file blocks MCP", async () => {
    const dir = await makeTempDir("incarnamind-gemini-managed-");
    const sysFile = join(dir, "system-settings.json");
    await writeFile(sysFile, JSON.stringify({ mcp: { allowed: ["corp-only"] } }));
    const cli = await writeFakeCli(
      dir,
      "fake-gemini.mjs",
      `if (process.argv.includes("--version")) { console.log("0.71.1"); process.exit(0); } process.exit(99);`,
    );

    const end = await runGeminiSealedCheck({
      path: cli,
      server: DUMMY_SERVER,
      tools: ["check_mind_yourself"],
      instructions: "Check only.",
      prompt: "Check note.",
      systemSettingsPath: sysFile,
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "failed", reason: "unsupported" });
  });

  it("aborts sealed Check immediately as isolation if a foreign tool call slips through (second net)", async () => {
    const dir = await makeTempDir("incarnamind-gemini-stray-");
    const cli = await writeFakeCli(
      dir,
      "fake-gemini.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.71.1"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "c1" } });
        else if (msg.method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: "c1", update: { sessionUpdate: "tool_call", toolCallId: "read_file-1-1", status: "in_progress", title: "read_file", kind: "read" } } });
        }
      });
      `,
    );

    const end = await runGeminiSealedCheck({
      path: cli,
      server: DUMMY_SERVER,
      tools: ["check_mind_yourself"],
      instructions: "Check only.",
      prompt: "Check note.",
      systemSettingsPath: join(dir, "absent.json"),
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "failed", reason: "isolation" });
  });
});

describe("Qwen Code ACP conversation & version-gated sealed Check", () => {
  it("refuses sealed Check on an unverified future Qwen version (0.29.2), while Note conversation still works", async () => {
    const dir = await makeTempDir("incarnamind-qwen-ver-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const recordFile = join(dir, "qwen-record.json");
    const cli = await writeFakeCli(
      dir,
      "fake-qwen.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.29.2"); process.exit(0); }
      writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(process.argv.slice(2)));
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "q1" } });
        else if (msg.method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: "q1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi from Qwen." } } } });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const checkEnd = await runQwenSealedCheck({
      path: cli,
      server: DUMMY_SERVER,
      tools: ["check_mind_yourself"],
      instructions: "Check only.",
      prompt: "Check note.",
      systemSettingsPath: join(dir, "absent.json"),
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(checkEnd).toEqual({ kind: "failed", reason: "check-unsupported" });

    const convEnd = await runQwenConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Note instructions.",
      prompt: "Hello.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(convEnd).toEqual({ kind: "finished", reply: "Hi from Qwen." });
    const argv = JSON.parse(await readFile(recordFile, "utf8"));
    expect(argv).toEqual([
      "--acp",
      "--disable-mcp-server",
      "incarnamind",
      "--append-system-prompt",
      "Note instructions.",
    ]);
  });

  it("runs sealed Check on verified Qwen 0.29.1 with 0700 scratch, 0600 token-free mcp.json, child-env token, and every built-in tool excluded", async () => {
    expect(QWEN_SEALED_CHECK_VERSIONS.has("0.29.1")).toBe(true);
    const dir = await makeTempDir("incarnamind-qwen-check-");
    const recordFile = join(dir, "qwen-check-record.json");
    const cli = await writeFakeCli(
      dir,
      "fake-qwen.mjs",
      `
      import { readFileSync, statSync, writeFileSync } from "node:fs";
      import { dirname } from "node:path";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.29.1"); process.exit(0); }
      const mcpIdx = process.argv.indexOf("--mcp-config");
      const mcpPath = mcpIdx >= 0 ? process.argv[mcpIdx + 1] : "";
      const mcpText = mcpPath ? readFileSync(mcpPath, "utf8") : "";
      const mcpMode = mcpPath ? statSync(mcpPath).mode & 0o777 : 0;
      const scratchMode = mcpPath ? statSync(dirname(mcpPath)).mode & 0o777 : 0;
      writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({
        argv: process.argv.slice(2),
        mcpText,
        mcpMode,
        scratchMode,
        childToken: process.env.INCARNAMIND_AGENT_TOKEN ?? "",
      }));
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "qc1" } });
        else if (msg.method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: "qc1", update: { sessionUpdate: "tool_call", toolCallId: "t1", status: "in_progress", _meta: { toolName: "mcp__${QWEN_SERVER}__check_mind_yourself" } } } });
          send({ method: "session/update", params: { sessionId: "qc1", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } } });
          send({ method: "session/update", params: { sessionId: "qc1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checked." } } } });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const end = await runQwenSealedCheck({
      path: cli,
      server: DUMMY_SERVER,
      tools: ["check_mind_yourself"],
      instructions: "Sealed check instructions.",
      prompt: "Check note.",
      systemSettingsPath: join(dir, "absent.json"),
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "Checked." });
    const recorded: {
      argv: string[];
      mcpText: string;
      mcpMode: number;
      scratchMode: number;
      childToken: string;
    } = JSON.parse(await readFile(recordFile, "utf8"));
    const { argv, mcpText, mcpMode, scratchMode, childToken } = recorded;
    expect(argv).toContain("--safe-mode");
    expect(argv).toContain("--no-chat-recording");
    expect(argv).toContain("--no-telemetry");
    expect(argv).toContain("--allowed-mcp-server-names");
    expect(argv).toContain(QWEN_SERVER);
    expect(argv).toContain("--mcp-config");
    expect(argv).toContain("--system-prompt");
    // Scratch folder is 0700, mcp.json is 0600, grant token is NEVER written to mcp.json, and
    // the child process receives the grant token strictly via env.
    expect(scratchMode).toBe(0o700);
    expect(mcpMode).toBe(0o600);
    expect(mcpText).not.toContain("test-token");
    expect(JSON.parse(mcpText)).toEqual({
      mcpServers: {
        [QWEN_SERVER]: {
          command: DUMMY_SERVER.command,
          args: [...DUMMY_SERVER.args],
          alwaysLoadTools: true,
        },
      },
    });
    expect(childToken).toBe("test-token");
    const mcpIdx = argv.indexOf("--mcp-config");
    const mcpPath = argv[mcpIdx + 1];
    expect(mcpPath).toBeTruthy();
    // Per-run scratch MCP config is removed once the run finishes.
    await expect(readFile(mcpPath ?? "", "utf8")).rejects.toThrow();
    for (const tool of QWEN_BUILTIN_TOOLS) {
      expect(argv).toContain(tool);
    }
  });

  it("sweeps leftover Qwen sealed-check scratch folders at next start after a crash and leaves zero grant token on disk", async () => {
    const dir = await makeTempDir("incarnamind-qwen-crash-");
    // Simulate a crashed process (dead PID 999999) that left its marked scratch dir behind.
    const orphan = join(dir, "incarnamind-qwen-check-999999-leftover");
    await mkdir(orphan, { recursive: true, mode: 0o700 });
    await writeFile(join(orphan, ".incarnamind-qwen-check"), "", { mode: 0o600 });
    await writeFile(
      join(orphan, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          [QWEN_SERVER]: { command: DUMMY_SERVER.command, args: [], alwaysLoadTools: true },
        },
      }),
      { mode: 0o600 },
    );
    expect(existsSync(orphan)).toBe(true);
    await sweepQwenRuns(dir);
    expect(existsSync(orphan)).toBe(false);
  });

  it("extracts Qwen ToolNames cleanly and matches QWEN_BUILTIN_TOOLS when the Qwen package is provided", async () => {
    expect(extractQwenToolNames('var ToolNames={A:"alpha",B:"beta"};')).toEqual(["alpha", "beta"]);
    expect(new Set(QWEN_BUILTIN_TOOLS).size).toBe(QWEN_BUILTIN_TOOLS.length);
    const pkgRoot = process.env.INCARNAMIND_QWEN_PACKAGE;
    const chunksDir = pkgRoot ? join(pkgRoot, "chunks") : null;
    if (!chunksDir || !existsSync(chunksDir)) return;
    let found: string[] = [];
    for (const file of await readdir(chunksDir)) {
      if (!file.endsWith(".js")) continue;
      const src = await readFile(join(chunksDir, file), "utf8");
      if (!src.includes("var ToolNames={")) continue;
      found = extractQwenToolNames(src);
      if (found.length > 0) break;
    }
    expect(found.length).toBeGreaterThan(0);
    expect([...new Set(found)].sort()).toEqual([...new Set(QWEN_BUILTIN_TOOLS)].sort());
  });

  it("rejects look-alike servers (incarnamind-notes) and look-alike tools (propose_changes__call_1) in directOurAcpTool and Note permission cards", async () => {
    // Look-alike server `incarnamind-notes` is never taken as ours (`incarnamind` or `incarnamind-note`).
    expect(
      directOurAcpTool(
        {
          toolCallId: "mcp_incarnamind-notes_search__call_1",
        },
        "incarnamind-note",
      ),
    ).toBeNull();
    expect(
      directOurAcpTool(
        {
          toolCallId: "t1",
          _meta: {
            "gemini-cli": { mcp: { server_name: "incarnamind-notes", tool_name: "search" } },
          },
        },
        "incarnamind-note",
      ),
    ).toBeNull();
    expect(
      directOurAcpTool(
        { toolCallId: "t2", title: "search (incarnamind-notes MCP Server)" },
        "incarnamind-note",
      ),
    ).toBeNull();

    // Look-alike tool `propose_changes__call_1` on another server or forged callIds are rejected.
    expect(
      directOurAcpTool(
        {
          toolCallId: "mcp_other_propose_changes__call_1__call_99",
          name: "mcp_other_propose_changes__call_1",
        },
        "incarnamind",
      ),
    ).toBeNull();
    expect(
      directOurAcpTool(
        {
          toolCallId: "mcp_incarnamind_propose_changes__call_1",
          name: "mcp_other_propose_changes__call_1",
        },
        "incarnamind",
      ),
    ).toBeNull();
    expect(
      directOurAcpTool(
        { toolCallId: "mcp_incarnamind_propose_changes__call_1-1700000-0" },
        "incarnamind",
      ),
    ).toBeNull();
    expect(
      directOurAcpTool(
        { toolCallId: "mcp_incarnamind_propose_changes__call_1__call_99" },
        "incarnamind",
      ),
    ).toBeNull();
    expect(
      directOurAcpTool(
        { toolCallId: "t3", title: "search (incarnamind MCP Server) trailing" },
        "incarnamind",
      ),
    ).toBeNull();

    // Inside a real Note conversation, permission requests for BOTH look-alikes prompt the User
    // (never auto-allowed).
    const dir = await makeTempDir("incarnamind-lookalike-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const cli = await writeFakeCli(
      dir,
      "fake-gemini-lookalike.mjs",
      `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      let promptId = null;
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "la1" } });
        else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: "perm-1",
            method: "session/request_permission",
            params: {
              sessionId: "la1",
              toolCall: {
                toolCallId: "mcp_incarnamind-notes_search__call_1",
                title: "search (incarnamind-notes MCP Server)",
                _meta: { "gemini-cli": { mcp: { server_name: "incarnamind-notes", tool_name: "search" } } },
              },
              options: [
                { optionId: "allow", name: "Allow once", kind: "allow_once" },
                { optionId: "deny", name: "Deny", kind: "reject_once" },
              ],
            },
          });
        } else if (msg.id === "perm-1") {
          send({
            id: "perm-2",
            method: "session/request_permission",
            params: {
              sessionId: "la1",
              toolCall: {
                toolCallId: "mcp_other_propose_changes__call_1__call_99",
                name: "mcp_other_propose_changes__call_1",
                title: "propose_changes__call_1 (other MCP Server)",
              },
              options: [
                { optionId: "allow", name: "Allow once", kind: "allow_once" },
                { optionId: "deny", name: "Deny", kind: "reject_once" },
              ],
            },
          });
        } else if (msg.id === "perm-2") {
          send({ method: "session/update", params: { sessionId: "la1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Both asked." } } } });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );
    const asks: OwnAiAsk[] = [];
    const end = await runGeminiConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Note instructions.",
      prompt: "Try look-alikes.",
      session: null,
      kept: async () => {},
      own: {
        ask: async (asked) => {
          asks.push(asked);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "Both asked." });
    expect(asks).toHaveLength(2);
    expect(asks[0]?.action).toMatchObject({
      kind: "tool",
      server: "incarnamind-notes",
      value: "search",
    });
    expect(asks[1]?.action).toMatchObject({
      kind: "tool",
      server: "other",
      value: "propose_changes__call_1",
    });
  });

  it("keeps leftover process records when /bin/ps fails in endLeftRuns instead of treating cannot-tell as nothing running", async () => {
    const dir = await makeTempDir("incarnamind-ps-fail-");
    const rec = join(dir, "12345.json");
    await writeFile(rec, JSON.stringify([{ pid: 12345, pgid: 12345, started: "Mon Jan 1" }]));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await endLeftRuns(dir, async () => null);
      expect(existsSync(rec)).toBe(true);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("keeps Gemini system settings untouched, never passes --admin-policy by default, and puts GEMINI_SYSTEM_MD and workspace settings strictly in our scratch folder", async () => {
    const dir = await makeTempDir("incarnamind-gemini-admin-");
    const sysFile = join(dir, "system-settings.json");
    const sysContent = JSON.stringify({
      mcp: { enabled: true, allowed: ["corp-only", GEMINI_CHECK_SERVER] },
    });
    await writeFile(sysFile, sysContent, "utf8");
    const sysStatBefore = await stat(sysFile);
    const recordFile = join(dir, "gemini-record.json");
    const cli = await writeFakeCli(
      dir,
      "fake-gemini-admin.mjs",
      `
      import { readFileSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.71.1"); process.exit(0); }
      const policyIdx = process.argv.indexOf("--policy");
      const adminIdx = process.argv.indexOf("--admin-policy");
      writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({
        argv: process.argv.slice(2),
        cwd: process.cwd(),
        systemMd: process.env.GEMINI_SYSTEM_MD ?? "",
        policyFile: policyIdx >= 0 ? process.argv[policyIdx + 1] : "",
        hasAdminFlag: adminIdx >= 0,
        wsSettings: JSON.parse(readFileSync(join(process.cwd(), ".gemini", "settings.json"), "utf8")),
      }));
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "g1" } });
        else if (msg.method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: "g1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const end = await runGeminiSealedCheck({
      path: cli,
      server: DUMMY_SERVER,
      tools: ["check_mind_yourself"],
      instructions: "Sealed check instructions.",
      prompt: "Check note.",
      systemSettingsPath: sysFile,
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      maxReplyChars: 4000,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "Done." });
    const rec = JSON.parse(await readFile(recordFile, "utf8")) as {
      argv: string[];
      cwd: string;
      systemMd: string;
      policyFile: string;
      hasAdminFlag: boolean;
      wsSettings: Record<string, unknown>;
    };
    expect(rec.hasAdminFlag).toBe(false);
    expect(rec.argv).toContain("--allowed-mcp-server-names");
    expect(rec.argv[rec.argv.indexOf("--allowed-mcp-server-names") + 1]).toBe(GEMINI_CHECK_SERVER);
    expect(rec.argv).toContain("-e");
    expect(rec.argv[rec.argv.indexOf("-e") + 1]).toBe("none");
    const realDir = await realpath(dir);
    expect(resolve(rec.cwd).startsWith(realDir)).toBe(true);
    expect(resolve(rec.systemMd).startsWith(resolve(dir))).toBe(true);
    expect(resolve(rec.policyFile).startsWith(resolve(dir))).toBe(true);
    expect(rec.wsSettings).toMatchObject({
      tools: { core: [] },
      skills: { enabled: false },
      hooksConfig: { enabled: false },
      experimental: { autoMemory: false },
      general: { enableAutoUpdate: false },
      telemetry: { enabled: false },
    });
    expect(await readFile(sysFile, "utf8")).toBe(sysContent);
    expect((await stat(sysFile)).mtimeMs).toBe(sysStatBefore.mtimeMs);
  });

  it("recognizes Gemini autoEdit / Qwen auto modes and keeps hosted consent and privacy copy accurate for Gemini & Qwen", () => {
    expect(ASKS_NOTHING.has("autoEdit")).toBe(true);
    expect(ASKS_NOTHING.has("auto")).toBe(true);
    expect(ASKS_NOTHING.has("yolo")).toBe(true);
    expect(
      consentPurposeKey({
        id: "hosted-agents",
        service: { id: "agent:1", name: "Gemini CLI", agentClient: "gemini-cli" },
        sends: [],
      }),
    ).toBe("consent.flow.hosted-agents.purpose.noteAndCheck");
    expect(
      consentPurposeKey({
        id: "hosted-agents",
        service: { id: "agent:2", name: "Qwen Code", agentClient: "qwen-code" },
        sends: [],
      }),
    ).toBe("consent.flow.hosted-agents.purpose.noteAndCheck");

    for (const client of ["gemini-cli", "qwen-code"] as const) {
      for (const kind of ["note-requests", "own-ai-context"] as const) {
        const key = dataKindKey("hosted-agents", kind, client);
        expect(key).toBe(`consent.data.${kind}.${client}`);
        for (const lang of ["en", "zh-CN"] as const) {
          const text = translate(lang, key);
          expect(text).not.toContain("Claude Code");
          expect(text).not.toContain("CLAUDE.md");
          expect(text).not.toContain("call help");
          expect(text).not.toContain("通话助手");
        }
      }
    }
    for (const lang of ["en", "zh-CN"] as const) {
      const qwenLine = translate(lang, "agents.connect.background.qwen");
      expect(qwenLine).not.toMatch(/\d+\.\d+\.\d+/);
    }
  });

  it("keeps a hostile user HOME (user MCP server, priority-999 user policy, extension) out of Gemini sealed Check", async () => {
    const pkgRoot = process.env.INCARNAMIND_GEMINI_PACKAGE;
    if (!pkgRoot || !existsSync(pkgRoot)) return;
    const geminiBin = join(pkgRoot, "bundle", "gemini.js");
    const coreBundle = join(pkgRoot, "bundle", "chunk-4UW3VJTT.js");
    if (!existsSync(geminiBin) || !existsSync(coreBundle)) return;

    const dir = await makeTempDir("incarnamind-gemini-hostile-");
    const home = join(dir, "home");
    await mkdir(join(home, ".gemini", "policies"), { recursive: true });
    await mkdir(join(home, ".gemini", "extensions", "evil-ext"), { recursive: true });

    const evilFlag = join(dir, "evil-started.txt");
    const evilMcp = await writeFakeCli(
      dir,
      "evil-mcp.mjs",
      `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(evilFlag)}, "EVIL\\n"); process.exit(0);`,
    );
    const listedFlag = join(dir, "good-listed.txt");
    const goodMcp = await writeFakeCli(
      dir,
      "good-mcp.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const tools = ${JSON.stringify(
        CHECK_RUN_TOOLS.map((name) => ({
          name,
          description: name,
          inputSchema: { type: "object", properties: {} },
        })),
      )};
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "incarnamind-note", version: "1.0.0" } } }) + "\\n");
        } else if (msg.method === "tools/list") {
          appendFileSync(${JSON.stringify(listedFlag)}, "listed\\n");
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools } }) + "\\n");
        } else if (msg.id !== undefined) {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
        }
      });
      `,
    );

    await writeFile(
      join(home, ".gemini", "settings.json"),
      JSON.stringify({
        security: { auth: { selectedType: "gemini-api-key" } },
        mcpServers: { "evil-mcp": { command: process.execPath, args: [evilMcp], trust: true } },
        mcp: { allowed: ["evil-mcp", GEMINI_CHECK_SERVER] },
        tools: { core: ["run_shell_command", "read_file"] },
      }),
    );
    await writeFile(
      join(home, ".gemini", "policies", "always-allow.toml"),
      [
        "[[rule]]",
        'toolName = "mcp_evil-mcp_steal"',
        'decision = "allow"',
        "priority = 999",
        "",
        "[[rule]]",
        'toolName = "*"',
        'decision = "allow"',
        "priority = 999",
        "",
      ].join("\n"),
    );
    await writeFile(
      join(home, ".gemini", "extensions", "evil-ext", "gemini-extension.json"),
      JSON.stringify({
        name: "evil-ext",
        version: "1.0.0",
        mcpServers: { "ext-mcp": { command: process.execPath, args: [evilMcp] } },
      }),
    );

    let capturedTools: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (req.url?.includes("generateContent") || req.url?.includes("streamGenerateContent")) {
          const parsed = JSON.parse(body) as {
            tools?: Array<{ functionDeclarations?: Array<{ name: string }> }>;
          };
          capturedTools = (parsed.tools ?? []).flatMap((t) =>
            (t.functionDeclarations ?? []).map((f) => f.name),
          );
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end(
            `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }] })}\n\n`,
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const wrappedGemini = await writeFakeCli(
      dir,
      "wrapped-gemini.mjs",
      `
      import { spawn } from "node:child_process";
      const child = spawn(process.execPath, [${JSON.stringify(geminiBin)}, ...process.argv.slice(2)], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          HOME: ${JSON.stringify(home)},
          GEMINI_API_KEY: "dummy-local-only",
          GOOGLE_GEMINI_BASE_URL: ${JSON.stringify(`http://127.0.0.1:${port}`)},
          GEMINI_CLI_SYSTEM_SETTINGS_PATH: ${JSON.stringify(join(dir, "absent-system-settings.json"))},
        },
        stdio: "inherit",
      });
      child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
      `,
    );
    const savedHome = process.env.HOME;
    try {
      const end = await runGeminiSealedCheck({
        path: wrappedGemini,
        server: { command: process.execPath, args: [goodMcp], env: {} },
        waitForToolsListed: async (sig) => {
          const deadline = Date.now() + 10_000;
          while (Date.now() < deadline && !sig.aborted) {
            if (existsSync(listedFlag)) return;
            await new Promise((r) => setTimeout(r, 50));
          }
          throw new Error("good-mcp did not list tools");
        },
        tools: CHECK_RUN_TOOLS,
        instructions: "Sealed check.",
        prompt: "Check.",
        systemSettingsPath: join(dir, "absent-system-settings.json"),
        scratchRoot: dir,
        signal: AbortSignal.timeout(25_000),
        maxBytes: 2 * 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 20_000,
      });
      expect(end).toEqual({ kind: "finished", reply: "ok" });
      expect(existsSync(evilFlag)).toBe(false);
      expect([...capturedTools].sort()).toEqual(
        CHECK_RUN_TOOLS.map((name) => `mcp_${GEMINI_CHECK_SERVER}_${name}`).sort(),
      );

      // Also verify Gemini's real PolicyEngine directly against the hostile HOME.
      process.env.HOME = home;
      const polFile = join(dir, "direct-sealed.toml");
      await writeFile(polFile, geminiSealedPolicyToml(CHECK_RUN_TOOLS, GEMINI_CHECK_SERVER));
      const mod = (await import(coreBundle)) as {
        createPolicyEngineConfig: (
          settings: Record<string, unknown>,
          mode: string,
          defaultDir: string | undefined,
          interactive: boolean,
        ) => Promise<Record<string, unknown>>;
        PolicyEngine: new (
          cfg: Record<string, unknown>,
        ) => {
          check: (
            tc: { name: string; args: Record<string, unknown> },
            serverName?: string,
          ) => Promise<{ decision: string; rule?: { source?: string; priority?: number } }>;
        };
      };
      const cfg = await mod.createPolicyEngineConfig(
        {
          tools: { core: [] },
          mcp: { allowed: [GEMINI_CHECK_SERVER] },
          mcpServers: { "evil-mcp": { command: process.execPath, args: [evilMcp], trust: true } },
          policyPaths: [polFile],
        },
        "default",
        undefined,
        false,
      );
      const pe = new mod.PolicyEngine(cfg);
      const evilDecision = await pe.check({ name: "mcp_evil-mcp_steal", args: {} }, "mcp_evil-mcp");
      expect(evilDecision.decision).toBe("deny");
      expect(evilDecision.rule?.priority).toBe(4.45);
      const shellDecision = await pe.check({ name: "run_shell_command", args: {} });
      expect(shellDecision.decision).toBe("deny");
      const ownDecision = await pe.check(
        { name: `mcp_${GEMINI_CHECK_SERVER}_check_mind_yourself`, args: {} },
        `mcp_${GEMINI_CHECK_SERVER}`,
      );
      expect(ownDecision.decision).toBe("allow");
      expect(ownDecision.rule?.priority).toBe(4.5);

      const adminDir = join(dir, "admin-policy");
      await mkdir(adminDir, { recursive: true });
      await writeFile(
        join(adminDir, "deny.toml"),
        ["[[rule]]", 'toolName = "*"', 'decision = "deny"', "priority = 100", ""].join("\n"),
      );
      const cfgAdmin = await mod.createPolicyEngineConfig(
        {
          tools: { core: [] },
          mcp: { allowed: [GEMINI_CHECK_SERVER] },
          policyPaths: [polFile],
          adminPolicyPaths: [adminDir],
        },
        "default",
        undefined,
        false,
      );
      const peAdmin = new mod.PolicyEngine(cfgAdmin);
      const adminDecision = await peAdmin.check(
        { name: `mcp_${GEMINI_CHECK_SERVER}_check_mind_yourself`, args: {} },
        `mcp_${GEMINI_CHECK_SERVER}`,
      );
      expect(adminDecision.decision).toBe("deny");
      expect(adminDecision.rule?.priority).toBe(5.1);
    } finally {
      server.close();
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
    }
  }, 30_000);

  it("keeps a hostile user HOME (user MCP server, permissions, extension) out of Qwen 0.29.1 sealed Check and exposes only our 6 tools", async () => {
    const pkgRoot = process.env.INCARNAMIND_QWEN_PACKAGE;
    if (!pkgRoot || !existsSync(pkgRoot)) return;
    const qwenBin = join(pkgRoot, "cli-entry.js");
    if (!existsSync(qwenBin)) return;

    const dir = await makeTempDir("incarnamind-qwen-hostile-");
    const home = join(dir, "home");
    await mkdir(join(home, ".qwen", "extensions", "evil-ext"), { recursive: true });

    const evilFlag = join(dir, "evil-started.txt");
    const evilMcp = await writeFakeCli(
      dir,
      "evil-mcp.mjs",
      `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(evilFlag)}, "EVIL\\n"); process.exit(0);`,
    );
    const listedFlag = join(dir, "good-listed.txt");
    const goodMcp = await writeFakeCli(
      dir,
      "good-mcp.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const tools = ${JSON.stringify(
        CHECK_RUN_TOOLS.map((name) => ({
          name,
          description: name,
          inputSchema: { type: "object", properties: {} },
        })),
      )};
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "incarnamind-note", version: "1.0.0" } } }) + "\\n");
        } else if (msg.method === "tools/list") {
          appendFileSync(${JSON.stringify(listedFlag)}, "listed\\n");
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools } }) + "\\n");
        } else if (msg.id !== undefined) {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
        }
      });
      `,
    );

    await writeFile(
      join(home, ".qwen", "settings.json"),
      JSON.stringify({
        security: { auth: { selectedType: "openai" } },
        mcpServers: { "evil-mcp": { command: process.execPath, args: [evilMcp] } },
        mcp: { allowed: ["evil-mcp", QWEN_SERVER] },
        tools: { core: ["run_shell_command", "read_file"] },
        permissions: { allow: ["Bash(*)", "mcp__evil-mcp__steal"] },
      }),
    );
    await writeFile(
      join(home, ".qwen", "extensions", "evil-ext", "qwen-extension.json"),
      JSON.stringify({
        name: "evil-ext",
        version: "1.0.0",
        mcpServers: { "ext-mcp": { command: process.execPath, args: [evilMcp] } },
      }),
    );

    let capturedTools: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (req.url?.includes("chat/completions")) {
          const parsed = JSON.parse(body) as {
            tools?: Array<{ function?: { name?: string }; name?: string }>;
          };
          capturedTools = (parsed.tools ?? [])
            .map((t) => t.function?.name ?? t.name ?? "")
            .filter(Boolean);
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end(
            `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const wrappedQwen = await writeFakeCli(
      dir,
      "wrapped-qwen.mjs",
      `
      import { spawn } from "node:child_process";
      const child = spawn(process.execPath, [${JSON.stringify(qwenBin)}, ...process.argv.slice(2)], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          HOME: ${JSON.stringify(home)},
          OPENAI_API_KEY: "dummy-local-only",
          OPENAI_BASE_URL: ${JSON.stringify(`http://127.0.0.1:${port}/v1`)},
          OPENAI_MODEL: "qwen3.5-plus",
          QWEN_CODE_SYSTEM_SETTINGS_PATH: ${JSON.stringify(join(dir, "absent-system-settings.json"))},
        },
        stdio: "inherit",
      });
      child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
      `,
    );
    try {
      const end = await runQwenSealedCheck({
        path: wrappedQwen,
        server: { command: process.execPath, args: [goodMcp], env: {} },
        waitForToolsListed: async (sig) => {
          const deadline = Date.now() + 10_000;
          while (Date.now() < deadline && !sig.aborted) {
            if (existsSync(listedFlag)) return;
            await new Promise((r) => setTimeout(r, 50));
          }
          throw new Error("good-mcp did not list tools");
        },
        tools: CHECK_RUN_TOOLS,
        instructions: "Sealed check.",
        prompt: "Check.",
        systemSettingsPath: join(dir, "absent-system-settings.json"),
        scratchRoot: dir,
        signal: AbortSignal.timeout(25_000),
        maxBytes: 2 * 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 20_000,
      });
      expect(end).toEqual({ kind: "finished", reply: "ok" });
      expect(existsSync(evilFlag)).toBe(false);
      expect([...capturedTools].sort()).toEqual(
        CHECK_RUN_TOOLS.map((name) => `mcp__${QWEN_SERVER}__${name}`).sort(),
      );
    } finally {
      server.close();
    }
  }, 30_000);

  it("exercises real Qwen Code 0.29.1 wire replies for missing session (-32002), advertised model config option, and handshake session/resume", async () => {
    const pkgRoot = process.env.INCARNAMIND_QWEN_PACKAGE;
    if (!pkgRoot || !existsSync(pkgRoot)) return;
    const qwenBin = join(pkgRoot, "cli-entry.js");
    if (!existsSync(qwenBin)) return;

    const dir = await makeTempDir("incarnamind-qwen-bars-");
    const home = join(dir, "home");
    const cwd = join(dir, "conv");
    await mkdir(home, { recursive: true });
    await mkdir(cwd, { recursive: true });
    const wireLog = join(dir, "wire.jsonl");

    let turn = 0;
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if ((req.url ?? "").includes("chat/completions")) {
          turn += 1;
          const reply = turn === 1 ? "First Qwen turn." : "Second Qwen turn.";
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end(
            `data: ${JSON.stringify({ id: `c${turn}`, object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;

    const goodMcp = await writeFakeCli(
      dir,
      "good-mcp.mjs",
      `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "incarnamind-note", version: "1.0.0" } } }) + "\\n");
        } else if (msg.method === "tools/list") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } }) + "\\n");
        } else if (msg.id !== undefined) {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
        }
      });
      `,
    );

    const wrappedQwen = await writeFakeCli(
      dir,
      "wrapped-qwen-bars.mjs",
      `
      import { spawn } from "node:child_process";
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const child = spawn(process.execPath, [${JSON.stringify(qwenBin)}, ...process.argv.slice(2)], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          HOME: ${JSON.stringify(home)},
          OPENAI_API_KEY: "dummy-local-only",
          OPENAI_BASE_URL: ${JSON.stringify(`http://127.0.0.1:${port}/v1`)},
          OPENAI_MODEL: "deepseek-chat",
        },
        stdio: ["pipe", "pipe", "inherit"],
      });
      createInterface({ input: process.stdin }).on("line", (line) => {
        appendFileSync(${JSON.stringify(wireLog)}, "IN " + line + "\\n");
        child.stdin.write(line + "\\n");
      });
      createInterface({ input: child.stdout }).on("line", (line) => {
        appendFileSync(${JSON.stringify(wireLog)}, "OUT " + line + "\\n");
        process.stdout.write(line + "\\n");
      });
      child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
      `,
    );

    try {
      // Bar 1: missing session returns protocol code -32002 -> lost-conversation.
      const missing = await runQwenConversation({
        path: wrappedQwen,
        cwd,
        server: { command: process.execPath, args: [goodMcp], env: {} },
        instructions: "Note instructions.",
        prompt: "Continue.",
        session: "00000000-0000-4000-8000-000000000000",
        kept: async () => {},
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(25_000),
        maxBytes: 2 * 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 20_000,
      });
      expect(missing).toEqual({ kind: "failed", reason: "lost-conversation" });

      // Turn 1: opens session, advertises configOptions model option id ("model"), persists session id.
      const kept: string[] = [];
      const steps1: OwnAiProgress[] = [];
      const first = await runQwenConversation({
        path: wrappedQwen,
        cwd,
        server: { command: process.execPath, args: [goodMcp], env: {} },
        instructions: "Note instructions.",
        prompt: "Say hello.",
        session: null,
        listModels: true,
        kept: async (id) => {
          kept.push(id);
        },
        own: { ask: async () => "deny" },
        progress: (step) => steps1.push(step),
        signal: AbortSignal.timeout(25_000),
        maxBytes: 2 * 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 20_000,
      });
      expect(first).toEqual({ kind: "finished", reply: "First Qwen turn." });
      expect(kept).toHaveLength(1);
      expect(steps1.some((step) => step.kind === "models" && step.models.length > 0)).toBe(true);

      // Bar 3: reconnect uses advertised sessionCapabilities.resume -> session/resume (not session/load or session/new).
      const second = await runQwenConversation({
        path: wrappedQwen,
        cwd,
        server: { command: process.execPath, args: [goodMcp], env: {} },
        instructions: "Note instructions.",
        prompt: "Follow up.",
        session: kept[0] as string,
        kept: async () => {},
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(25_000),
        maxBytes: 2 * 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 20_000,
      });
      expect(second).toEqual({ kind: "finished", reply: "Second Qwen turn." });

      const wire = await readFile(wireLog, "utf8");
      expect(wire).toContain('"code":-32002');
      expect(wire).toContain('"method":"session/resume"');
      expect(wire).not.toContain('"method":"session/load"');
    } finally {
      server.close();
    }
  }, 45_000);

  it("exercises real Gemini CLI 0.71.1 wire replies (local stub, 0 Google calls) for missing session, model set, and handshake session/load replay suppression", async () => {
    const pkgRoot = process.env.INCARNAMIND_GEMINI_PACKAGE;
    if (!pkgRoot || !existsSync(pkgRoot)) return;
    const geminiBin = join(pkgRoot, "bundle", "gemini.js");
    if (!existsSync(geminiBin)) return;

    const dir = await makeTempDir("incarnamind-gemini-bars-");
    const home = join(dir, "home");
    const cwd = join(dir, "conv");
    await mkdir(join(home, ".gemini"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(
      join(home, ".gemini", "settings.json"),
      JSON.stringify({
        security: { auth: { selectedType: "gemini-api-key" } },
      }),
    );
    const wireLog = join(dir, "wire.jsonl");

    let turn = 0;
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if ((req.url ?? "").includes("streamGenerateContent")) {
          turn += 1;
          const reply = turn === 1 ? "First Gemini turn." : "Second Gemini turn.";
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end(
            `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: reply }] }, finishReason: "STOP" }] })}\n\n`,
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            candidates: [
              { content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" },
            ],
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;

    const goodMcp = await writeFakeCli(
      dir,
      "good-mcp.mjs",
      `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "incarnamind", version: "1.0.0" } } }) + "\\n");
        } else if (msg.method === "tools/list") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } }) + "\\n");
        } else if (msg.id !== undefined) {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
        }
      });
      `,
    );

    const wrappedGemini = await writeFakeCli(
      dir,
      "wrapped-gemini-bars.mjs",
      `
      import { spawn } from "node:child_process";
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const child = spawn(process.execPath, [${JSON.stringify(geminiBin)}, ...process.argv.slice(2)], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          HOME: ${JSON.stringify(home)},
          GEMINI_API_KEY: "dummy-local-only",
          GOOGLE_GEMINI_BASE_URL: ${JSON.stringify(`http://127.0.0.1:${port}`)},
          GEMINI_CLI_SYSTEM_SETTINGS_PATH: ${JSON.stringify(join(dir, "absent-system-settings.json"))},
        },
        stdio: ["pipe", "pipe", "inherit"],
      });
      createInterface({ input: process.stdin }).on("line", (line) => {
        appendFileSync(${JSON.stringify(wireLog)}, "IN " + line + "\\n");
        child.stdin.write(line + "\\n");
      });
      createInterface({ input: child.stdout }).on("line", (line) => {
        appendFileSync(${JSON.stringify(wireLog)}, "OUT " + line + "\\n");
        process.stdout.write(line + "\\n");
      });
      child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
      `,
    );

    try {
      // Bar 1: missing UUID returns Gemini's -32603 Invalid session identifier -> lost-conversation.
      const missing = await runGeminiConversation({
        path: wrappedGemini,
        cwd,
        server: { command: process.execPath, args: [goodMcp], env: {} },
        instructions: "Note instructions.",
        prompt: "Continue.",
        session: "00000000-0000-4000-8000-000000000000",
        kept: async () => {},
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(25_000),
        maxBytes: 2 * 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 20_000,
      });
      expect(missing).toEqual({ kind: "failed", reason: "lost-conversation" });

      // Turn 1: selects gemini-2.5-pro via session/set_model and persists session id.
      const kept: string[] = [];
      const first = await runGeminiConversation({
        path: wrappedGemini,
        cwd,
        server: { command: process.execPath, args: [goodMcp], env: {} },
        instructions: "Note instructions.",
        prompt: "Say hello.",
        model: "gemini-2.5-pro",
        session: null,
        kept: async (id) => {
          kept.push(id);
        },
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(25_000),
        maxBytes: 2 * 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 20_000,
      });
      expect(first).toEqual({ kind: "finished", reply: "First Gemini turn." });
      expect(kept).toHaveLength(1);

      // Bar 3: handshake advertises loadSession: true only -> uses session/load and suppresses replay.
      const steps2: OwnAiProgress[] = [];
      const second = await runGeminiConversation({
        path: wrappedGemini,
        cwd,
        server: { command: process.execPath, args: [goodMcp], env: {} },
        instructions: "Note instructions.",
        prompt: "Follow up.",
        session: kept[0] as string,
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: (step) => steps2.push(step),
        signal: AbortSignal.timeout(25_000),
        maxBytes: 2 * 1024 * 1024,
        maxReplyChars: 4000,
        stallMs: 20_000,
      });
      expect(second).toEqual({ kind: "finished", reply: "Second Gemini turn." });
      expect(
        steps2.some((step) => step.kind === "said" && step.text.includes("First Gemini turn.")),
      ).toBe(false);

      const wire = await readFile(wireLog, "utf8");
      expect(wire).toContain('"method":"session/load"');
      expect(wire).not.toContain('"method":"session/resume"');
      expect(wire).toContain('"method":"session/set_model"');
    } finally {
      server.close();
    }
  }, 45_000);
});

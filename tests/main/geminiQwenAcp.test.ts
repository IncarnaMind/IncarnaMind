import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import type { AgentLaunch, NoteAnswer } from "../../src/core/api";
import { acpConfigOf } from "../../src/main/acpAdapter";
import {
  actionOfAcpTool,
  directOurAcpTool,
  isDirectOurAcpServer,
  questionOfAcp,
} from "../../src/main/acpAsks";
import { inspectManagedSystemSettings } from "../../src/main/gemini";
import {
  GEMINI_CHECK_SERVER,
  GEMINI_NOTE_SERVER,
  geminiSealedPolicyToml,
  runGeminiConversation,
  runGeminiSealedCheck,
} from "../../src/main/geminiAcp";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import { QWEN_BUILTIN_TOOLS, QWEN_SEALED_CHECK_VERSIONS } from "../../src/main/qwen";
import { QWEN_SERVER, runQwenConversation, runQwenSealedCheck } from "../../src/main/qwenAcp";
import { ASKS_NOTHING } from "../../src/renderer/src/components/noteAsk/ownAskWords";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";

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

  it("builds User-tier policy TOML (below system Admin tier) allowing only our server", () => {
    const toml = geminiSealedPolicyToml(GEMINI_CHECK_SERVER);
    expect(toml).toContain(`toolName = "mcp_${GEMINI_CHECK_SERVER}_*"`);
    expect(toml).toContain('decision = "allow"');
    expect(toml).toContain('toolName = "*"');
    expect(toml).toContain('decision = "deny"');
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
    expect(checkEnd).toEqual({ kind: "failed", reason: "unsupported" });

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

  it("runs sealed Check on verified Qwen 0.29.1 with --safe-mode, --allowed-mcp-server-names, and every built-in tool excluded", async () => {
    expect(QWEN_SEALED_CHECK_VERSIONS.has("0.29.1")).toBe(true);
    const dir = await makeTempDir("incarnamind-qwen-check-");
    const recordFile = join(dir, "qwen-check-record.json");
    const cli = await writeFakeCli(
      dir,
      "fake-qwen.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.29.1"); process.exit(0); }
      writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(process.argv.slice(2)));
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
    const argv: string[] = JSON.parse(await readFile(recordFile, "utf8"));
    expect(argv).toContain("--safe-mode");
    expect(argv).toContain("--no-chat-recording");
    expect(argv).toContain("--no-telemetry");
    expect(argv).toContain("--allowed-mcp-server-names");
    expect(argv).toContain(QWEN_SERVER);
    expect(argv).toContain("--mcp-config");
    expect(argv).toContain("--system-prompt");
    const mcpIdx = argv.indexOf("--mcp-config");
    const mcpPath = argv[mcpIdx + 1];
    expect(mcpPath).toBeTruthy();
    // Per-run scratch MCP config (holding the grant token) is removed once the run finishes.
    await expect(readFile(mcpPath ?? "", "utf8")).rejects.toThrow();
    for (const tool of QWEN_BUILTIN_TOOLS) {
      expect(argv).toContain(tool);
    }
  });

  it("recognizes Gemini autoEdit / Qwen auto modes and narrows hosted consent copy for Gemini & Qwen", () => {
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
  });
});

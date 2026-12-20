import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildRequestProfile,
  type RequestProfile,
  renderPerRequestStretchTablesMarkdown,
  type WireEvent,
} from "../../eval/ownAiLive/stretches";
import {
  extractToolCallInputText,
  MAX_TOOL_INPUT_CHARS,
} from "../../eval/ownAiLive/toolCallInput.mjs";

const ROOT = process.cwd();

function makeScratch(prefix: string): { root: string; home: string; tmp: string; data: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = join(root, "home");
  const tmp = join(root, "tmp");
  const data = join(root, "data");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  mkdirSync(data, { recursive: true });
  return { root, home, tmp, data };
}

function runProfile(
  args: string[],
  tempHome: string,
  tempTmp: string,
  extraEnv?: Record<string, string>,
): { stdout: string; status: number } {
  try {
    const stdout = execFileSync(
      process.execPath,
      [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--import",
        "./eval/ownAiLive/tsLoader.mjs",
        "eval/ownAiLive/profile.ts",
        ...args,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, HOME: tempHome, TMPDIR: tempTmp, ...extraEnv },
        timeout: 120_000,
      },
    );
    return { stdout, status: 0 };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { stdout: `${e.stdout ?? ""}${e.stderr ?? ""}`, status: e.status ?? 1 };
  }
}

describe("program tool call input text in live profile records (#4392)", () => {
  it("extracts command line for run_command, path for read_file, and tool name + args for call_mcp_tool", () => {
    expect(
      extractToolCallInputText({
        name: "run_command",
        toolKind: "execute",
        rawInput: {
          CommandLine: "rg -n 'Northwind' library/",
          Cwd: "/tmp/work",
          env: { SECRET_KEY: "must-not-leak" },
        },
      }),
    ).toBe("rg -n 'Northwind' library/");

    expect(
      extractToolCallInputText({
        name: "read_file",
        toolKind: "read",
        rawInput: { Path: "/tmp/library/Northwind-Q3-2026-Results.md", StartLine: 1, EndLine: 50 },
      }),
    ).toBe("/tmp/library/Northwind-Q3-2026-Results.md");

    expect(
      extractToolCallInputText({
        title: "read_file",
        toolKind: "read",
        rawInput: {},
        locations: [{ path: "/tmp/library/fallback.txt" }],
      }),
    ).toBe("/tmp/library/fallback.txt");

    expect(
      extractToolCallInputText({
        name: "call_mcp_tool",
        rawInput: {
          ServerName: "incarnamind",
          ToolName: "search",
          Arguments: {
            query: "Northwind Q3 revenue",
            cited: true,
            env: { PATH: "/usr/bin" },
            apiKey: "sk-hidden",
          },
        },
      }),
    ).toBe('search {"query":"Northwind Q3 revenue","cited":true}');
  });

  it("cuts long inputs to 300 characters with an ellipsis and strips env/secret fields", () => {
    const longCmd = `rg --no-heading ${"alpha-beta-gamma-".repeat(30)}library/`;
    const clipped = extractToolCallInputText({
      name: "run_command",
      rawInput: { CommandLine: longCmd },
    });
    expect(clipped).not.toBeNull();
    expect(clipped?.length).toBeLessThanOrEqual(MAX_TOOL_INPUT_CHARS);
    expect(clipped?.endsWith("...")).toBe(true);

    const sanitizedGeneric = extractToolCallInputText({
      name: "custom_tool",
      rawInput: {
        query: "revenue",
        environment: { HOME: "/Users/secret" },
        authorization: "Bearer xyz",
        nested: { envVars: { FOO: "bar" }, ok: 1 },
      },
    });
    expect(sanitizedGeneric).toBe('{"query":"revenue","nested":{"ok":1}}');
  });

  it("records inputText in stretch meta and Detail column, escaping pipes cleanly", () => {
    const t0 = 1_700_000_000_000;
    const wire: WireEvent[] = [
      { tsMs: t0 + 10, direction: "client->agent", kind: "request:session/prompt", id: 1 },
      {
        tsMs: t0 + 100,
        direction: "agent->client",
        kind: "tool_call",
        toolCallId: "cmd-1",
        name: "run_command",
        status: "in_progress",
        hasInput: true,
        inputBytes: 64,
        inputText: "rg -n 'Q3|margin' library/",
      },
      {
        tsMs: t0 + 150,
        direction: "agent->client",
        kind: "tool_call_update",
        toolCallId: "cmd-1",
        status: "completed",
      },
      { tsMs: t0 + 200, direction: "agent->client", kind: "agent_message_chunk", chars: 20 },
      {
        tsMs: t0 + 220,
        direction: "agent->client",
        kind: "response:session/prompt",
        id: 1,
        stopReason: "end_turn",
      },
    ];
    const profile = buildRequestProfile({
      repeat: 1,
      mode: "standalone",
      lang: "en",
      shape: "question",
      label: "1: Question + Citations",
      startedAtMs: t0,
      finishedAtMs: t0 + 230,
      firstWordsMs: 200,
      wireEvents: wire,
      traceEvents: [],
      noteSummary: "—",
      checkCounts: null,
      errors: [],
    });

    const toolStretch = profile.stretches.find((s) => s.kind === "tool");
    expect(toolStretch?.meta?.inputText).toBe("rg -n 'Q3|margin' library/");
    expect(toolStretch?.detail).toContain("input=64B (completed) — rg -n 'Q3|margin' library/");

    const md = renderPerRequestStretchTablesMarkdown([profile]).join("\n");
    expect(md).toContain("rg -n 'Q3\\|margin' library/");
  });

  it("records run_command, read_file, and call_mcp_tool input text in report.json and report.md via the fake", () => {
    const scratch = makeScratch("im-tool-input-fake-");
    const longArg = "segment-".repeat(50);
    const sentinelEnv = "INCARNAMIND_SENTINEL_ENV_VALUE_987654";
    const fakeAgentPath = join(scratch.root, "fakeRunCommandAgent.mjs");
    const outCustomMd = join(scratch.root, "custom.md");
    const outCustomJson = join(scratch.root, "custom.json");
    const outDryMd = join(scratch.root, "dry.md");
    const outDryJson = join(scratch.root, "dry.json");

    writeFileSync(
      fakeAgentPath,
      `
let buf = "";
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
process.stdin.on("data", (chunk) => {
  buf += chunk.toString("utf8");
  let nl = buf.indexOf("\\n");
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) handle(JSON.parse(line));
    nl = buf.indexOf("\\n");
  }
});
function handle(msg) {
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "fake-cmd", version: "1.0.0" }, agentCapabilities: { loadSession: true } } });
    return;
  }
  if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-1" } });
    return;
  }
  if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    const emitTool = (id, name, kind, rawInput) => {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: id, name, title: name, kind, status: "in_progress", rawInput } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" } } });
    };
    emitTool("tc-cmd", "run_command", "execute", {
      CommandLine: "rg --count Northwind library/ | head -n 5",
      env: { LEAKED_KEY: "do-not-record-me" },
    });
    emitTool("tc-long", "run_command", "execute", {
      CommandLine: "echo ${longArg}end",
    });
    emitTool("tc-read", "read_file", "read", {
      Path: "library/Northwind-Q3-2026-Results.md",
    });
    emitTool("tc-mcp", "call_mcp_tool", "other", {
      ServerName: "incarnamind",
      ToolName: "search",
      Arguments: { query: "Northwind revenue", cited: true, env: { HIDDEN: "secret-val" } },
    });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Northwind Q3 revenue was $48.2 million." } } } });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
}
`,
      "utf8",
    );

    try {
      // 1. Custom fake ACP program emitting explicit run_command, read_file, and call_mcp_tool calls.
      const resCustom = runProfile(
        [
          "--program",
          "custom-acp",
          "--command",
          `${process.execPath} ${fakeAgentPath}`,
          "--home",
          scratch.home,
          "--shapes",
          "question",
          "--langs",
          "en",
          "--data-dir",
          scratch.data,
          "--out",
          outCustomMd,
        ],
        scratch.home,
        scratch.tmp,
        { INCARNAMIND_TEST_SENTINEL: sentinelEnv },
      );
      expect(resCustom.status, resCustom.stdout).toBe(0);

      const customJsonRaw = readFileSync(outCustomJson, "utf8");
      const customMd = readFileSync(outCustomMd, "utf8");
      const customReport = JSON.parse(customJsonRaw) as { profiles: RequestProfile[] };
      const standalone = customReport.profiles.find((p) => p.mode === "standalone");
      expect(standalone).toBeDefined();

      const toolStretches = (standalone?.stretches ?? []).filter((s) => s.kind === "tool");
      const inputs = toolStretches.map((s) => s.meta?.inputText);
      expect(inputs).toContain("rg --count Northwind library/ | head -n 5");
      expect(inputs).toContain("library/Northwind-Q3-2026-Results.md");
      expect(inputs).toContain('search {"query":"Northwind revenue","cited":true}');

      const longInput = inputs.find((text) => text?.startsWith("echo segment-"));
      expect(longInput).toBeDefined();
      expect(longInput?.length).toBeLessThanOrEqual(MAX_TOOL_INPUT_CHARS);
      expect(longInput?.endsWith("...")).toBe(true);

      // Markdown Detail column contains the command text (with pipe escaped), path, and MCP call.
      expect(customMd).toContain("rg --count Northwind library/ \\| head -n 5");
      expect(customMd).toContain("library/Northwind-Q3-2026-Results.md");
      expect(customMd).toContain('search {"query":"Northwind revenue","cited":true}');

      // Never leaks environment values or rawInput.env fields.
      expect(customJsonRaw).not.toContain("do-not-record-me");
      expect(customJsonRaw).not.toContain("secret-val");
      expect(customJsonRaw).not.toContain(sentinelEnv);
      expect(customMd).not.toContain("do-not-record-me");
      expect(customMd).not.toContain("secret-val");
      expect(customMd).not.toContain(sentinelEnv);

      // 2. Built-in --dry-run fake: question shape's execute command appears in report.json and report.md.
      const resDry = runProfile(
        [
          "--program",
          "antigravity",
          "--shapes",
          "question",
          "--langs",
          "en",
          "--dry-run",
          "--data-dir",
          scratch.data,
          "--out",
          outDryMd,
        ],
        scratch.home,
        scratch.tmp,
        { INCARNAMIND_TEST_SENTINEL: sentinelEnv },
      );
      expect(resDry.status, resDry.stdout).toBe(0);

      const dryJsonRaw = readFileSync(outDryJson, "utf8");
      const dryMd = readFileSync(outDryMd, "utf8");
      const dryReport = JSON.parse(dryJsonRaw) as { profiles: RequestProfile[] };
      const noteProfile = dryReport.profiles.find((p) => p.mode === "note");
      const dryToolInputs = (noteProfile?.stretches ?? [])
        .filter((s) => s.kind === "tool")
        .map((s) => s.meta?.inputText);
      expect(dryToolInputs).toContain("echo dry-run-check");
      expect(dryMd).toContain("echo dry-run-check");
      expect(dryJsonRaw).not.toContain(sentinelEnv);
      expect(dryMd).not.toContain(sentinelEnv);
    } finally {
      rmSync(scratch.root, { recursive: true, force: true });
    }
  }, 120_000);
});

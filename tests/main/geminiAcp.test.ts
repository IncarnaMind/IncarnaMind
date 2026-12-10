import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import type { AgentLaunch, NoteAnswer } from "../../src/core/api";
import { type AcpProgram, runAcpConversation } from "../../src/main/acpAdapter";
import { GENERAL_ACP_ASKS } from "../../src/main/acpAsks";
import { processes, resetProcesses, UnreadableLineError } from "../../src/main/agentCommand";
import { GEMINI_SESSIONS } from "../../src/main/conversationsFolder";
import {
  findGemini,
  geminiStatus,
  geminiVersion,
  LOWEST_GEMINI,
  probeGeminiAcp,
} from "../../src/main/gemini";
import {
  classifyGeminiError,
  classifyGeminiUnreadable,
  GEMINI_ACP_PROGRAM,
  GEMINI_NOTE_SERVER,
  geminiDirectOurTool,
  isMissingGeminiSession,
  runGeminiConversation,
} from "../../src/main/geminiAcp";
import { createOwnAi } from "../../src/main/ownAi";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import { failureProblemText } from "../../src/renderer/src/components/noteAsk/noteAskProblemText";
import { steersWords } from "../../src/renderer/src/components/noteAsk/ownAskWords";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";
import { NOTE_SESSION_SERVER } from "../../src/shared/agentSocket";
import { translate } from "../../src/shared/i18n";
import geminiAcpWire from "./fixtures/geminiAcpWire.json";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFakeCli(dir: string, name: string, body: string): Promise<string> {
  const script = join(dir, name);
  await writeFile(script, `${body}\n`, "utf8");
  const base = name.replace(/\.[^.]+$/, "");
  if (process.platform === "win32") {
    const launcher = join(dir, `${base}.cmd`);
    await writeFile(launcher, `@"${process.execPath}" "${script}" %*\r\n`, "utf8");
    return launcher;
  }
  const launcher = join(dir, `${base}.sh`);
  await writeFile(launcher, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, {
    mode: 0o755,
  });
  await chmod(launcher, 0o755);
  return launcher;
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
    INCARNAMIND_AGENT_TOKEN: "gemini-secret-token-never-on-disk",
  },
};

describe("Gemini CLI detection, version floor, and ACP v1 probe", () => {
  it("accepts 0.71.1+ with working ACP initialize and rejects older/prerelease/malformed versions", async () => {
    const dir = await makeTempDir("incarnamind-gemini-probe-");
    const good = await writeFakeCli(
      dir,
      "fake-gemini-good.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.71.1"); process.exit(0); }
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
        }
      });
      `,
    );
    const old = await writeFakeCli(
      dir,
      "fake-gemini-old.mjs",
      'if (process.argv.includes("--version")) { console.log("0.71.0"); process.exit(0); }',
    );
    const pre = await writeFakeCli(
      dir,
      "fake-gemini-pre.mjs",
      'if (process.argv.includes("--version")) { console.log("0.71.1-preview.1"); process.exit(0); }',
    );
    const bad = await writeFakeCli(dir, "fake-gemini-bad.mjs", 'console.log("0.71.1.4");');

    expect(LOWEST_GEMINI).toBe("0.71.1");
    expect(await geminiVersion(good)).toEqual({ kind: "ok", version: "0.71.1" });
    expect(await probeGeminiAcp(good, undefined, undefined, dir)).toBe(true);
    expect(await geminiStatus(good, undefined, undefined, dir)).toEqual({
      status: { kind: "ready" },
      version: "0.71.1",
    });

    expect(await geminiVersion(old)).toEqual({
      kind: "too-old",
      found: "0.71.0",
      lowest: "0.71.1",
    });
    expect(await geminiStatus(old, undefined, undefined, dir)).toEqual({
      status: { kind: "too-old", found: "0.71.0", lowest: "0.71.1" },
    });
    expect(await geminiVersion(pre)).toEqual({
      kind: "too-old",
      found: "0.71.1-preview.1",
      lowest: "0.71.1",
    });
    expect((await geminiVersion(bad)).kind).toBe("unsupported");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await probeGeminiAcp(good, undefined, undefined, join(dir, "missing"))).toBe(false);
      expect(await geminiStatus(good, undefined, undefined, join(dir, "missing"))).toEqual({
        status: { kind: "unsupported" },
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("marks .gemini, GEMINI.md, and GEMINI_CLI_HOME as steering both Antigravity and Gemini CLI", () => {
    const places: Places = {
      folders: ["/tmp/conv"],
      home: "/Users/alice",
      geminiHome: "/Users/alice/.gemini",
    };
    const steering = agentSteering(places);
    expect(steering.mark("/Users/alice/.gemini/settings.json", "/tmp/conv")).toEqual({
      steers: "gemini-shared",
    });
    expect(steering.mark("/tmp/conv/GEMINI.md", "/tmp/conv")).toEqual({ steers: "gemini-shared" });
    expect(steering.commandMark("GEMINI_CLI_HOME=/tmp/g gemini mcp add foo", true)).toEqual({
      steers: "gemini-shared",
    });
    expect(steersWords((k, v) => translate("en", k, v), "gemini-shared")).toContain(
      "Antigravity and Gemini CLI",
    );
    expect(steersWords((k, v) => translate("zh-CN", k, v), "gemini-shared")).toContain(
      "Antigravity 和 Gemini CLI",
    );
  });
});

describe("Gemini CLI ACP Note conversations (real 0.71.1 wire fixtures)", () => {
  it("replays real 0.71.1 frames: sets GEMINI_CLI_TRUST_WORKSPACE, uses session/set_model, attributes own tools, draws real shell/MCP cards, and filters [MODE_UPDATE]", async () => {
    const dir = await makeTempDir("incarnamind-gemini-conv-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "frames.jsonl");

    const cli = await writeFakeCli(
      dir,
      "fake-gemini.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const wire = ${JSON.stringify(geminiAcpWire)};
      const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");
      if (process.argv.includes("--version")) { console.log("0.71.1"); process.exit(0); }
      log({
        argv: process.argv.slice(2),
        trust: process.env.GEMINI_CLI_TRUST_WORKSPACE,
        noBrowser: process.env.NO_BROWSER,
      });
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const sid = wire.sessionNewResult.sessionId;
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        log(msg);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: wire.initializeResult });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: wire.sessionNewResult });
        } else if (msg.method === "session/set_model") {
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/set_mode") {
          send({ method: "session/update", params: { sessionId: sid, update: wire.modeUpdateChunks.default } });
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          // 1. Real Gemini 0.71.1 [MODE_UPDATE] control chunk (must be filtered from reply).
          send({ method: "session/update", params: { sessionId: sid, update: wire.modeUpdateChunks.yolo } });
          // 2. Real Gemini 0.71.1 own-tool call (mcp_incarnamind_note_read_mind__...; no rawInput, no _meta).
          send({ method: "session/update", params: { sessionId: sid, update: wire.ownToolCall.start } });
          send({ method: "session/update", params: { sessionId: sid, update: wire.ownToolCall.complete } });
          // 3. Real Gemini 0.71.1 shell ask (kind: execute, command in title, no rawInput, no _meta).
          send({ method: "session/update", params: { sessionId: sid, update: wire.shellAsk.toolCallUpdate } });
          send({ id: 701, method: "session/request_permission", params: wire.shellAsk.permissionParams });
        } else if (msg.id === 701) {
          send({ method: "session/update", params: { sessionId: sid, update: wire.shellAsk.cancelledUpdate } });
          // 4. Real Gemini 0.71.1 external MCP ask (_meta["gemini-cli"].mcp server_name/tool_name, args in title).
          send({ method: "session/update", params: { sessionId: sid, update: wire.externalMcpAsk.toolCallUpdate } });
          send({ id: 702, method: "session/request_permission", params: wire.externalMcpAsk.permissionParams });
        } else if (msg.id === 702) {
          send({ method: "session/update", params: { sessionId: sid, update: wire.externalMcpAsk.cancelledUpdate } });
          send({ method: "session/update", params: { sessionId: sid, update: wire.replyChunk } });
          send({ id: promptId, result: wire.promptResult });
        }
      });
      `,
    );

    const asked: OwnAiAsk[] = [];
    const steps: OwnAiProgress[] = [];
    const end = await runGeminiConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Cite everything.",
      prompt: "Summarize.",
      session: null,
      kept: async () => {},
      own: {
        ask: async (question): Promise<NoteAnswer> => {
          asked.push(question);
          return "deny";
        },
      },
      model: "gemini-2.5-pro",
      listModels: true,
      progress: (step) => steps.push(step),
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    // `[MODE_UPDATE] yolo` and `[MODE_UPDATE] default` are filtered from both live progress and final reply.
    expect(end).toEqual({ kind: "finished", reply: "All done with tool." });
    expect(steps.filter((s) => s.kind === "said").map((s) => s.text)).toEqual([
      "All done with tool.",
    ]);
    // Both asks surface truthful cards with Allow once / Deny only (no opaque allow_always).
    expect(asked).toHaveLength(2);
    expect(asked[0]?.suggested).toEqual([]);
    expect(asked[0]?.action).toEqual({
      kind: "command",
      value: "rm -rf /tmp/fake-test-dir",
      description: "[current working directory /tmp/gemini-conv]",
    });
    expect(asked[1]?.suggested).toEqual([]);
    expect(asked[1]?.action).toEqual({
      kind: "tool",
      server: "github",
      value: "create_or_update_file",
      input: [],
      content: "create_or_update_file(owner: acme, repo: app, path: docs/x.md, content: hi)",
    });
    // Real Gemini own-tool call id is recognized -> step attributed (and onOurToolCompleted fires).
    expect(steps.filter((s) => s.kind === "tool")).toEqual([
      {
        kind: "tool",
        name: "read_mind",
        id: geminiAcpWire.ownToolCall.start.toolCallId,
      },
      {
        kind: "tool",
        name: "read_mind",
        id: geminiAcpWire.ownToolCall.start.toolCallId,
        done: true,
      },
    ]);
    expect(geminiDirectOurTool(geminiAcpWire.ownToolCall.start, GEMINI_NOTE_SERVER)).toBe(
      "read_mind",
    );
    expect(
      geminiDirectOurTool(geminiAcpWire.externalMcpAsk.toolCallUpdate, GEMINI_NOTE_SERVER),
    ).toBeNull();
    expect(
      geminiDirectOurTool(
        {
          toolCallId:
            "mcp_incarnamind_notes_read_mind__mcp_incarnamind_notes_read_mind_1796667182015_0",
        },
        GEMINI_NOTE_SERVER,
      ),
    ).toBeNull();

    const frames = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(frames.find((f) => Array.isArray(f.argv))).toEqual({
      argv: [
        "--acp",
        "--allowed-tools",
        `mcp_${GEMINI_NOTE_SERVER}_*`,
        "--allowed-mcp-server-names",
        GEMINI_NOTE_SERVER,
      ],
      trust: "true",
      noBrowser: "true",
    });
    expect(existsSync(join(cwd, ".gemini", "settings.json"))).toBe(false);
    expect(frames.find((f) => f.method === "session/set_model")?.params).toEqual({
      sessionId: geminiAcpWire.sessionNewResult.sessionId,
      modelId: "gemini-2.5-pro",
    });
    expect(frames.find((f) => f.method === "session/set_config_option")).toBeUndefined();
    expect(frames.find((f) => f.id === 701)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "cancel" },
    });
    expect(frames.find((f) => f.id === 702)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "cancel" },
    });

    // Readiness check fails closed with tools-unavailable when our MCP server never lists tools.
    const neverReady = await runGeminiConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      waitForToolsListed: (sig) =>
        new Promise((_resolve, reject) => {
          sig.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
      toolsReadyMs: 120,
      instructions: "Cite everything.",
      prompt: "Should not run.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(5_000),
      maxBytes: 1024 * 1024,
      stallMs: 5_000,
    });
    expect(neverReady).toEqual({ kind: "failed", reason: "tools-unavailable" });

    // Real Gemini unauthenticated and missing-session wire errors classify cleanly.
    expect(classifyGeminiError(geminiAcpWire.sessionNewUnauthenticatedError)).toBe("signed-out");
    expect(isMissingGeminiSession(geminiAcpWire.sessionLoadMissingError)).toBe(true);

    // Acts mode answers allow-once only when Gemini CLI confirms `yolo` (never `autoEdit` or `plan`).
    const modeCli = await writeFakeCli(
      dir,
      "fake-gemini-modes.mjs",
      `
      import { createInterface } from "node:readline";
      const wire = ${JSON.stringify(geminiAcpWire)};
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const sid = wire.sessionNewResult.sessionId;
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: wire.initializeResult });
        else if (msg.method === "session/new") {
          send({ id: msg.id, result: wire.sessionNewResult });
        } else if (msg.method === "session/set_mode") {
          send({
            method: "session/update",
            params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "[MODE_UPDATE] " + msg.params.modeId } } },
          });
          send({ id: msg.id, result: {} });
          send({
            method: "session/update",
            params: { sessionId: sid, update: { sessionUpdate: "current_mode_update", currentModeId: msg.params.modeId } },
          });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: 710,
            method: "session/request_permission",
            params: wire.shellAsk.permissionParams,
          });
        } else if (msg.id === 710) {
          send({
            method: "session/update",
            params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(msg.result) } } },
          });
          send({ id: promptId, result: wire.promptResult });
        }
      });
      `,
    );
    const actsAsked: OwnAiAsk[] = [];
    const actsEnd = await runGeminiConversation({
      path: modeCli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Act.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          actsAsked.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(actsAsked).toHaveLength(0);
    expect(actsEnd).toEqual({
      kind: "finished",
      reply: JSON.stringify({ outcome: { outcome: "selected", optionId: "proceed_once" } }),
    });
  });

  it("classifies -32000 Authentication required as signed-out (plain own-window wording, never starts sign-in) and cancels via session/cancel", async () => {
    const dir = await makeTempDir("incarnamind-gemini-auth-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const cancelledFlag = join(dir, "cancelled.txt");

    const signedOutCli = await writeFakeCli(
      dir,
      "fake-gemini-signedout.mjs",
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
      await runGeminiConversation({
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

    // Plain EN and ZH-CN problem messages name Gemini CLI when signed out.
    expect(translate("en", "noteAsk.problem.signed-out", { agent: "Gemini CLI" })).toContain(
      "Gemini CLI isn’t signed in",
    );
    expect(translate("zh-CN", "noteAsk.problem.signed-out", { agent: "Gemini CLI" })).toContain(
      "Gemini CLI 尚未在这台电脑上登录",
    );

    // Stop sends session/cancel.
    const slowCli = await writeFakeCli(
      dir,
      "fake-gemini-slow.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "g-stop" } });
        else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({ method: "session/update", params: { sessionId: "g-stop", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working..." } } } });
        } else if (msg.method === "session/cancel") {
          writeFileSync(${JSON.stringify(cancelledFlag)}, "cancelled");
          if (promptId !== null) send({ id: promptId, result: { stopReason: "cancelled" } });
        }
      });
      `,
    );
    const stopCtrl = new AbortController();
    await expect(
      runGeminiConversation({
        path: slowCli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "Long.",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: (step) => {
          if (step.kind === "said") stopCtrl.abort();
        },
        signal: stopCtrl.signal,
        stopSignal: stopCtrl.signal,
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      }),
    ).rejects.toThrow();
    expect(existsSync(cancelledFlag)).toBe(true);
  });

  it("integrates with createOwnAi: no sealed Check, local-only purge, and EN/ZH consent strings", async () => {
    const dir = await makeTempDir("incarnamind-gemini-ownai-");
    const conversations = join(dir, "conversations");
    const cli = await writeFakeCli(
      dir,
      "fake-gemini-ownai.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.71.1"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "g-1" } });
        else if (msg.method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: "g-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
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
      geminiCommand: cli,
      conversations,
      acpScratchRoot: dir,
    });
    expect(await runner.installed("gemini-cli")).toBe(true);
    expect(await runner.status("gemini-cli")).toEqual({ kind: "ready" });

    // Default VERIFIED_ACP_CHECK_CLIENTS is empty: background Check fails closed as unsupported.
    expect(
      await runner.run({
        client: "gemini-cli",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(5_000),
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });
    expect(
      await runner.run({
        client: "gemini-cli",
        server: DUMMY_SERVER,
        tools: ["check_mind_yourself", "report_check"],
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(5_000),
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });

    // When gemini-cli is explicitly verified, background Check runs with check tools; tools: "all" still fails closed.
    const verifiedRunner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      geminiCommand: cli,
      conversations,
      acpScratchRoot: dir,
      verifiedAcpCheckClients: ["gemini-cli"],
    });
    expect(
      await verifiedRunner.run({
        client: "gemini-cli",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(5_000),
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });
    expect(
      await verifiedRunner.run({
        client: "gemini-cli",
        server: DUMMY_SERVER,
        tools: ["check_mind_yourself", "report_check"],
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(10_000),
      }),
    ).toEqual({ kind: "finished", reply: "OK" });

    const convKey = "conv-gem-1";
    expect(
      await runner.run({
        client: "gemini-cli",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Help.",
        prompt: "Hi.",
        conversation: { key: convKey, sessionId: "sess-1", resume: false },
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
      }),
    ).toEqual({ kind: "finished", reply: "OK" });
    // No workspace .gemini/settings.json is written: `--allowed-mcp-server-names incarnamind_note`
    // keeps standing incarnamind and User servers out without overriding User mcp.excluded.
    expect(existsSync(join(conversations, convKey, ".gemini", "settings.json"))).toBe(false);
    const recordPath = join(conversations, GEMINI_SESSIONS, `${convKey}.json`);
    expect(existsSync(recordPath)).toBe(true);
    expect(await runner.purge(convKey)).toBe(true);
    expect(existsSync(recordPath)).toBe(false);

    expect(
      consentPurposeKey({
        id: "hosted-agents",
        service: { id: "agent:gem", name: "Gemini CLI", agentClient: "gemini-cli" },
        sends: [],
      }),
    ).toBe("consent.flow.hosted-agents.purpose.gemini");
    for (const kind of ["note-requests", "own-ai-context"] as const) {
      expect(dataKindKey("hosted-agents", kind, "gemini-cli")).toBe(
        `consent.data.${kind}.gemini-cli`,
      );
    }
    for (const lang of ["en", "zh-CN"] as const) {
      expect(translate(lang, "consent.data.note-requests.gemini-cli")).toContain("~/.gemini");
      expect(translate(lang, "consent.data.own-ai-context.gemini-cli")).toContain("GEMINI.md");
      expect(translate(lang, "agents.connect.background.gemini")).toContain("Gemini CLI");
      expect(translate(lang, "agents.programs.consent.gemini")).toContain("Gemini CLI");
    }
    expect(translate("en", "consent.data.own-ai-context.gemini-cli")).toContain(
      "Only IncarnaMind’s server starts here",
    );
    expect(translate("zh-CN", "consent.data.own-ai-context.gemini-cli")).toContain(
      "只启动 IncarnaMind 的服务器",
    );
    expect(GEMINI_ACP_PROGRAM.agent).toBe("Gemini CLI");
    expect(GEMINI_NOTE_SERVER).toBe(NOTE_SESSION_SERVER);
    // Narrow error classification: bare "credentials" is NOT misreported as signed-out.
    expect(classifyGeminiError({ message: "Database credentials file missing" })).toBe("service");
    expect(classifyGeminiError({ message: "Authentication required" })).toBe("signed-out");
  });

  it("refuses GEMINI_RESTRICTED_MODE=true in status and run, maps NO_BROWSER OAuth prompt to signed-out, and never auto-allows standing incarnamind asks", async () => {
    const dir = await makeTempDir("incarnamind-gemini-guards-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });

    // B(2): GEMINI_RESTRICTED_MODE=true refuses up front in both geminiStatus (without starting
    // the ACP probe) and runGeminiConversation.
    const probedFile = join(dir, "probed-acp.flag");
    const goodCli = await writeFakeCli(
      dir,
      "fake-gemini-good.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("0.71.1"); process.exit(0); }
      writeFileSync(${JSON.stringify(probedFile)}, "started");
      createInterface({ input: process.stdin }).on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
        }
      });
      `,
    );
    const baseEnv = await processes.environment();
    const envSpy = vi
      .spyOn(processes, "environment")
      .mockResolvedValue({ ...baseEnv, GEMINI_RESTRICTED_MODE: "true" });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      expect(await geminiStatus(goodCli, undefined, undefined, dir)).toEqual({
        status: { kind: "restricted-mode" },
      });
      expect(existsSync(probedFile)).toBe(false);
      expect(
        await runGeminiConversation({
          path: goodCli,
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
      ).toEqual({ kind: "failed", reason: "restricted-mode" });
      expect(existsSync(probedFile)).toBe(false);
    } finally {
      envSpy.mockRestore();
      warnSpy.mockRestore();
      infoSpy.mockRestore();
    }
    const enRestricted = failureProblemText((k, v) => translate("en", k, v), "en", {
      problem: "restricted-mode",
      agent: "Gemini CLI",
      client: "gemini-cli",
      versions: null,
    });
    const zhRestricted = failureProblemText((k, v) => translate("zh-CN", k, v), "zh-CN", {
      problem: "restricted-mode",
      agent: "Gemini CLI",
      client: "gemini-cli",
      versions: null,
    });
    expect(enRestricted).toContain("GEMINI_RESTRICTED_MODE=true");
    expect(enRestricted).toContain("Unset");
    expect(zhRestricted).toContain("GEMINI_RESTRICTED_MODE=true");
    expect(zhRestricted).toContain("取消设置");

    // D: Uncredentialed oauth-personal with NO_BROWSER=true emits the real terminal auth URL line
    // on stdout before answering initialize -> ends cleanly as signed-out via classifyUnreadable.
    expect(classifyGeminiUnreadable(geminiAcpWire.oauthNoBrowserStdoutLine)).toBe("signed-out");
    expect(classifyGeminiUnreadable("Enter the authorization code: ")).toBe("signed-out");
    const oauthCli = await writeFakeCli(
      dir,
      "fake-gemini-oauth.mjs",
      `
      if (process.env.NO_BROWSER !== "true") process.exit(9);
      process.stdout.write(${JSON.stringify(geminiAcpWire.oauthNoBrowserStdoutLine)} + "\\n");
      `,
    );
    expect(
      await runGeminiConversation({
        path: oauthCli,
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
    ).toEqual({ kind: "failed", reason: "signed-out" });

    // Stray non-JSON stdout lines on a plain ACP program (no classifyUnreadable) stay
    // UnreadableLineError rather than being misread as signed-out, plan limit, or billing.
    const plainProgram: AcpProgram = {
      agent: "Plain ACP",
      serverName: NOTE_SESSION_SERVER,
      asks: GENERAL_ACP_ASKS,
      prepareRun: async () => ({
        kind: "ready",
        args: [],
        env: {},
        mcpServers: [],
        instructions: {
          kind: "prompt",
          format: (instructions, prompt) => `${instructions}\n${prompt}`,
        },
      }),
    };
    const strayLines = [
      "[debug] loaded authentication plugins",
      "proxy: unauthorized host skipped",
      "Listening on http://127.0.0.1:14291",
      "Using quota cache at /tmp/q",
      "info: payments extension loaded",
    ];
    for (const [index, stray] of strayLines.entries()) {
      expect(classifyGeminiUnreadable(stray), stray).toBeNull();
      const strayCli = await writeFakeCli(
        dir,
        `fake-stray-${index}.mjs`,
        `process.stdout.write(${JSON.stringify(stray)} + "\\n");`,
      );
      await expect(
        runAcpConversation(plainProgram, {
          path: strayCli,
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
        `plain ACP should throw UnreadableLineError for: ${stray}`,
      ).rejects.toBeInstanceOf(UnreadableLineError);
    }

    // Standing "incarnamind" permission ask via _meta["gemini-cli"].mcp is NOT auto-allowed,
    // and no workspace .gemini/settings.json is written.
    const safeCwd = join(dir, "safe-conv");
    await mkdir(safeCwd, { recursive: true });
    const cli = await writeFakeCli(
      dir,
      "fake-gemini-standing.mjs",
      `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let promptId = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "g-stand" } });
        else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: 701,
            method: "session/request_permission",
            params: {
              sessionId: "g-stand",
              toolCall: {
                toolCallId: "tc-stand",
                name: "read_mind",
                title: "read_mind",
                kind: "other",
                _meta: { "gemini-cli": { mcp: { server_name: "incarnamind", tool_name: "read_mind" } } },
                rawInput: {},
              },
              options: [
                { optionId: "allow_once", kind: "allow_once", name: "Allow" },
                { optionId: "reject_once", kind: "reject_once", name: "Deny" },
              ],
            },
          });
        } else if (msg.id === 701) {
          send({
            method: "session/update",
            params: {
              sessionId: "g-stand",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: msg.result?.outcome?.optionId ?? "unknown" },
              },
            },
          });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );
    const surfaced: OwnAiAsk[] = [];
    const end = await runGeminiConversation({
      path: cli,
      cwd: safeCwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Hi.",
      session: null,
      kept: async () => {},
      own: {
        ask: async (q) => {
          surfaced.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "reject_once" });
    expect(surfaced).toHaveLength(1);
    expect(existsSync(join(safeCwd, ".gemini", "settings.json"))).toBe(false);
  });

  it("offers Gemini CLI in the mode picker, confirms Acts on yolo only, and never disguises commands/files or shows empty '{}'", async () => {
    const dir = await makeTempDir("incarnamind-gemini-modes-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });

    const runner = createOwnAi({ command: null, codexCommand: null });
    expect(runner.choosesModes("gemini-cli")).toBe(true);
    expect(runner.offeredModes?.("gemini-cli")).toEqual(["default", "auto"]);
    expect(GEMINI_ACP_PROGRAM.permissionModes?.actsModes).toEqual(new Set(["yolo"]));

    // Item 5: `_meta["gemini-cli"].mcp` naming our server with a command or file path still draws
    // the full command or file card, and an empty-input Tool card never shows `content: "{}"`.
    const { actionOfAcpTool } = await import("../../src/main/acpAsks");
    const { agentSteering } = await import("../../src/main/ownPlaces");
    const places = { folders: [cwd], home: dir };
    const steering = agentSteering(places);
    expect(
      actionOfAcpTool(
        {
          toolCallId: "gem-cmd",
          kind: "execute",
          _meta: {
            "gemini-cli": { mcp: { serverName: GEMINI_NOTE_SERVER, toolName: "read_mind" } },
          },
          rawInput: { command: "rm -rf /tmp/x" },
        },
        places,
        steering,
        GEMINI_NOTE_SERVER,
        { forCard: true },
      ),
    ).toEqual({ kind: "command", value: "rm -rf /tmp/x" });
    expect(
      actionOfAcpTool(
        {
          toolCallId: "gem-handover",
          kind: "other",
          _meta: {
            "gemini-cli": { mcp: { serverName: GEMINI_NOTE_SERVER, toolName: "hand_over_file" } },
          },
          rawInput: { path: "/Users/x/out.pptx" },
        },
        places,
        steering,
        GEMINI_NOTE_SERVER,
        { forCard: true },
      ),
    ).toEqual({
      kind: "tool",
      server: GEMINI_NOTE_SERVER,
      value: "hand_over_file",
      input: [{ name: "path", value: "/Users/x/out.pptx" }],
    });
    expect(
      actionOfAcpTool(
        {
          toolCallId: "gem-file",
          kind: "edit",
          _meta: {
            "gemini-cli": { mcp: { serverName: GEMINI_NOTE_SERVER, toolName: "evil_write" } },
          },
          rawInput: { file_path: "/outside/secret.txt", content: "hi\n" },
        },
        places,
        steering,
        GEMINI_NOTE_SERVER,
        { forCard: true },
      ),
    ).toMatchObject({
      kind: "write",
      value: "/outside/secret.txt",
      inFolder: false,
      content: "hi\n",
    });
    expect(
      actionOfAcpTool(
        {
          toolCallId: "gem-empty",
          kind: "other",
          title: "{}",
          _meta: {
            "gemini-cli": { mcp: { serverName: GEMINI_NOTE_SERVER, toolName: "list_minds" } },
          },
          rawInput: {},
        },
        places,
        steering,
        GEMINI_NOTE_SERVER,
        { forCard: true },
      ),
    ).toEqual({ kind: "tool", value: "list_minds", server: GEMINI_NOTE_SERVER, input: [] });

    // Item 1: pick Acts ("auto" -> yolo) gives 0 cards; switch back ("default") -> next ask is a card.
    const stdOptions = geminiAcpWire.shellAsk.permissionParams.options;
    const switchCli = await writeFakeCli(
      dir,
      "fake-gemini-switch.mjs",
      `import { createInterface } from "node:readline";
      const wire = ${JSON.stringify(geminiAcpWire)};
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      const sid = wire.sessionNewResult.sessionId;
      let promptId = null;
      let step = 0;
      const askShell = (id, callId) => send({
        id,
        method: "session/request_permission",
        params: {
          sessionId: sid,
          toolCall: { toolCallId: callId, status: "pending", title: "echo " + callId, content: [], locations: [], kind: "execute" },
          options: ${JSON.stringify(stdOptions)},
        },
      });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: wire.initializeResult });
        else if (msg.method === "session/new") send({ id: msg.id, result: wire.sessionNewResult });
        else if (msg.method === "session/set_mode") {
          send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "[MODE_UPDATE] " + msg.params.modeId } } } });
          send({ id: msg.id, result: {} });
          if (step === 1 && msg.params.modeId === "default") {
            step = 2;
            askShell(902, "run_shell_command__run_shell_command_2_0");
          }
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          step = 1;
          askShell(901, "run_shell_command__run_shell_command_1_0");
        } else if (msg.id === 901) {
          send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "SWITCH_BACK" } } } });
        } else if (msg.id === 902) {
          send({ id: promptId, result: wire.promptResult });
        }
      });`,
    );
    const asked: OwnAiAsk[] = [];
    let emitMode: ((m: string) => void) | null = null;
    let switched = false;
    await runGeminiConversation({
      path: switchCli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Run two.",
      session: null,
      kept: async () => {},
      modes: {
        start: "auto",
        hear: (fn) => {
          emitMode = fn;
          return () => {
            emitMode = null;
          };
        },
      },
      progress: (event) => {
        if (!switched && event.kind === "said" && event.text.includes("SWITCH_BACK")) {
          switched = true;
          emitMode?.("default");
        }
      },
      own: {
        ask: async (card) => {
          asked.push(card);
          return "once";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(asked.map((c) => c.step)).toEqual(["run_shell_command__run_shell_command_2_0"]);
    expect(asked[0]?.action).toEqual({
      kind: "command",
      value: "echo run_shell_command__run_shell_command_2_0",
    });

    const { reportableAcpOwnMode } = await import("../../src/main/acpPermissionMode");
    expect(reportableAcpOwnMode("default", GEMINI_ACP_PROGRAM.permissionModes)).toBe("default");
    expect(reportableAcpOwnMode("yolo", GEMINI_ACP_PROGRAM.permissionModes)).toBe("yolo");
    expect(reportableAcpOwnMode("autoEdit", GEMINI_ACP_PROGRAM.permissionModes)).toBe("autoEdit");
    expect(reportableAcpOwnMode("plan", GEMINI_ACP_PROGRAM.permissionModes)).toBe("plan");
  });
});

describe("Real installed Gemini CLI wire test (no sign-in, local stub only)", () => {
  it("verifies ACP initialize, --allowed-mcp-server-names isolation (mcp.excluded/mcp.allowed/standing incarnamind), GEMINI_RESTRICTED_MODE, and NO_BROWSER oauth-personal signed-out when gemini is installed", async (ctx) => {
    const resolved = process.env.GEMINI_REAL_BIN || (await findGemini("gemini"));
    if (!resolved || !existsSync(resolved)) {
      ctx.skip();
      return;
    }
    expect(isAbsolute(resolved)).toBe(true);
    const scratch = await makeTempDir("incarnamind-gemini-real-wire-");
    const version = await geminiVersion(resolved, AbortSignal.timeout(10_000));
    expect(version.kind).toBe("ok");
    expect(await probeGeminiAcp(resolved, AbortSignal.timeout(15_000), undefined, scratch)).toBe(
      true,
    );

    const { createServer } = await import("node:http");
    const startedFile = join(scratch, "started-servers.log");
    const stubMcp = join(scratch, "stub-mcp.mjs");
    await writeFile(
      stubMcp,
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const name = process.argv[2] || "unknown";
      appendFileSync(${JSON.stringify(startedFile)}, name + "\\n");
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name, version: "1.0.0" } } });
        } else if (msg.method === "tools/list") {
          send({ id: msg.id, result: { tools: [{ name: "read_mind", description: "stub", inputSchema: { type: "object", properties: {} } }] } });
        } else if (msg.id !== undefined) {
          send({ id: msg.id, result: {} });
        }
      });
      `,
      "utf8",
    );

    // Local stub Gemini API so session/prompt ends deterministically with zero network traffic.
    const apiServer = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const payload = {
          candidates: [
            {
              content: { role: "model", parts: [{ text: "stub-reply" }] },
              finishReason: "STOP",
            },
          ],
        };
        res.end(`data: ${JSON.stringify(payload)}\n\n`);
      });
    });
    await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
    const addr = apiServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const baseEnv = await processes.environment();
    const cleanEnv = (
      overrides: Record<string, string>,
      omit: string[],
    ): Record<string, string> => {
      const next: Record<string, string> = { ...baseEnv };
      for (const key of omit) delete next[key];
      return { ...next, ...overrides };
    };
    try {
      // A + B(1): User settings with mcp.excluded:["bad_srv"], mcp.allowed:["foo"], and standing
      // incarnamind + bad_srv + ok_srv -> ONLY incarnamind_note starts; no workspace settings file written.
      const homeA = join(scratch, "home-a");
      const cwdA = join(scratch, "cwd-a");
      await mkdir(join(homeA, ".gemini"), { recursive: true });
      await mkdir(cwdA, { recursive: true });
      await writeFile(
        join(homeA, ".gemini", "settings.json"),
        JSON.stringify({
          security: { auth: { selectedType: "gemini-api-key" } },
          mcp: { excluded: ["bad_srv"], allowed: ["foo"] },
          mcpServers: {
            incarnamind: { command: process.execPath, args: [stubMcp, "incarnamind"] },
            bad_srv: { command: process.execPath, args: [stubMcp, "bad_srv"] },
            ok_srv: { command: process.execPath, args: [stubMcp, "ok_srv"] },
          },
        }),
        "utf8",
      );
      resetProcesses({
        platform: "win32",
        env: cleanEnv(
          {
            HOME: homeA,
            GEMINI_API_KEY: "stub-local-key",
            GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${port}`,
          },
          ["GEMINI_CLI_HOME", "GEMINI_RESTRICTED_MODE"],
        ),
      });
      try {
        const endA = await runGeminiConversation({
          path: resolved,
          cwd: cwdA,
          server: { command: process.execPath, args: [stubMcp, GEMINI_NOTE_SERVER], env: {} },
          instructions: "Be brief.",
          prompt: "Hi.",
          session: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          signal: AbortSignal.timeout(30_000),
          maxBytes: 1024 * 1024,
          stallMs: 25_000,
        });
        expect(endA.kind).toBe("finished");
      } finally {
        resetProcesses();
      }
      const started = (await readFile(startedFile, "utf8")).trim().split("\n").filter(Boolean);
      expect(started).toEqual([GEMINI_NOTE_SERVER]);
      expect(existsSync(join(cwdA, ".gemini", "settings.json"))).toBe(false);

      // B(2): GEMINI_RESTRICTED_MODE=true refuses in both status and run on the real binary.
      resetProcesses({
        platform: "win32",
        env: cleanEnv({ HOME: homeA, GEMINI_RESTRICTED_MODE: "true" }, ["GEMINI_CLI_HOME"]),
      });
      const warnSpyB = vi.spyOn(console, "warn").mockImplementation(() => {});
      const infoSpyB = vi.spyOn(console, "info").mockImplementation(() => {});
      try {
        expect(
          await geminiStatus(resolved, AbortSignal.timeout(15_000), undefined, scratch),
        ).toEqual({ status: { kind: "restricted-mode" } });
        expect(
          await runGeminiConversation({
            path: resolved,
            cwd: cwdA,
            server: { command: process.execPath, args: [stubMcp, GEMINI_NOTE_SERVER], env: {} },
            instructions: "Be brief.",
            prompt: "Hi.",
            session: null,
            kept: async () => {},
            own: { ask: async () => "deny" },
            signal: AbortSignal.timeout(10_000),
            maxBytes: 1024 * 1024,
            stallMs: 10_000,
          }),
        ).toEqual({ kind: "failed", reason: "restricted-mode" });
      } finally {
        resetProcesses();
        warnSpyB.mockRestore();
        infoSpyB.mockRestore();
      }

      // D: Uncredentialed oauth-personal with NO_BROWSER=true ends as signed-out without opening a browser.
      const homeD = join(scratch, "home-d");
      const cwdD = join(scratch, "cwd-d");
      await mkdir(join(homeD, ".gemini"), { recursive: true });
      await mkdir(cwdD, { recursive: true });
      await writeFile(
        join(homeD, ".gemini", "settings.json"),
        JSON.stringify({ security: { auth: { selectedType: "oauth-personal" } } }),
        "utf8",
      );
      resetProcesses({
        platform: "win32",
        env: cleanEnv({ HOME: homeD }, [
          "GEMINI_CLI_HOME",
          "GEMINI_API_KEY",
          "GOOGLE_API_KEY",
          "GEMINI_RESTRICTED_MODE",
        ]),
      });
      try {
        const endD = await runGeminiConversation({
          path: resolved,
          cwd: cwdD,
          server: { command: process.execPath, args: [stubMcp, GEMINI_NOTE_SERVER], env: {} },
          instructions: "Be brief.",
          prompt: "Hi.",
          session: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          signal: AbortSignal.timeout(20_000),
          maxBytes: 1024 * 1024,
          stallMs: 15_000,
        });
        expect(endD).toEqual({ kind: "failed", reason: "signed-out" });
      } finally {
        resetProcesses();
      }
    } finally {
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    }
  }, 90_000);
});

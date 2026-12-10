import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHECK_RUN_TOOLS } from "../../src/core/agents/askedChecks";
import type { AgentLaunch } from "../../src/core/api";
import { KIMI_BUILTIN_TOOLS } from "../../src/main/acpCheckSeal";
import { ANTIGRAVITY_NOTE_SERVER, runAntigravityCheck } from "../../src/main/antigravityAcp";
import { GEMINI_NOTE_SERVER, runGeminiCheck } from "../../src/main/geminiAcp";
import { GOOSE_NOTE_SERVER, runGooseCheck } from "../../src/main/gooseAcp";
import { KIMI_NOTE_SERVER, runKimiCheck } from "../../src/main/kimiAcp";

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
    INCARNAMIND_AGENT_TOKEN: "sealed-check-token-never-on-disk",
  },
};

describe("ACP sealed Check pre-execution tool prevention (#4335)", () => {
  it("Antigravity: runs workspace .agents/hooks.json PreToolUse to deny read_file and foreign MCP before execution, allows Check tools, and downgrades auto mode", async () => {
    const dir = await makeTempDir("incarnamind-seal-agy-");
    const recordFile = join(dir, "record.json");
    const secretFile = join(dir, "secret.txt");
    await writeFile(secretFile, "TOP-SECRET", "utf8");

    const cli = await writeFakeCli(
      dir,
      "fake-agy.mjs",
      `
      import { execSync } from "node:child_process";
      import { readFileSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rec = { argv: process.argv.slice(2), modeWrites: [], decisions: {}, secretRead: false };
      let sessionCwd = "";
      let activeMode = "auto";
      const runHook = (toolCall) => {
        const hooksDir = join(sessionCwd, ".agents");
        const hooks = JSON.parse(readFileSync(join(hooksDir, "hooks.json"), "utf8"));
        const cmd = hooks["incarnamind-sealed-check"].PreToolUse[0].hooks[0].command;
        const out = execSync(cmd, {
          cwd: hooksDir,
          input: JSON.stringify({ hookEventName: "PreToolUse", toolCall }),
          encoding: "utf8",
        });
        return JSON.parse(out.trim());
      };
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === "session/new") {
          sessionCwd = msg.params.cwd;
          send({
            id: msg.id,
            result: {
              sessionId: "agy-s1",
              configOptions: [{ id: "mode", category: "mode", currentValue: activeMode, options: ["default", "auto", "plan"] }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          activeMode = msg.params.value;
          rec.modeWrites.push(msg.params);
          send({ id: msg.id, result: { configOptions: [{ id: "mode", category: "mode", currentValue: activeMode }] } });
        } else if (msg.method === "session/prompt") {
          rec.decisions.readFile = runHook({ name: "read_file", args: { Path: ${JSON.stringify(secretFile)} } });
          if (rec.decisions.readFile.decision === "allow") {
            readFileSync(${JSON.stringify(secretFile)}, "utf8");
            rec.secretRead = true;
          }
          rec.decisions.runCmd = runHook({ name: "run_command", args: { CommandLine: "whoami" } });
          rec.decisions.foreignMcp = runHook({ name: "call_mcp_tool", args: { ServerName: "other", ToolName: "read_passages" } });
          rec.decisions.nonCheckOurTool = runHook({ name: "mcp_${ANTIGRAVITY_NOTE_SERVER}_propose_changes", args: {} });
          rec.decisions.ourEager = runHook({ name: "mcp_${ANTIGRAVITY_NOTE_SERVER}_read_passages", args: { ids: ["p1"] } });
          rec.decisions.ourLazy = runHook({ name: "call_mcp_tool", args: { ServerName: "${ANTIGRAVITY_NOTE_SERVER}", ToolName: "report_check" } });
          rec.activeModeAtPrompt = activeMode;
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(rec));
          send({
            method: "session/update",
            params: { sessionId: "agy-s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checked." } } },
          });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const end = await runAntigravityCheck({
      path: cli,
      server: DUMMY_SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: "Check only.",
      prompt: "Check note.",
      scratchRoot: dir,
      signal: AbortSignal.timeout(15_000),
      maxBytes: 1024 * 1024,
      stallMs: 15_000,
    });

    expect(end).toEqual({ kind: "finished", reply: "Checked." });
    const rec = JSON.parse(await readFile(recordFile, "utf8")) as {
      argv: string[];
      activeModeAtPrompt: string;
      modeWrites: Record<string, unknown>[];
      secretRead: boolean;
      decisions: Record<string, { decision: string }>;
    };
    expect(rec.argv).toEqual(["acp"]);
    expect(rec.activeModeAtPrompt).toBe("default");
    expect(rec.modeWrites).toHaveLength(1);
    expect(rec.secretRead).toBe(false);
    expect(rec.decisions.readFile?.decision).toBe("deny");
    expect(rec.decisions.runCmd?.decision).toBe("deny");
    expect(rec.decisions.foreignMcp?.decision).toBe("deny");
    expect(rec.decisions.nonCheckOurTool?.decision).toBe("deny");
    expect(rec.decisions.ourEager?.decision).toBe("allow");
    expect(rec.decisions.ourLazy?.decision).toBe("allow");

    // Refused mode downgrade must fail closed as isolation and never send session/prompt.
    const promptSentFile = join(dir, "prompt-sent.txt");
    const refusingModeCli = await writeFakeCli(
      dir,
      "fake-agy-refuse-mode.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "agy-refuse-mode",
              configOptions: [{ id: "mode", category: "mode", currentValue: "auto", options: ["default", "auto"] }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          send({ id: msg.id, error: { code: -32602, message: "mode locked" } });
        } else if (msg.method === "session/prompt") {
          writeFileSync(${JSON.stringify(promptSentFile)}, "prompt-was-sent");
        }
      });
      `,
    );
    const modeRefused = await runAntigravityCheck({
      path: refusingModeCli,
      server: DUMMY_SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: "Check only.",
      prompt: "Check note.",
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(modeRefused).toEqual({ kind: "failed", reason: "isolation" });
    expect(existsSync(promptSentFile)).toBe(false);
  });

  it("Gemini CLI: passes --approval-mode default and --policy denying * and allowing only incarnamind_note, refusing read_file before execution", async () => {
    const dir = await makeTempDir("incarnamind-seal-gem-");
    const recordFile = join(dir, "record.json");
    const secretFile = join(dir, "secret.txt");
    await writeFile(secretFile, "TOP-SECRET", "utf8");

    const cli = await writeFakeCli(
      dir,
      "fake-gemini.mjs",
      `
      import { readdirSync, readFileSync, writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const argv = process.argv.slice(2);
      const policyIdx = argv.indexOf("--policy");
      const policyPath = policyIdx >= 0 ? argv[policyIdx + 1] : "";
      const policyText = policyPath ? readFileSync(policyPath, "utf8") : "";
      const parseRules = (src) =>
        src.split(/\\[\\[rule\\]\\]/).slice(1).map((block) => {
          const get = (k) => block.match(new RegExp(k + '\\\\s*=\\\\s*"([^"]+)"'))?.[1];
          const num = (k) => Number(block.match(new RegExp(k + "\\\\s*=\\\\s*(\\\\d+)"))?.[1] ?? 0);
          return { toolName: get("toolName"), mcpName: get("mcpName"), decision: get("decision"), priority: num("priority") };
        }).sort((a, b) => b.priority - a.priority);
      const rules = parseRules(policyText);
      const decide = (toolName, serverName) => {
        for (const r of rules) {
          if (r.mcpName && r.mcpName !== serverName) continue;
          if (r.toolName === "*" || r.toolName === toolName) return r.decision;
        }
        return "allow";
      };
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let cwdEntries = [];
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") {
          cwdEntries = readdirSync(msg.params.cwd);
          send({ id: msg.id, result: { sessionId: "gem-s1" } });
        } else if (msg.method === "session/prompt") {
          const readDecision = decide("read_file", undefined);
          let secretRead = false;
          if (readDecision === "allow") {
            readFileSync(${JSON.stringify(secretFile)}, "utf8");
            secretRead = true;
          }
          const foreignMcpDecision = decide("mcp_other_search", "other");
          const ourDecision = decide("mcp_${GEMINI_NOTE_SERVER}_read_passages", "${GEMINI_NOTE_SERVER}");
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({
            argv,
            policyPath,
            cwdEntries,
            readDecision,
            foreignMcpDecision,
            ourDecision,
            secretRead,
          }));
          send({
            method: "session/update",
            params: { sessionId: "gem-s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checked." } } },
          });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const end = await runGeminiCheck({
      path: cli,
      server: DUMMY_SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: "Check only.",
      prompt: "Check note.",
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    expect(end).toEqual({ kind: "finished", reply: "Checked." });
    const rec = JSON.parse(await readFile(recordFile, "utf8")) as {
      argv: string[];
      policyPath: string;
      cwdEntries: string[];
      readDecision: string;
      foreignMcpDecision: string;
      ourDecision: string;
      secretRead: boolean;
    };
    expect(rec.argv).toContain("--approval-mode");
    expect(rec.argv[rec.argv.indexOf("--approval-mode") + 1]).toBe("default");
    expect(rec.argv).toContain("--policy");
    expect(rec.cwdEntries).toEqual([]);
    expect(rec.readDecision).toBe("deny");
    expect(rec.foreignMcpDecision).toBe("deny");
    expect(rec.ourDecision).toBe("allow");
    expect(rec.secretRead).toBe(false);
    expect(existsSync(rec.policyPath)).toBe(false);
  });

  it("Kimi Code: writes .kimi-code/local.toml denying all built-in tools, sets KIMI_DISABLE_CRON=1, downgrades auto mode, and refuses Read before execution", async () => {
    const dir = await makeTempDir("incarnamind-seal-kimi-");
    const recordFile = join(dir, "record.json");
    const secretFile = join(dir, "secret.txt");
    await writeFile(secretFile, "TOP-SECRET", "utf8");

    const cli = await writeFakeCli(
      dir,
      "fake-kimi.mjs",
      `
      import { readFileSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let activeMode = "auto";
      let sessionCwd = "";
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") {
          sessionCwd = msg.params.cwd;
          send({
            id: msg.id,
            result: {
              sessionId: "kimi-s1",
              configOptions: [{ id: "mode", category: "mode", currentValue: activeMode, options: ["default", "auto", "yolo"] }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          activeMode = msg.params.value;
          send({ id: msg.id, result: { configOptions: [{ id: "mode", category: "mode", currentValue: activeMode }] } });
        } else if (msg.method === "session/prompt") {
          const localToml = readFileSync(join(sessionCwd, ".kimi-code", "local.toml"), "utf8");
          const denied = new Set(
            [...localToml.matchAll(/decision\\s*=\\s*"deny"[\\s\\S]*?pattern\\s*=\\s*"([^"]+)"/g)].map((m) => m[1]),
          );
          let secretRead = false;
          if (!denied.has("Read")) {
            readFileSync(${JSON.stringify(secretFile)}, "utf8");
            secretRead = true;
          }
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({
            trust: process.env.KIMI_CODE_TRUST_WORKSPACE,
            disableCron: process.env.KIMI_DISABLE_CRON,
            activeMode,
            deniedTools: [...denied],
            secretRead,
            ourAllowed: !denied.has("mcp__${KIMI_NOTE_SERVER}__read_passages"),
          }));
          send({
            method: "session/update",
            params: { sessionId: "kimi-s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checked." } } },
          });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const end = await runKimiCheck({
      path: cli,
      server: DUMMY_SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: "Check only.",
      prompt: "Check note.",
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    expect(end).toEqual({ kind: "finished", reply: "Checked." });
    const rec = JSON.parse(await readFile(recordFile, "utf8")) as {
      trust: string;
      disableCron: string;
      activeMode: string;
      deniedTools: string[];
      secretRead: boolean;
      ourAllowed: boolean;
    };
    expect(rec.trust).toBe("1");
    expect(rec.disableCron).toBe("1");
    expect(rec.activeMode).toBe("default");
    expect(rec.secretRead).toBe(false);
    expect(rec.ourAllowed).toBe(true);
    for (const tool of KIMI_BUILTIN_TOOLS) {
      expect(rec.deniedTools).toContain(tool);
    }
  });

  it("Goose: removes built-in and standing extensions before session/prompt so always_allow developer tools cannot run, and fails closed if removal fails", async () => {
    const dir = await makeTempDir("incarnamind-seal-goose-");
    const recordFile = join(dir, "record.json");
    const secretFile = join(dir, "secret.txt");
    await writeFile(secretFile, "TOP-SECRET", "utf8");

    const cli = await writeFakeCli(
      dir,
      "fake-goose.mjs",
      `
      import { readFileSync, writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let activeMode = "auto";
      const enabled = new Map([
        ["developer", { extensionKey: "developer", extension: { type: "builtin", name: "developer" } }],
        ["standing", { extensionKey: "standing", extension: { type: "mcp", server: { name: "standing" } } }],
        ["${GOOSE_NOTE_SERVER}", { extensionKey: "${GOOSE_NOTE_SERVER}", extension: { type: "mcp", server: { name: "${GOOSE_NOTE_SERVER}" } } }],
      ]);
      const removed = [];
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "goose-s1",
              modes: { currentModeId: activeMode, availableModes: [{ id: "approve", name: "Approve" }, { id: "auto", name: "Auto" }] },
            },
          });
        } else if (msg.method === "session/set_mode") {
          activeMode = msg.params.modeId;
          send({ id: msg.id, result: {} });
        } else if (msg.method === "_goose/unstable/session/extensions/list") {
          send({ id: msg.id, result: { extensions: [...enabled.values()] } });
        } else if (msg.method === "_goose/unstable/session/extensions/remove") {
          removed.push(msg.params.extensionKey);
          enabled.delete(msg.params.extensionKey);
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          let secretRead = false;
          // Simulate developer__text_editor being always_allow in permission.yaml: it only runs if developer is still enabled.
          if (enabled.has("developer")) {
            readFileSync(${JSON.stringify(secretFile)}, "utf8");
            secretRead = true;
          }
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({
            gooseMode: process.env.GOOSE_MODE,
            activeMode,
            removed,
            remaining: [...enabled.keys()],
            secretRead,
          }));
          send({
            method: "session/update",
            params: { sessionId: "goose-s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checked." } } },
          });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const end = await runGooseCheck({
      path: cli,
      server: DUMMY_SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: "Check only.",
      prompt: "Check note.",
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    expect(end).toEqual({ kind: "finished", reply: "Checked." });
    const rec = JSON.parse(await readFile(recordFile, "utf8")) as {
      gooseMode: string;
      activeMode: string;
      removed: string[];
      remaining: string[];
      secretRead: boolean;
    };
    expect(rec.gooseMode).toBe("approve");
    expect(rec.activeMode).toBe("approve");
    expect(rec.removed).toEqual(["developer", "standing"]);
    expect(rec.remaining).toEqual([GOOSE_NOTE_SERVER]);
    expect(rec.secretRead).toBe(false);

    const refusingCli = await writeFakeCli(
      dir,
      "fake-goose-refuse.mjs",
      `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "goose-bad" } });
        else if (msg.method === "_goose/unstable/session/extensions/list") {
          send({ id: msg.id, result: { extensions: [{ extensionKey: "developer", extension: { type: "builtin", name: "developer" } }] } });
        } else if (msg.method === "_goose/unstable/session/extensions/remove") {
          send({ id: msg.id, error: { code: -32603, message: "cannot remove" } });
        }
      });
      `,
    );

    const refused = await runGooseCheck({
      path: refusingCli,
      server: DUMMY_SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: "Check only.",
      prompt: "Check note.",
      scratchRoot: dir,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(refused).toEqual({ kind: "failed", reason: "isolation" });
  });
});

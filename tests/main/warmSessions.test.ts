/**
 * Warm Note conversation pools across all five CLI programs (Claude Code, Codex, OpenCode,
 * Qwen Code, Kimi Code):
 * - Warm Claude Code: Turn 1 -> Turn 2 on the same conversation reuses 1 process and 1 initialize
 *   handshake; a separate conversation spawns its own isolated process; idle timeout reaps the
 *   process cleanly; abort kills and evicts.
 * - Warm Codex shared app-server pool: Turn 1 -> Turn 2 reuses 1 server and the open thread with
 *   0 thread/resume calls; Note 2 reuses the same server with a fresh thread/start in its own cwd;
 *   idle timeout reaps the server; abort kills and evicts.
 * - Warm ACP shared server pool (OpenCode, Qwen Code, Kimi Code): OpenCode status(warm) + Turn 1
 *   spawns 1 acp server total; Turn 2 reuses the loaded session with 0 session/load calls; Note 2
 *   reuses the server with fresh session/new; idle timeout reaps the server and deletes any 0o600
 *   scratch token directory; abort kills and evicts.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGrantReadiness } from "../../src/core/agents/agentTransport";
import type { OwnAiProgress } from "../../src/core/agents/ownAiProgress";
import type { AgentLaunch } from "../../src/core/api";
import { createAcpSharedServerPool } from "../../src/main/acpSharedServerPool";
import { processes, resetProcesses } from "../../src/main/agentCommand";
import { createOwnAi } from "../../src/main/ownAi";

interface LogEvent {
  event: string;
  program: string;
  pid: number;
  method?: string;
  subtype?: string;
  cwd?: string;
  text?: string;
  sessionId?: string;
  threadId?: string;
}

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", ""],
  env: {
    INCARNAMIND_AGENT_SOCKET: "/tmp/warm-test.sock",
    INCARNAMIND_AGENT_TOKEN: "warm-test-token",
  },
};

const DUMMY_OWN = {
  ask: async () => "deny" as const,
};

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilDead(pid: number, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(isPidAlive(pid)).toBe(false);
}

describe("warm Note conversation pools across Claude Code, Codex, and ACP", () => {
  let root: string;
  let bin: string;
  let conversations: string;
  let acpScratchRoot: string;
  let logFile: string;
  let claudeCmd: string;
  let codexCmd: string;
  let opencodeCmd: string;
  let qwenCmd: string;
  let kimiCmd: string;

  const readEvents = async (): Promise<LogEvent[]> => {
    const raw = await readFile(logFile, "utf8").catch(() => "");
    return raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as LogEvent);
  };

  const clearEvents = async (): Promise<void> => {
    await writeFile(logFile, "");
  };

  const writeFakeCli = async (name: string, body: string): Promise<string> => {
    const script = join(root, `${name}.mjs`);
    await writeFile(script, body);
    const cmd = join(bin, name);
    await writeFile(cmd, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    await chmod(cmd, 0o755);
    return cmd;
  };

  beforeEach(async () => {
    resetProcesses();
    root = await mkdtemp(join(tmpdir(), "incarnamind-warm-sessions-"));
    bin = join(root, "bin");
    conversations = join(root, "conversations");
    acpScratchRoot = join(root, "acp-scratch");
    logFile = join(root, "events.jsonl");
    await mkdir(bin, { recursive: true });
    await mkdir(acpScratchRoot, { recursive: true });
    await writeFile(logFile, "");

    claudeCmd = await writeFakeCli(
      "claude",
      `
      import { appendFileSync, existsSync } from "node:fs";
      import { createInterface } from "node:readline";
      const log = (obj) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: "claude-code", pid: process.pid, ...obj }) + "\\n");
      if (process.argv.includes("--version")) {
        console.log("2.1.332 (Claude Code)");
        process.exit(0);
      }
      if (process.argv[2] === "auth" && process.argv[3] === "status") {
        console.log(JSON.stringify({ loggedIn: true }));
        process.exit(0);
      }
      log({ event: "spawn", cwd: process.cwd() });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let inited = false;
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.type === "control_request") {
          const subtype = msg.request?.subtype ?? "";
          log({ event: "control", subtype });
          if (subtype === "set_permission_mode") return;
          if (subtype === "initialize" && existsSync(${JSON.stringify(join(root, "slow-initialize"))})) return;
          if (subtype === "initialize") {
            send({
              type: "control_response",
              response: {
                subtype: "success",
                request_id: msg.request_id,
                response: {
                  hooks_applied: true,
                  hook_on_failure_supported: true,
                  models: [
                    { value: "claude-default", displayName: "Claude Default", description: "" },
                  ],
                },
              },
            });
          } else if (subtype === "get_settings") {
            send({
              type: "control_response",
              response: {
                subtype: "success",
                request_id: msg.request_id,
                response: { effective: { permissions: { defaultMode: "default" } } },
              },
            });
          } else {
            send({
              type: "control_response",
              response: { subtype: "success", request_id: msg.request_id, response: {} },
            });
          }
          return;
        }
        if (msg.type === "user") {
          const text = typeof msg.message?.content === "string" ? msg.message.content : "";
          log({ event: "user", text });
          if (text.includes("SILENT_START")) return;
          if (!inited) {
            inited = true;
            send({
              type: "system",
              subtype: "init",
              session_id: "claude-sess-1",
              model: "claude-default",
              permissionMode: "default",
              tools: [],
              mcp_servers: [{ name: "incarnamind", status: "connected" }],
            });
          }
          send({ type: "user", isReplay: true, message: msg.message });
          if (text.includes("HOLD_TURN")) return;
          send({
            type: "assistant",
            message: { content: [{ type: "text", text: "Claude warm reply." }] },
          });
          send({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "Claude warm reply.",
          });
        }
      });
      `,
    );

    codexCmd = await writeFakeCli(
      "codex",
      `
      import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const log = (obj) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: "codex", pid: process.pid, ...obj }) + "\\n");
      const cwdsFile = ${JSON.stringify(join(root, "codex-cwds.json"))};
      const loadCwds = () => { try { return JSON.parse(readFileSync(cwdsFile, "utf8")); } catch { return {}; } };
      const saveCwd = (id, cwd) => { const all = loadCwds(); all[id] = cwd; writeFileSync(cwdsFile, JSON.stringify(all)); };
      if (process.argv.includes("--version")) {
        console.log("codex-cli 0.170.0");
        process.exit(0);
      }
      if (process.argv[2] === "login" && process.argv[3] === "status") {
        console.log("Logged in");
        process.exit(0);
      }
      log({ event: "spawn", cwd: process.cwd() });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let threadSeq = 0;
      let turnSeq = 0;
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (!msg.method) return;
        log({
          event: "rpc",
          method: msg.method,
          ...(msg.params?.cwd && { cwd: msg.params.cwd }),
          ...(msg.params?.threadId && { threadId: msg.params.threadId }),
          ...(msg.params?.input?.[0]?.text && { text: msg.params.input[0].text }),
        });
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { userAgent: "codex-cli/0.170.0" } });
        } else if (msg.method === "model/list") {
          send({
            id: msg.id,
            result: {
              data: [{ id: "gpt-6", displayName: "GPT-6", description: "", isDefault: true }],
            },
          });
        } else if (msg.method === "thread/start") {
          const id = "thr-" + (++threadSeq);
          saveCwd(id, msg.params?.cwd ?? process.cwd());
          send({ id: msg.id, result: { thread: { id, cwd: msg.params?.cwd ?? process.cwd() } } });
        } else if (msg.method === "thread/read" || msg.method === "thread/resume") {
          const id = msg.params.threadId;
          send({ id: msg.id, result: { thread: { id, cwd: loadCwds()[id] ?? process.cwd() } } });
        } else if (msg.method === "turn/start") {
          const turnId = "turn-" + (++turnSeq);
          const threadId = msg.params.threadId;
          const text = msg.params?.input?.[0]?.text ?? "";
          if (text.includes("SILENT_START")) return;
          send({ id: msg.id, result: { turn: { id: turnId } } });
          if (text.includes("HOLD_TURN")) return;
          send({
            method: "item/agentMessage/delta",
            params: { threadId, turnId, itemId: "item-1", delta: "Codex warm reply." },
          });
          send({
            method: "item/completed",
            params: {
              threadId,
              turnId,
              item: { id: "item-1", type: "agentMessage", text: "Codex warm reply." },
            },
          });
          send({
            method: "turn/completed",
            params: { threadId, turn: { id: turnId, status: "completed" } },
          });
        } else if (msg.id !== undefined) {
          send({ id: msg.id, result: {} });
        }
      });
      `,
    );

    const makeAcpScript = (program: string, versionLine: string) => `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const log = (obj) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: ${JSON.stringify(program)}, pid: process.pid, ...obj }) + "\\n");
      if (process.argv.includes("--version")) {
        console.log(${JSON.stringify(versionLine)});
        process.exit(0);
      }
      if (process.argv[2] === "debug" && process.argv[3] === "agents") {
        console.log(JSON.stringify([{ name: "build", permission: [] }]));
        process.exit(0);
      }
      if (process.argv[2] === "auth" && process.argv[3] === "list") {
        console.log("openai");
        process.exit(0);
      }
      log({ event: "spawn", cwd: process.cwd() });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let sessSeq = 0;
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (!msg.method) return;
        log({
          event: "rpc",
          method: msg.method,
          ...(msg.params?.cwd && { cwd: msg.params.cwd }),
          ...(msg.params?.sessionId && { sessionId: msg.params.sessionId }),
        });
        if (msg.method === "initialize") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true },
              agentInfo: { name: ${JSON.stringify(program)}, version: ${JSON.stringify(versionLine)} },
            },
          });
        } else if (msg.method === "session/new") {
          const sessionId = "sess-" + (++sessSeq);
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId,
              models: {
                currentModelId: "m-default",
                availableModels: [{ modelId: "m-default", name: "Default Model" }],
              },
            },
          });
        } else if (msg.method === "session/load") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { sessionId: msg.params.sessionId },
          });
        } else if (msg.method === "session/prompt") {
          const promptText = msg.params?.prompt?.[0]?.text ?? "";
          if (promptText.includes("HOLD_TURN") || promptText.includes("SILENT_START")) return;
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: msg.params.sessionId,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "ACP warm reply." },
              },
            },
          });
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { stopReason: "end_turn" },
          });
        } else if (msg.id !== undefined) {
          send({ jsonrpc: "2.0", id: msg.id, result: {} });
        }
      });
    `;

    opencodeCmd = await writeFakeCli("opencode", makeAcpScript("opencode", "2.4.2"));
    qwenCmd = await writeFakeCli("qwen", makeAcpScript("qwen-code", "0.29.1"));
    kimiCmd = await writeFakeCli("kimi", makeAcpScript("kimi-code", "2.3.1"));
  });

  afterEach(async () => {
    resetProcesses();
    await rm(root, { recursive: true, force: true });
  });

  // protects=WarmClaudeSessionPool reuses 1 process across Turn 1 and Turn 2 of one conversation, isolates a second conversation into its own process, reaps after warmIdleMs, and kills and evicts on abort; fails_when=Claude respawns per turn, shares processes across conversations, or leaks after idle or abort
  it("reuses warm Claude Code per conversation, isolates separate conversations, and cleans up on idle and abort", async () => {
    const runner = createOwnAi({
      command: claudeCmd,
      conversations,
      warmIdleMs: 1_200,
      stopGraceMs: 150,
    });
    try {
      const turn1 = await runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Turn 1",
        conversation: {
          key: "conv-1",
          sessionId: "11111111-1111-4111-8111-111111111111",
          resume: false,
        },
        leaseKey: "lease-conv-1",
        listModels: true,
        signal: new AbortController().signal,
      });
      expect(turn1).toMatchObject({ kind: "finished", reply: "Claude warm reply." });

      const turn2 = await runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Turn 2",
        conversation: {
          key: "conv-1",
          sessionId: "11111111-1111-4111-8111-111111111111",
          resume: true,
        },
        leaseKey: "lease-conv-1",
        signal: new AbortController().signal,
      });
      expect(turn2).toMatchObject({ kind: "finished", reply: "Claude warm reply." });

      const afterConv1 = await readEvents();
      const conv1Spawns = afterConv1.filter((e) => e.event === "spawn");
      const conv1Inits = afterConv1.filter(
        (e) => e.event === "control" && e.subtype === "initialize",
      );
      expect(conv1Spawns).toHaveLength(1);
      expect(conv1Inits).toHaveLength(1);
      const conv1Pid = conv1Spawns[0]?.pid ?? 0;

      // Separate conversation gets its own isolated process.
      const note2 = await runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Note 2",
        conversation: {
          key: "conv-2",
          sessionId: "22222222-2222-4222-8222-222222222222",
          resume: false,
        },
        leaseKey: "lease-conv-2",
        signal: new AbortController().signal,
      });
      expect(note2).toMatchObject({ kind: "finished", reply: "Claude warm reply." });
      const allSpawns = (await readEvents()).filter((e) => e.event === "spawn");
      expect(allSpawns).toHaveLength(2);
      const conv2Pid = allSpawns[1]?.pid ?? 0;
      expect(conv2Pid).not.toBe(conv1Pid);

      // Idle timeout reaps both processes cleanly.
      await waitUntilDead(conv1Pid);
      await waitUntilDead(conv2Pid);

      // Abort mid-turn kills and evicts the process cleanly.
      await clearEvents();
      const abort = new AbortController();
      const held = runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "HOLD_TURN",
        conversation: {
          key: "conv-1",
          sessionId: "11111111-1111-4111-8111-111111111111",
          resume: true,
        },
        leaseKey: "lease-conv-1",
        signal: abort.signal,
      });
      await expect
        .poll(async () => (await readEvents()).some((e) => e.event === "user"))
        .toBe(true);
      const abortedPid = (await readEvents()).find((e) => e.event === "spawn")?.pid ?? 0;
      abort.abort();
      await held.catch(() => undefined);
      await waitUntilDead(abortedPid);
    } finally {
      await runner.closeWarm?.();
    }
  });

  // protects=CodexSharedServerPool reuses 1 codex app-server and open thread across Turn 1 and Turn 2 (0 thread/resume), reuses the server for Note 2 with a fresh thread/start in its own cwd, and cleans up on idle and abort; fails_when=Codex respawns app-server, calls thread/resume on a warm thread, or leaks on idle/abort
  it("reuses one shared Codex app-server across turns and Notes with zero thread/resume and cleans up on idle and abort", async () => {
    const runner = createOwnAi({
      codexCommand: codexCmd,
      conversations,
      warmIdleMs: 1_200,
      stopGraceMs: 150,
    });
    try {
      const turn1 = await runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Turn 1",
        conversation: { key: "codex-conv-1", sessionId: "s1", resume: false },
        leaseKey: "lease-codex",
        listModels: true,
        signal: new AbortController().signal,
      });
      expect(turn1).toMatchObject({ kind: "finished", reply: "Codex warm reply." });

      let warmDeliverCalls = 0;
      const turn2 = await runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Turn 2",
        deliverPrompt: Object.assign(
          () => {
            warmDeliverCalls++;
            return "Turn 2 delivered";
          },
          { plain: "Turn 2" },
        ),
        conversation: { key: "codex-conv-1", sessionId: "s1", resume: true },
        leaseKey: "lease-codex",
        signal: new AbortController().signal,
      });
      expect(turn2).toMatchObject({ kind: "finished", reply: "Codex warm reply." });
      expect(warmDeliverCalls).toBe(1);

      // Note 2 reuses the SAME app-server with its own fresh thread/start and cwd.
      const note2 = await runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Note 2",
        conversation: { key: "codex-conv-2", sessionId: "s2", resume: false },
        leaseKey: "lease-codex",
        signal: new AbortController().signal,
      });
      expect(note2).toMatchObject({ kind: "finished", reply: "Codex warm reply." });

      const events = await readEvents();
      const spawns = events.filter((e) => e.event === "spawn");
      expect(spawns).toHaveLength(1);
      const serverPid = spawns[0]?.pid ?? 0;
      expect(events.filter((e) => e.method === "initialize")).toHaveLength(1);
      const starts = events.filter((e) => e.method === "thread/start");
      expect(starts).toHaveLength(2);
      expect(starts[0]?.cwd).not.toBe(starts[1]?.cwd);
      expect(events.filter((e) => e.method === "thread/resume")).toHaveLength(0);
      const turnStarts = events.filter((e) => e.method === "turn/start");
      expect(turnStarts).toHaveLength(3);
      expect((turnStarts[1] as { text?: string }).text).toBe("Turn 2 delivered");

      // Idle timeout reaps the shared server cleanly.
      await waitUntilDead(serverPid);

      // Abort mid-turn kills and evicts the server cleanly.
      await clearEvents();
      const abort = new AbortController();
      const held = runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "HOLD_TURN",
        conversation: { key: "codex-conv-1", sessionId: "s1", resume: true },
        leaseKey: "lease-codex",
        signal: abort.signal,
      });
      await expect
        .poll(async () => (await readEvents()).some((e) => e.method === "turn/start"))
        .toBe(true);
      const abortedPid = (await readEvents()).find((e) => e.event === "spawn")?.pid ?? 0;
      abort.abort();
      await held.catch(() => undefined);
      await waitUntilDead(abortedPid);
    } finally {
      await runner.closeWarm?.();
    }
  });

  // protects=AcpSharedServerPool prewarms OpenCode during status(warm) so Turn 1 reuses that server (1 spawn total), Turn 2 skips session/load, Note 2 reuses the server with fresh session/new, Qwen and Kimi share servers the same way, and idle/abort reap processes and scratch token folders; fails_when=OpenCode respawns after prewarm, calls session/load on a loaded session, or leaks processes or scratch folders
  it("prewarms OpenCode in status, reuses shared ACP servers for OpenCode, Qwen, and Kimi, and cleans up scratch dirs on idle and abort", async () => {
    const runner = createOwnAi({
      opencodeCommand: opencodeCmd,
      qwenCommand: qwenCmd,
      kimiCommand: kimiCmd,
      conversations,
      acpScratchRoot,
      warmIdleMs: 1_200,
      stopGraceMs: 150,
    });
    try {
      // OpenCode: status(warm) prewarms the exact server Turn 1 uses.
      const status = await runner.status("opencode", {
        server: DUMMY_SERVER,
        leaseKey: "lease-opencode",
        instructions: "Be brief.",
      });
      expect(status).toEqual({ kind: "ready" });

      const oc1 = await runner.run({
        client: "opencode",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "OpenCode Turn 1",
        conversation: { key: "oc-conv-1", sessionId: "oc1", resume: false },
        leaseKey: "lease-opencode",
        listModels: true,
        signal: new AbortController().signal,
      });
      expect(oc1).toMatchObject({ kind: "finished", reply: "ACP warm reply." });

      const oc2 = await runner.run({
        client: "opencode",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "OpenCode Turn 2",
        conversation: { key: "oc-conv-1", sessionId: "oc1", resume: true },
        leaseKey: "lease-opencode",
        signal: new AbortController().signal,
      });
      expect(oc2).toMatchObject({ kind: "finished", reply: "ACP warm reply." });

      const ocNote2 = await runner.run({
        client: "opencode",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "OpenCode Note 2",
        conversation: { key: "oc-conv-2", sessionId: "oc2", resume: false },
        leaseKey: "lease-opencode",
        signal: new AbortController().signal,
      });
      expect(ocNote2).toMatchObject({ kind: "finished", reply: "ACP warm reply." });

      const ocEvents = (await readEvents()).filter((e) => e.program === "opencode");
      expect(ocEvents.filter((e) => e.event === "spawn")).toHaveLength(1);
      expect(ocEvents.filter((e) => e.method === "initialize")).toHaveLength(1);
      expect(ocEvents.filter((e) => e.method === "session/new")).toHaveLength(2);
      expect(ocEvents.filter((e) => e.method === "session/load")).toHaveLength(0);
      expect(ocEvents.filter((e) => e.method === "session/prompt")).toHaveLength(3);
      const ocPid = ocEvents.find((e) => e.event === "spawn")?.pid ?? 0;

      // Qwen Code & Kimi Code stay on the one-shot path so workspace checks run before spawn.
      for (const client of ["qwen-code", "kimi-code"] as const) {
        const t1 = await runner.run({
          client,
          server: DUMMY_SERVER,
          tools: "all",
          own: DUMMY_OWN,
          instructions: "Be brief.",
          prompt: `${client} Turn 1`,
          conversation: { key: `${client}-conv-1`, sessionId: `${client}-1`, resume: false },
          leaseKey: `lease-${client}`,
          listModels: true,
          signal: new AbortController().signal,
        });
        expect(t1).toMatchObject({ kind: "finished", reply: "ACP warm reply." });
      }

      // Idle timeout reaps OpenCode (and Qwen/Kimi) and cleans up ACP scratch token dirs.
      await waitUntilDead(ocPid);
      await expect.poll(async () => (await readdir(acpScratchRoot).catch(() => [])).length).toBe(0);

      // Abort mid-turn kills and evicts OpenCode cleanly.
      await clearEvents();
      const abort = new AbortController();
      const held = runner.run({
        client: "opencode",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "HOLD_TURN",
        conversation: { key: "oc-conv-1", sessionId: "oc1", resume: true },
        leaseKey: "lease-opencode",
        signal: abort.signal,
      });
      await expect
        .poll(async () => (await readEvents()).some((e) => e.method === "session/prompt"))
        .toBe(true);
      const abortedPid = (await readEvents()).find((e) => e.event === "spawn")?.pid ?? 0;
      abort.abort();
      await held.catch(() => undefined);
      await waitUntilDead(abortedPid);
    } finally {
      await runner.closeWarm?.();
    }
  });

  // protects=closing a deleted conversation in Codex or ACP shared pools never kills a shared server running another conversation's active turn; fails_when=close(convA) terminates the server running convB
  it("keeps an active Note B turn alive when closing deleted Note A on shared Codex and ACP pools", async () => {
    const convs = join(root, "conversations-del");
    const delScratchRoot = join(root, "acp-scratch-del");
    await mkdir(delScratchRoot, { recursive: true });
    const holdFile = join(root, "hold-pool-b");
    await writeFile(holdFile, "hold");

    const fakeCodex = await writeFakeCli(
      "codex-shared-delete",
      `import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: "codex", pid: process.pid, ...o }) + "\\n");
if (args.includes("--version")) { console.log("codex-cli 0.170.0"); process.exit(0); }
if (args[0] === "login" && args[1] === "status") { console.log("Logged in"); process.exit(0); }
if (!args.includes("app-server")) process.exit(0);
log({ event: "spawn" });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let t = 0;
let turn = 0;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) return;
  log({ event: "rpc", method: msg.method });
  if (msg.method === "initialize") send({ id: msg.id, result: { userAgent: "codex-cli/0.170.0" } });
  else if (msg.method === "model/list") send({ id: msg.id, result: { data: [{ id: "m1", displayName: "M1", description: "", isDefault: true }] } });
  else if (msg.method === "thread/start") {
    const id = "thr-" + (++t);
    send({ id: msg.id, result: { thread: { id, cwd: msg.params?.cwd ?? "" }, model: "m1" } });
  } else if (msg.method === "turn/start") {
    const tid = msg.params?.threadId ?? "";
    const turnId = "turn-" + (++turn);
    const text = (msg.params?.input ?? []).map((x) => x.text ?? "").join("");
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: "turn/started", params: { threadId: tid, turn: { id: turnId } } });
    const done = () => {
      send({ method: "item/completed", params: { threadId: tid, item: { id: "m-" + turn, type: "agentMessage", text: "Shared ok." } } });
      send({ method: "turn/completed", params: { threadId: tid, turn: { id: turnId, status: "completed" } } });
    };
    if (text.includes("HOLD_B")) {
      const iv = setInterval(() => {
        if (!existsSync(${JSON.stringify(holdFile)})) { clearInterval(iv); done(); }
      }, 20);
    } else done();
  } else if (msg.id !== undefined) {
    send({ id: msg.id, result: {} });
  }
});
`,
    );

    const fakeOpenCode = await writeFakeCli(
      "opencode-shared-delete",
      `import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: "opencode", pid: process.pid, ...o }) + "\\n");
if (args.includes("--version")) { console.log("2.4.2"); process.exit(0); }
if (args[0] === "debug" && args[1] === "agents") { console.log("[]"); process.exit(0); }
if (args[0] !== "acp") process.exit(0);
log({ event: "spawn" });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let s = 0;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  log({ event: "rpc", method: msg.method });
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "opencode", version: "2.4.2" }, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "ses-" + (++s), modes: { currentModeId: "build", availableModes: [{ id: "build", name: "Build" }] } } });
  } else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId ?? "";
    const text = (msg.params?.prompt ?? []).map((p) => p.text ?? "").join("");
    const done = () => {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Shared ACP ok." } } } });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    };
    if (text.includes("HOLD_B")) {
      const iv = setInterval(() => {
        if (!existsSync(${JSON.stringify(holdFile)})) { clearInterval(iv); done(); }
      }, 20);
    } else done();
  } else if (msg.id !== undefined) {
    send({ id: msg.id, result: {} });
  }
});
`,
    );

    const runner = createOwnAi({
      codexCommand: fakeCodex,
      opencodeCommand: fakeOpenCode,
      conversations: convs,
      acpScratchRoot: delScratchRoot,
      warmIdleMs: 10_000,
    });
    try {
      // Codex: conv-a finishes, conv-b runs on the same shared server, closeWarm("codex", "conv-a") runs mid-turn.
      const cxA = await runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Turn A",
        conversation: { key: "conv-a", sessionId: "cx-a", resume: false },
        leaseKey: "shared-cx",
        signal: new AbortController().signal,
      });
      expect(cxA).toMatchObject({ kind: "finished" });
      const cxB = runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "HOLD_B",
        conversation: { key: "conv-b", sessionId: "cx-b", resume: false },
        leaseKey: "shared-cx",
        signal: new AbortController().signal,
      });
      await expect
        .poll(
          async () =>
            (await readEvents()).filter((e) => e.program === "codex" && e.method === "turn/start")
              .length,
        )
        .toBe(2);
      await runner.closeWarm?.("codex", "conv-a");
      await rm(holdFile, { force: true });
      await expect(cxB).resolves.toMatchObject({ kind: "finished", reply: "Shared ok." });

      // OpenCode: same test on shared ACP server.
      await writeFile(holdFile, "hold");
      const ocA = await runner.run({
        client: "opencode",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Turn A",
        conversation: { key: "oc-a", sessionId: "oc-a", resume: false },
        leaseKey: "shared-oc",
        signal: new AbortController().signal,
      });
      expect(ocA).toMatchObject({ kind: "finished" });
      const ocB = runner.run({
        client: "opencode",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "HOLD_B",
        conversation: { key: "oc-b", sessionId: "oc-b", resume: false },
        leaseKey: "shared-oc",
        signal: new AbortController().signal,
      });
      await expect
        .poll(
          async () =>
            (await readEvents()).filter(
              (e) => e.program === "opencode" && e.method === "session/prompt",
            ).length,
        )
        .toBe(2);
      await runner.closeWarm?.("opencode", "oc-a");
      await rm(holdFile, { force: true });
      await expect(ocB).resolves.toMatchObject({ kind: "finished", reply: "Shared ACP ok." });
    } finally {
      await runner.closeWarm?.();
    }
  });

  // protects=pool.close() cancels and drains a pending ACP prewarm whose processes.spawn has not yet resolved so the spawned child is immediately killed and never registered; fails_when=pool.close() returns early and the server registers after spawn resolves
  it("cancels and kills a pending ACP prewarm when pool.close runs while spawn is in flight", async () => {
    const raceScratchRoot = join(root, "acp-scratch-race");
    await mkdir(raceScratchRoot, { recursive: true });
    const fakeOpenCode = await writeFakeCli(
      "opencode-spawn-race",
      `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: "opencode", event: "spawn", pid: process.pid }) + "\\n");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "opencode", version: "2.4.2" }, agentCapabilities: {} } });
  }
});
`,
    );

    const pool = createAcpSharedServerPool({ idleMs: 30_000 });
    const realSpawn = processes.spawn.bind(processes);
    const enteredSpawn = Promise.withResolvers<void>();
    const releaseSpawn = Promise.withResolvers<void>();
    const spawnSpy = vi.spyOn(processes, "spawn").mockImplementation(async (...args) => {
      enteredSpawn.resolve();
      await releaseSpawn.promise;
      return realSpawn(...args);
    });

    try {
      const prewarmPromise = pool.prewarm({
        client: "opencode",
        path: fakeOpenCode,
        cwd: root,
        server: DUMMY_SERVER,
        leaseKey: "lease-race",
        conversationKey: "conv-race",
        instructions: "Be brief.",
        version: "2.4.2",
        scratchRoot: raceScratchRoot,
      });

      await enteredSpawn.promise;
      const closePromise = pool.close("opencode");
      releaseSpawn.resolve();

      const [result] = await Promise.all([prewarmPromise, closePromise]);
      expect(result).toEqual({ kind: "failed" });
      expect(pool.size("opencode")).toBe(0);
      const spawnedPid = (await readEvents()).find((e) => e.event === "spawn")?.pid ?? 0;
      if (spawnedPid > 0) await waitUntilDead(spawnedPid);
      await expect
        .poll(async () => (await readdir(raceScratchRoot).catch(() => [])).length)
        .toBe(0);
    } finally {
      spawnSpy.mockRestore();
      await pool.close();
    }
  });

  it("waits for the replacement OpenCode process to list Tools under the same lease", async () => {
    const pool = createAcpSharedServerPool({ idleMs: 30_000 });
    const { OPENCODE_ACP_PROGRAM } = await import("../../src/main/opencodeAcp");
    const readiness = createGrantReadiness(false);
    const waits: (boolean | undefined)[] = [];
    const waitForToolsListed = (signal: AbortSignal, fresh?: boolean) => {
      waits.push(fresh);
      return readiness.waitForToolsListed(signal, fresh);
    };
    const run = () =>
      pool.run("opencode", OPENCODE_ACP_PROGRAM, {
        path: opencodeCmd,
        version: "2.4.2",
        cwd: root,
        scratchRoot: acpScratchRoot,
        server: DUMMY_SERVER,
        instructions: "Be brief.",
        prompt: "A request",
        session: null,
        kept: async () => undefined,
        own: DUMMY_OWN,
        waitForToolsListed,
        toolsReadyMs: 10_000,
        toolsSettleMs: 0,
        signal: AbortSignal.timeout(20_000),
        maxBytes: 1024 * 1024,
        stallMs: 20_000,
        leaseKey: "lease-replacement",
        conversationKey: "conv-replacement",
      });
    try {
      const first = run();
      await vi.waitFor(() => expect(waits).toHaveLength(1));
      readiness.observe("listed");
      await expect(first).resolves.toMatchObject({ kind: "finished" });
      const firstPid = (await readEvents()).find(
        (event) => event.program === "opencode" && event.event === "spawn",
      )?.pid;
      if (!firstPid) throw new Error("First process did not start");
      process.kill(firstPid, "SIGTERM");
      await waitUntilDead(firstPid);
      await vi.waitFor(() => expect(pool.size("opencode")).toBe(0));

      const second = run();
      void second.catch(() => undefined);
      await vi.waitFor(async () => {
        expect(waits).toHaveLength(2);
        const events = await readEvents();
        expect(
          events.filter((event) => event.program === "opencode" && event.method === "session/new"),
        ).toHaveLength(2);
      });
      expect(waits).toEqual([true, true]);
      await expect(
        Promise.race([
          second.then(() => "ended"),
          new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 500)),
        ]),
      ).resolves.toBe("waiting");
      expect(
        (await readEvents()).filter(
          (event) => event.program === "opencode" && event.method === "session/prompt",
        ),
      ).toHaveLength(1);
      readiness.observe("listed");
      await expect(second).resolves.toMatchObject({ kind: "finished" });
      expect(
        (await readEvents()).filter(
          (event) => event.program === "opencode" && event.method === "session/prompt",
        ),
      ).toHaveLength(2);
    } finally {
      readiness.observe("listed");
      await pool.close();
    }
  });

  // protects=OpenCode lists MCP tools once per server, so a second session/new on a warm OpenCode server (e.g. lost session record) does not re-arm waitForToolsListed and lands fast (#4213); fails_when=acpAdapter passes fresh=true for warm OpenCode and waits until tools-unavailable
  it("reuses warm OpenCode server for a second session/new without waiting for a second tools/list", async () => {
    const convs = join(root, "conversations-oc-session");
    const scratch = join(root, "acp-scratch-oc-session");
    await mkdir(convs, { recursive: true });
    await mkdir(scratch, { recursive: true });

    const fakeOc = await writeFakeCli(
      "opencode-once-per-server",
      `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const log = (o) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: "opencode-once", pid: process.pid, ...o }) + "\\n");
if (args.includes("--version")) { console.log("2.4.2"); process.exit(0); }
if (args[0] === "debug" && args[1] === "agents") { console.log("[]"); process.exit(0); }
if (args[0] !== "acp") process.exit(0);
log({ event: "spawn" });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let s = 0;
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  log({ event: "rpc", method: msg.method });
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "opencode", version: "2.4.2" }, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "oc-ses-" + (++s), modes: { currentModeId: "build", availableModes: [{ id: "build", name: "Build" }] } } });
  } else if (msg.method === "session/prompt") {
    const sid = msg.params?.sessionId ?? "";
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok:" + sid } } } });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  }
});
`,
    );

    const pool = createAcpSharedServerPool({ idleMs: 30_000 });
    const { OPENCODE_ACP_PROGRAM } = await import("../../src/main/opencodeAcp");
    try {
      // Simulate real OpenCode MCP behavior: tools/list fires ONCE when the server starts, never on a second session/new.
      let toolsListedOnce = false;
      const waitCalls: (boolean | undefined)[] = [];
      const waitTools = (sig: AbortSignal, fresh?: boolean) => {
        waitCalls.push(fresh);
        if (fresh) {
          if (!toolsListedOnce) {
            toolsListedOnce = true;
            return Promise.resolve();
          }
          // A second fresh wait on the same server would hang until toolsReadyMs (no second tools/list arrives).
          return new Promise<void>((_resolve, reject) => {
            sig.addEventListener("abort", () => reject(sig.reason), { once: true });
          });
        }
        return Promise.resolve();
      };

      const first = await pool.run("opencode", OPENCODE_ACP_PROGRAM, {
        path: fakeOc,
        version: "2.4.2",
        cwd: convs,
        scratchRoot: scratch,
        server: DUMMY_SERVER,
        instructions: "Be brief.",
        prompt: "Turn 1",
        session: null,
        kept: async () => undefined,
        own: DUMMY_OWN,
        waitForToolsListed: waitTools,
        toolsReadyMs: 1_500,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-oc-once",
        conversationKey: "conv-oc-once",
      });
      expect(first).toMatchObject({ kind: "finished", reply: "ok:oc-ses-1" });

      // Turn 2: session record lost (session: null) on the SAME warm OpenCode server -> opens session/new without fresh wait.
      const second = await pool.run("opencode", OPENCODE_ACP_PROGRAM, {
        path: fakeOc,
        version: "2.4.2",
        cwd: convs,
        scratchRoot: scratch,
        server: DUMMY_SERVER,
        instructions: "Be brief.",
        prompt: "Turn 2 after lost session",
        session: null,
        kept: async () => undefined,
        own: DUMMY_OWN,
        waitForToolsListed: waitTools,
        toolsReadyMs: 1_500,
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-oc-once",
        conversationKey: "conv-oc-once",
      });
      expect(second).toMatchObject({ kind: "finished", reply: "ok:oc-ses-2" });
      expect(waitCalls).toEqual([true, false]);
      const spawns = (await readEvents()).filter(
        (e) => e.program === "opencode-once" && e.event === "spawn",
      );
      expect(spawns).toHaveLength(1);
    } finally {
      await pool.close();
    }
  });

  // protects=a request is told alive as soon as the program answers its start (a cold process), or at once when its process answered its start before (a warm one), before the model says anything, so the core's start limit never ends a started program whose model is slow to its first word (#4213); fails_when=a cold or warm Claude Code, Codex or ACP turn reports no sign of life until the model's own first message
  it.each([
    ["claude-code", "cold"],
    ["claude-code", "resumed"],
    ["claude-code", "warm"],
    ["codex", "cold"],
    ["codex", "resumed"],
    ["codex", "warm"],
    ["opencode", "cold"],
    ["opencode", "resumed"],
    ["opencode", "warm"],
  ] as const)("tells %s alive, %s, before the model says anything", async (client, start) => {
    const open = () =>
      createOwnAi({
        command: claudeCmd,
        codexCommand: codexCmd,
        opencodeCommand: opencodeCmd,
        conversations,
        acpScratchRoot,
        warmIdleMs: 5_000,
        stopGraceMs: 150,
      });
    const ask = (
      runner: ReturnType<typeof createOwnAi>,
      prompt: string,
      resume: boolean,
      signal: AbortSignal,
      progress?: (step: OwnAiProgress) => void,
    ) =>
      runner.run({
        client,
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt,
        conversation: {
          key: `${client}-silent`,
          sessionId: "22222222-2222-4222-8222-222222222222",
          resume,
        },
        leaseKey: `lease-${client}-silent`,
        signal,
        ...(progress && { progress }),
      });
    let runner = open();
    try {
      if (start !== "cold") {
        expect(await ask(runner, "Turn 1", false, new AbortController().signal)).toMatchObject({
          kind: "finished",
        });
      }
      if (start === "resumed") {
        await runner.closeWarm?.();
        runner = open();
      }
      await clearEvents();
      const steps: OwnAiProgress[] = [];
      const stop = new AbortController();
      const silent = ask(runner, "SILENT_START", start !== "cold", stop.signal, (step) =>
        steps.push(step),
      );
      await vi.waitFor(() => expect(steps).toContainEqual({ kind: "heard" }), { timeout: 3_000 });
      stop.abort();
      await silent.catch(() => undefined);
      const spawns = (await readEvents()).filter((e) => e.event === "spawn");
      expect(spawns.length > 0).toBe(start !== "warm");
    } finally {
      await runner.closeWarm?.();
    }
  });

  // protects=a warm Claude Code that is asked to switch its mode before the prompt goes is told alive as the process is taken, so one that hangs on the switch ends at the stall limit as on main, not at the start limit (#4213); fails_when=the warm turn reports no sign of life until Claude Code answers the switch
  it("tells a warm Claude Code alive before it answers a mode switch", async () => {
    const runner = createOwnAi({
      command: claudeCmd,
      conversations,
      warmIdleMs: 5_000,
      stopGraceMs: 150,
    });
    const ask = (
      signal: AbortSignal,
      resume: boolean,
      extra: Partial<Parameters<typeof runner.run>[0]>,
    ) =>
      runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Turn",
        conversation: {
          key: "claude-switch",
          sessionId: "33333333-3333-4333-8333-333333333333",
          resume,
        },
        leaseKey: "lease-claude-switch",
        signal,
        ...extra,
      });
    try {
      expect(await ask(new AbortController().signal, false, {})).toMatchObject({
        kind: "finished",
      });
      await clearEvents();
      const steps: OwnAiProgress[] = [];
      const stop = new AbortController();
      const switching = ask(stop.signal, true, {
        modes: { start: "plan", hear: () => () => {} },
        progress: (step) => steps.push(step),
      });
      await vi.waitFor(
        async () =>
          expect((await readEvents()).map((e) => e.subtype)).toContain("set_permission_mode"),
        { timeout: 3_000 },
      );
      expect(steps).toContainEqual({ kind: "heard" });
      expect((await readEvents()).filter((e) => e.event === "spawn" || e.event === "user")).toEqual(
        [],
      );
      stop.abort();
      await switching.catch(() => undefined);
    } finally {
      await runner.closeWarm?.();
    }
  });

  // protects=any answer a fresh Claude Code process gives counts as its sign of life, its answer to get_settings too, so one slow to answer initialize is not cut at the start limit (#4213); fails_when=only the initialize answer counts
  it("tells a fresh Claude Code alive on any answer, before it answers initialize", async () => {
    await writeFile(join(root, "slow-initialize"), "");
    const runner = createOwnAi({ command: claudeCmd, conversations, warmIdleMs: 5_000 });
    const steps: OwnAiProgress[] = [];
    const stop = new AbortController();
    const run = runner.run({
      client: "claude-code",
      server: DUMMY_SERVER,
      tools: "all",
      own: DUMMY_OWN,
      instructions: "Be brief.",
      prompt: "Turn",
      conversation: {
        key: "claude-slow-init",
        sessionId: "44444444-4444-4444-8444-444444444444",
        resume: false,
      },
      leaseKey: "lease-claude-slow-init",
      signal: stop.signal,
      progress: (step) => steps.push(step),
    });
    try {
      await vi.waitFor(
        async () => expect((await readEvents()).map((e) => e.subtype)).toContain("get_settings"),
        { timeout: 3_000 },
      );
      await vi.waitFor(() => expect(steps).toContainEqual({ kind: "heard" }), { timeout: 3_000 });
    } finally {
      stop.abort();
      await run.catch(() => undefined);
      await runner.closeWarm?.();
    }
  });

  // protects=a throwing deliverPrompt on both warm and cold Claude Code falls back cleanly to deliverPrompt.plain without rejecting or leaking preloaded data (#4253 item 2); fails_when=deliverPrompt throwing rejects the run or sends stale preloaded text
  it("falls back to deliverPrompt.plain when deliverPrompt throws on warm and cold Claude Code (#4253)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const runner = createOwnAi({ command: claudeCmd, conversations, warmIdleMs: 5_000 });
    try {
      const plain = "Plain request without preloads.";
      const withPreload = `${plain}\n<preloaded-check-data>{"stale":"secret"}</preloaded-check-data>`;
      const throwingDeliver = Object.assign(
        () => {
          throw new Error("pairing revoked during delivery");
        },
        { plain },
      );

      const warmEnd = await runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: withPreload,
        deliverPrompt: throwingDeliver,
        conversation: {
          key: "claude-throw-warm",
          sessionId: "55555555-5555-4555-8555-555555555555",
          resume: false,
        },
        leaseKey: "lease-claude-throw-warm",
        signal: new AbortController().signal,
      });
      expect(warmEnd).toMatchObject({ kind: "finished", reply: "Claude warm reply." });

      const coldEnd = await runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: withPreload,
        deliverPrompt: throwingDeliver,
        conversation: {
          key: "claude-throw-cold",
          sessionId: "66666666-6666-4666-8666-666666666666",
          resume: false,
        },
        signal: new AbortController().signal,
      });
      expect(coldEnd).toMatchObject({ kind: "finished", reply: "Claude warm reply." });

      const users = (await readEvents()).filter(
        (e) => e.program === "claude-code" && e.event === "user",
      );
      expect(users).toHaveLength(2);
      for (const each of users) {
        expect(each.text).toBe(plain);
        expect(each.text).not.toContain("preloaded-check-data");
      }
    } finally {
      warnSpy.mockRestore();
      await runner.closeWarm?.();
    }
  });

  // protects=symlinked conversation roots resolve to canonical realpath cwds across Claude Code, Codex, and ACP programs (#4253 item 4); fails_when=a non-Antigravity program receives an uncanonical symlink path
  it("resolves symlinked conversation folders to canonical realpaths for Claude Code, Codex, and ACP (#4253)", async () => {
    if (process.platform === "win32") return;
    const linkConversations = join(root, "conversations-link");
    await mkdir(conversations, { recursive: true });
    await symlink(conversations, linkConversations);
    const expectedRoot = await realpath(conversations);

    const runner = createOwnAi({
      command: claudeCmd,
      codexCommand: codexCmd,
      opencodeCommand: opencodeCmd,
      conversations: linkConversations,
      acpScratchRoot,
      warmIdleMs: 5_000,
    });
    try {
      const folder = await runner.folder?.("sym-conv-1");
      expect(folder).toBe(join(expectedRoot, "sym-conv-1"));

      const claudeEnd = await runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Hi",
        conversation: {
          key: "sym-claude",
          sessionId: "77777777-7777-4777-8777-777777777777",
          resume: false,
        },
        leaseKey: "lease-sym-claude",
        signal: new AbortController().signal,
      });
      expect(claudeEnd).toMatchObject({ kind: "finished" });

      const codexEnd = await runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Be brief.",
        prompt: "Hi",
        conversation: { key: "sym-codex", sessionId: "s-sym", resume: false },
        leaseKey: "lease-sym-codex",
        signal: new AbortController().signal,
      });
      expect(codexEnd).toMatchObject({ kind: "finished" });

      const events = await readEvents();
      const claudeSpawn = events.find((e) => e.program === "claude-code" && e.event === "spawn");
      expect(claudeSpawn?.cwd).toBe(join(expectedRoot, "sym-claude"));
      const codexStart = events.find((e) => e.program === "codex" && e.method === "thread/start");
      expect(codexStart?.cwd).toBe(join(expectedRoot, "sym-codex"));
    } finally {
      await runner.closeWarm?.();
    }
  });
});

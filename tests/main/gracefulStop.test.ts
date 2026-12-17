/**
 * Protocol-native graceful Stop across warm Claude Code, Codex, and ACP sessions:
 * - Claude Code: sends control_request `interrupt` (with `cancelQueued: true` when advertised),
 *   settles cleanly on `result`, keeps the warm process alive so the next prompt spawns 0 new
 *   processes; falls back to killing and evicting the process tree if grace expires.
 * - Codex: sends `turn/interrupt` (`{ threadId, turnId }`), settles on `turn/completed`, keeps
 *   the shared `codex app-server` and open thread alive (0 respawns, 0 `thread/resume` on next
 *   prompt); falls back to killing and evicting if grace expires.
 * - ACP (OpenCode): withdraws open permission asks, sends `session/cancel`, waits bounded grace
 *   for `session/prompt` to settle (`cancelled`), keeps the shared ACP server and loaded session
 *   alive (0 respawns, 0 `session/load` on next prompt); falls back to killing and evicting if
 *   grace expires.
 */
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentLaunch } from "../../src/core/api";
import { resetProcesses } from "../../src/main/agentCommand";
import { createOwnAi } from "../../src/main/ownAi";

interface StopLogEvent {
  event: string;
  program: string;
  pid: number;
  method?: string;
  subtype?: string;
  cancel_queued?: boolean;
  threadId?: string;
  turnId?: string;
  sessionId?: string;
}

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", ""],
  env: {
    INCARNAMIND_AGENT_SOCKET: "/tmp/graceful-stop-test.sock",
    INCARNAMIND_AGENT_TOKEN: "graceful-stop-token",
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

async function waitUntilDead(pid: number, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(isPidAlive(pid)).toBe(false);
}

describe("protocol-native graceful Stop on warm Note sessions", () => {
  let root: string;
  let bin: string;
  let conversations: string;
  let acpScratchRoot: string;
  let logFile: string;
  let claudeCmd: string;
  let codexCmd: string;
  let opencodeCmd: string;

  const readEvents = async (): Promise<StopLogEvent[]> => {
    const raw = await readFile(logFile, "utf8").catch(() => "");
    return raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as StopLogEvent);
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
    root = await mkdtemp(join(tmpdir(), "incarnamind-graceful-stop-"));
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
      import { appendFileSync } from "node:fs";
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
      log({ event: "spawn" });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let activeTimer = null;
      let ignoreInterrupt = false;
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.type === "control_request") {
          const subtype = msg.request?.subtype;
          log({
            event: "control",
            subtype,
            ...(msg.request?.cancel_queued !== undefined && {
              cancel_queued: msg.request.cancel_queued,
            }),
          });
          if (subtype === "initialize") {
            send({
              type: "control_response",
              response: {
                subtype: "success",
                request_id: msg.request_id,
                response: {
                  hooks_applied: true,
                  hook_on_failure_supported: true,
                  current_permission_mode: "default",
                  capabilities: ["interrupt_cancel_queued_v1"],
                  models: [{ value: "claude-sonnet-5-5", displayName: "Sonnet" }],
                },
              },
            });
            send({ type: "system", subtype: "init", session_id: "sid-cc", permissionMode: "default" });
          } else if (subtype === "get_settings") {
            send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { effective: {} } } });
          } else if (subtype === "interrupt") {
            if (ignoreInterrupt) return;
            if (activeTimer) {
              clearTimeout(activeTimer);
              activeTimer = null;
            }
            send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { still_queued: [] } } });
            send({ type: "result", subtype: "error_during_execution", is_error: true, result: "" });
          } else {
            send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } });
          }
          return;
        }
        if (msg.type === "user") {
          const text = msg.message?.content ?? "";
          send({ type: "user", isReplay: true, message: msg.message });
          if (text.includes("GRACEFUL_HOLD")) {
            ignoreInterrupt = false;
            send({ type: "assistant", message: { content: [{ type: "text", text: "Working..." }] } });
            activeTimer = setTimeout(() => {
              send({ type: "result", subtype: "success", result: "finished-late" });
            }, 10_000);
          } else if (text.includes("HUNG_HOLD")) {
            ignoreInterrupt = true;
            send({ type: "assistant", message: { content: [{ type: "text", text: "Hung..." }] } });
            activeTimer = setTimeout(() => {
              send({ type: "result", subtype: "success", result: "finished-hung" });
            }, 10_000);
          } else {
            send({ type: "result", subtype: "success", is_error: false, result: "Reply: " + text });
          }
        }
      });
      `,
    );

    codexCmd = await writeFakeCli(
      "codex",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const log = (obj) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: "codex", pid: process.pid, ...obj }) + "\\n");
      if (process.argv.includes("--version")) {
        console.log("codex-cli 0.170.0");
        process.exit(0);
      }
      if (process.argv[2] === "login" && process.argv[3] === "status") {
        console.log("Logged in");
        process.exit(0);
      }
      log({ event: "spawn" });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let turnSeq = 0;
      let activeTimer = null;
      let activeThread = null;
      let activeTurn = null;
      let ignoreInterrupt = false;
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method) {
          log({
            event: "rpc",
            method: msg.method,
            ...(msg.params?.threadId && { threadId: msg.params.threadId }),
            ...(msg.params?.turnId && { turnId: msg.params.turnId }),
          });
        }
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { serverInfo: { version: "0.170.0" } } });
        } else if (msg.method === "model/list") {
          send({ id: msg.id, result: { data: [{ id: "gpt-5.4", displayName: "GPT 5.4" }] } });
        } else if (msg.method === "thread/start") {
          activeThread = "thr-1";
          send({ id: msg.id, result: { thread: { id: activeThread, cwd: msg.params?.cwd ?? process.cwd() } } });
        } else if (msg.method === "thread/memoryMode/set") {
          send({ id: msg.id, result: {} });
        } else if (msg.method === "turn/start") {
          const tid = "turn-" + (++turnSeq);
          activeTurn = tid;
          const text = msg.params?.input?.[0]?.text ?? "";
          send({ id: msg.id, result: { turn: { id: tid } } });
          send({ method: "turn/started", params: { threadId: msg.params.threadId, turn: { id: tid } } });
          if (text.includes("GRACEFUL_HOLD")) {
            ignoreInterrupt = false;
            send({ method: "item/agentMessage/delta", params: { threadId: msg.params.threadId, itemId: "m1", delta: "Thinking..." } });
            activeTimer = setTimeout(() => {
              send({ method: "turn/completed", params: { threadId: msg.params.threadId, turn: { id: tid, status: "completed" } } });
            }, 10_000);
          } else if (text.includes("HUNG_HOLD")) {
            ignoreInterrupt = true;
            send({ method: "item/agentMessage/delta", params: { threadId: msg.params.threadId, itemId: "m2", delta: "Hung..." } });
            activeTimer = setTimeout(() => {
              send({ method: "turn/completed", params: { threadId: msg.params.threadId, turn: { id: tid, status: "completed" } } });
            }, 10_000);
          } else {
            send({ method: "item/completed", params: { threadId: msg.params.threadId, item: { id: "m-" + turnSeq, type: "agentMessage", text: "Codex: " + text } } });
            send({ method: "turn/completed", params: { threadId: msg.params.threadId, turn: { id: tid, status: "completed" } } });
          }
        } else if (msg.method === "turn/interrupt") {
          if (ignoreInterrupt) return;
          if (activeTimer) {
            clearTimeout(activeTimer);
            activeTimer = null;
          }
          send({ id: msg.id, result: {} });
          send({ method: "turn/completed", params: { threadId: msg.params.threadId, turn: { id: msg.params.turnId, status: "interrupted" } } });
        }
      });
      `,
    );

    opencodeCmd = await writeFakeCli(
      "opencode",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const log = (obj) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ program: "opencode", pid: process.pid, ...obj }) + "\\n");
      if (process.argv.includes("--version")) {
        console.log("2.4.2");
        process.exit(0);
      }
      if (process.argv[2] === "debug" && process.argv[3] === "agents") {
        console.log(JSON.stringify([{ name: "build", permission: { bash: "ask" } }]));
        process.exit(0);
      }
      log({ event: "spawn" });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let activePromptId = null;
      let activeTimer = null;
      let ignoreCancel = false;
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method) {
          log({
            event: "rpc",
            method: msg.method,
            ...(msg.params?.sessionId && { sessionId: msg.params.sessionId }),
          });
        }
        if (msg.method === "initialize") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "opencode", version: "2.4.2" } },
          });
        } else if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "oc-sess-1", currentModeId: "build" } });
        } else if (msg.method === "session/prompt") {
          const text = msg.params?.prompt?.[0]?.text ?? "";
          activePromptId = msg.id;
          if (text.includes("GRACEFUL_HOLD")) {
            ignoreCancel = false;
            send({
              jsonrpc: "2.0",
              method: "session/update",
              params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working..." } } },
            });
            activeTimer = setTimeout(() => {
              send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
            }, 10_000);
          } else if (text.includes("HUNG_HOLD")) {
            ignoreCancel = true;
            send({
              jsonrpc: "2.0",
              method: "session/update",
              params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hung..." } } },
            });
            activeTimer = setTimeout(() => {
              send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
            }, 10_000);
          } else {
            send({
              jsonrpc: "2.0",
              method: "session/update",
              params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OpenCode: " + text } } },
            });
            send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
          }
        } else if (msg.method === "session/cancel") {
          if (ignoreCancel) return;
          if (activeTimer) {
            clearTimeout(activeTimer);
            activeTimer = null;
          }
          if (activePromptId !== null) {
            const id = activePromptId;
            activePromptId = null;
            send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
          }
        }
      });
      `,
    );
  });

  afterEach(async () => {
    resetProcesses();
    await rm(root, { recursive: true, force: true });
  });

  // protects=stopping a warm Claude Code turn sends interrupt (with cancelQueued when advertised), keeps the warm process alive for the next prompt, and kills+evicts a hung process once stopGraceMs expires; fails_when=Stop kills a responsive Claude Code process or hangs on an unresponsive one
  it("gracefully interrupts warm Claude Code keeping the PID alive, and kills on grace expiry", async () => {
    const runner = createOwnAi({
      command: claudeCmd,
      conversations,
      warmIdleMs: 30_000,
      stopGraceMs: 250,
    });
    try {
      const stop1 = new AbortController();
      let sawLiveText = false;
      const run1 = runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        leaseKey: "lease-cc-stop",
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Help.",
        prompt: "GRACEFUL_HOLD",
        conversation: {
          key: "conv-cc-stop",
          sessionId: "11111111-1111-4111-8111-111111111111",
          resume: false,
        },
        progress: (step) => {
          if (step.kind === "said" && !sawLiveText) {
            sawLiveText = true;
            stop1.abort();
          }
        },
        signal: stop1.signal,
      });
      await expect(run1).rejects.toThrow();

      const afterGraceful = await readEvents();
      const spawns1 = afterGraceful.filter(
        (e) => e.program === "claude-code" && e.event === "spawn",
      );
      expect(spawns1).toHaveLength(1);
      const pid1 = spawns1[0]?.pid ?? 0;
      expect(isPidAlive(pid1)).toBe(true);
      const interrupts = afterGraceful.filter(
        (e) => e.event === "control" && e.subtype === "interrupt",
      );
      expect(interrupts).toHaveLength(1);
      expect(interrupts[0]?.cancel_queued).toBe(true);

      // Next prompt reuses the SAME warm Claude Code PID with 0 respawns!
      const followUp = await runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        leaseKey: "lease-cc-stop",
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Help.",
        prompt: "After stop",
        conversation: {
          key: "conv-cc-stop",
          sessionId: "11111111-1111-4111-8111-111111111111",
          resume: true,
        },
        signal: new AbortController().signal,
      });
      expect(followUp).toEqual({ kind: "finished", reply: "Reply: After stop" });
      const afterFollowUp = await readEvents();
      expect(
        afterFollowUp.filter((e) => e.program === "claude-code" && e.event === "spawn"),
      ).toHaveLength(1);

      // A hung turn that ignores `interrupt` is killed and evicted once stopGraceMs expires.
      const stopHung = new AbortController();
      let sawHung = false;
      const runHung = runner.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        leaseKey: "lease-cc-stop",
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Help.",
        prompt: "HUNG_HOLD",
        conversation: {
          key: "conv-cc-stop",
          sessionId: "11111111-1111-4111-8111-111111111111",
          resume: true,
        },
        progress: (step) => {
          if (step.kind === "said" && !sawHung) {
            sawHung = true;
            stopHung.abort();
          }
        },
        signal: stopHung.signal,
      });
      await expect(runHung).rejects.toThrow();
      await waitUntilDead(pid1);
    } finally {
      await runner.closeWarm?.();
    }
  });

  // protects=stopping a warm Codex turn sends turn/interrupt, keeps the shared app-server and open thread alive for the next prompt (0 respawns, 0 thread/resume), and kills+evicts a hung server once stopGraceMs expires; fails_when=Stop kills a responsive Codex server or hangs on an unresponsive one
  it("gracefully interrupts warm Codex keeping app-server and open thread alive, and kills on grace expiry", async () => {
    const runner = createOwnAi({
      codexCommand: codexCmd,
      conversations,
      warmIdleMs: 30_000,
      stopGraceMs: 250,
    });
    try {
      const stop1 = new AbortController();
      let sawLiveText = false;
      const run1 = runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        leaseKey: "lease-codex-stop",
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Help.",
        prompt: "GRACEFUL_HOLD",
        conversation: {
          key: "conv-codex-stop",
          sessionId: "22222222-2222-4222-8222-222222222222",
          resume: false,
        },
        progress: (step) => {
          if (step.kind === "said" && !sawLiveText) {
            sawLiveText = true;
            stop1.abort();
          }
        },
        signal: stop1.signal,
      });
      await expect(run1).rejects.toThrow();

      const afterGraceful = await readEvents();
      const spawns1 = afterGraceful.filter((e) => e.program === "codex" && e.event === "spawn");
      expect(spawns1).toHaveLength(1);
      const pid1 = spawns1[0]?.pid ?? 0;
      expect(isPidAlive(pid1)).toBe(true);
      const interrupts = afterGraceful.filter((e) => e.method === "turn/interrupt");
      expect(interrupts).toHaveLength(1);
      expect(interrupts[0]?.threadId).toBe("thr-1");
      expect(interrupts[0]?.turnId).toBe("turn-1");

      // Next prompt reuses the SAME app-server and open thread with 0 thread/resume!
      const followUp = await runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        leaseKey: "lease-codex-stop",
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Help.",
        prompt: "After codex stop",
        conversation: {
          key: "conv-codex-stop",
          sessionId: "22222222-2222-4222-8222-222222222222",
          resume: true,
        },
        signal: new AbortController().signal,
      });
      expect(followUp).toEqual({ kind: "finished", reply: "Codex: After codex stop" });
      const afterFollowUp = await readEvents();
      expect(
        afterFollowUp.filter((e) => e.program === "codex" && e.event === "spawn"),
      ).toHaveLength(1);
      expect(afterFollowUp.filter((e) => e.method === "thread/resume")).toHaveLength(0);

      // A hung turn that ignores `turn/interrupt` is killed and evicted once stopGraceMs expires.
      const stopHung = new AbortController();
      let sawHung = false;
      const runHung = runner.run({
        client: "codex",
        server: DUMMY_SERVER,
        leaseKey: "lease-codex-stop",
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Help.",
        prompt: "HUNG_HOLD",
        conversation: {
          key: "conv-codex-stop",
          sessionId: "22222222-2222-4222-8222-222222222222",
          resume: true,
        },
        progress: (step) => {
          if (step.kind === "said" && !sawHung) {
            sawHung = true;
            stopHung.abort();
          }
        },
        signal: stopHung.signal,
      });
      await expect(runHung).rejects.toThrow();
      await waitUntilDead(pid1);
    } finally {
      await runner.closeWarm?.();
    }
  });

  // protects=stopping a warm ACP turn sends session/cancel, waits bounded grace for session/prompt to settle, keeps the shared ACP server and loaded session alive (0 respawns, 0 session/load on next prompt), and kills+evicts a hung server once stopGraceMs expires; fails_when=Stop kills a responsive ACP server or hangs on an unresponsive one
  it("gracefully cancels warm ACP keeping the server and loaded session alive, and kills on grace expiry", async () => {
    const runner = createOwnAi({
      opencodeCommand: opencodeCmd,
      conversations,
      acpScratchRoot,
      warmIdleMs: 30_000,
      stopGraceMs: 250,
    });
    try {
      const stop1 = new AbortController();
      let sawLiveText = false;
      const run1 = runner.run({
        client: "opencode",
        server: DUMMY_SERVER,
        leaseKey: "lease-oc-stop",
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Help.",
        prompt: "GRACEFUL_HOLD",
        conversation: {
          key: "conv-oc-stop",
          sessionId: "33333333-3333-4333-8333-333333333333",
          resume: false,
        },
        progress: (step) => {
          if (step.kind === "said" && !sawLiveText) {
            sawLiveText = true;
            stop1.abort();
          }
        },
        signal: stop1.signal,
      });
      await expect(run1).rejects.toThrow();

      const afterGraceful = await readEvents();
      const spawns1 = afterGraceful.filter((e) => e.program === "opencode" && e.event === "spawn");
      expect(spawns1).toHaveLength(1);
      const pid1 = spawns1[0]?.pid ?? 0;
      expect(isPidAlive(pid1)).toBe(true);
      const cancels = afterGraceful.filter((e) => e.method === "session/cancel");
      expect(cancels).toHaveLength(1);
      expect(cancels[0]?.sessionId).toBe("oc-sess-1");

      // Next prompt reuses the SAME ACP server and loaded session with 0 session/load!
      const followUp = await runner.run({
        client: "opencode",
        server: DUMMY_SERVER,
        leaseKey: "lease-oc-stop",
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Help.",
        prompt: "After acp stop",
        conversation: {
          key: "conv-oc-stop",
          sessionId: "33333333-3333-4333-8333-333333333333",
          resume: true,
        },
        signal: new AbortController().signal,
      });
      expect(followUp).toEqual({ kind: "finished", reply: "OpenCode: After acp stop" });
      const afterFollowUp = await readEvents();
      expect(
        afterFollowUp.filter((e) => e.program === "opencode" && e.event === "spawn"),
      ).toHaveLength(1);
      expect(afterFollowUp.filter((e) => e.method === "session/load")).toHaveLength(0);

      // A hung turn that ignores `session/cancel` is killed and evicted once stopGraceMs expires.
      const stopHung = new AbortController();
      let sawHung = false;
      const runHung = runner.run({
        client: "opencode",
        server: DUMMY_SERVER,
        leaseKey: "lease-oc-stop",
        tools: "all",
        own: DUMMY_OWN,
        instructions: "Help.",
        prompt: "HUNG_HOLD",
        conversation: {
          key: "conv-oc-stop",
          sessionId: "33333333-3333-4333-8333-333333333333",
          resume: true,
        },
        progress: (step) => {
          if (step.kind === "said" && !sawHung) {
            sawHung = true;
            stopHung.abort();
          }
        },
        signal: stopHung.signal,
      });
      await expect(runHung).rejects.toThrow();
      await waitUntilDead(pid1);
    } finally {
      await runner.closeWarm?.();
    }
  });

  // protects=a warm run ended by something other than the User's own Stop, as its Note leaving the program's reach, stops at once without the graceful interrupt, so the program never goes on in a Note it may no longer reach (#4144); fails_when=any end of the run's signal takes the graceful path
  it.each([
    ["claude-code", "11111111-1111-4111-8111-111111111111"],
    ["codex", "22222222-2222-4222-8222-222222222222"],
    ["opencode", "33333333-3333-4333-8333-333333333333"],
  ] as const)(
    "stops warm %s at once when the run ends without the User's Stop",
    async (client, sessionId) => {
      const runner = createOwnAi({
        command: claudeCmd,
        codexCommand: codexCmd,
        opencodeCommand: opencodeCmd,
        conversations,
        warmIdleMs: 30_000,
        stopGraceMs: 5_000,
      });
      try {
        const ended = new AbortController();
        let said = false;
        const run = runner.run({
          client,
          server: DUMMY_SERVER,
          leaseKey: `lease-${client}-reach`,
          tools: "all",
          own: DUMMY_OWN,
          instructions: "Help.",
          prompt: "GRACEFUL_HOLD",
          conversation: { key: `conv-${client}-reach`, sessionId, resume: false },
          progress: (step) => {
            if (step.kind === "said" && !said) {
              said = true;
              ended.abort();
            }
          },
          signal: ended.signal,
          stops: { stopSignal: new AbortController().signal, hardStop: ended.signal },
        });
        await expect(run).rejects.toThrow();
        const events = await readEvents();
        expect(
          events.filter(
            (e) =>
              (e.event === "control" && e.subtype === "interrupt") || e.method === "turn/interrupt",
          ),
        ).toEqual([]);
        const pid = events.find((e) => e.event === "spawn")?.pid ?? 0;
        await waitUntilDead(pid);
      } finally {
        await runner.closeWarm?.();
      }
    },
  );
  // protects=a stop that isn't the User's, coming while the User's Stop waits for a program that ignores its interrupt, kills the program at once instead of after the grace period (#4144); fails_when=the second stop is lost and the program lives on through the grace period in a Note it may no longer reach
  it.each([
    ["claude-code", "11111111-1111-4111-8111-111111111111"],
    ["codex", "22222222-2222-4222-8222-222222222222"],
    ["opencode", "33333333-3333-4333-8333-333333333333"],
  ] as const)(
    "stops warm %s at once when its Note leaves reach during the User's Stop",
    async (client, sessionId) => {
      const runner = createOwnAi({
        command: claudeCmd,
        codexCommand: codexCmd,
        opencodeCommand: opencodeCmd,
        conversations,
        warmIdleMs: 30_000,
        stopGraceMs: 5_000,
      });
      try {
        const user = new AbortController();
        const hard = new AbortController();
        let said = false;
        const run = runner.run({
          client,
          server: DUMMY_SERVER,
          leaseKey: `lease-${client}-late`,
          tools: "all",
          own: DUMMY_OWN,
          instructions: "Help.",
          prompt: "HUNG_HOLD",
          conversation: { key: `conv-${client}-late`, sessionId, resume: false },
          progress: (step) => {
            if (step.kind === "said" && !said) {
              said = true;
              user.abort();
            }
          },
          signal: AbortSignal.any([user.signal, hard.signal]),
          stops: { stopSignal: user.signal, hardStop: hard.signal },
        });
        const ended = run.then(
          () => "finished",
          () => "rejected",
        );
        const asked = () =>
          readEvents().then((events) =>
            events.some(
              (e) =>
                (e.event === "control" && e.subtype === "interrupt") ||
                e.method === "turn/interrupt" ||
                e.method === "session/cancel",
            ),
          );
        await expect.poll(asked, { timeout: 4_000 }).toBe(true);
        const pid = (await readEvents()).find((e) => e.event === "spawn")?.pid ?? 0;
        expect(isPidAlive(pid)).toBe(true);
        hard.abort();
        await waitUntilDead(pid, 1_000);
        expect(await ended).toBe("rejected");
      } finally {
        await runner.closeWarm?.();
      }
    },
  );
});

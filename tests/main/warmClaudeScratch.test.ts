import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentLaunch } from "../../src/core/api";
import { resetProcesses } from "../../src/main/agentCommand";
import { keptBytes } from "../../src/main/keptBytes";
import { createWarmClaudePool, type WarmClaudeTurnRequest } from "../../src/main/warmClaudeSession";

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", ""],
  env: {},
};

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

describe("warm Claude Code temporary folder cleanup", () => {
  let root: string;
  let sentinel: string;
  let logFile: string;
  let claudeCmd: string;

  const readScratches = async (): Promise<{ pid: number; scratch: string }[]> => {
    const raw = await readFile(logFile, "utf8").catch(() => "");
    return raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as { pid: number; scratch: string });
  };

  const makeRequest = (overrides: Partial<WarmClaudeTurnRequest> = {}): WarmClaudeTurnRequest => ({
    command: claudeCmd,
    cwd: root,
    conversationKey: "conv-1",
    leaseKey: "lease-1",
    serverLaunch: DUMMY_SERVER,
    serverName: "incarnamind",
    serverTools: "all",
    systemPrompt: "Be brief.",
    prompt: "Hello",
    signal: new AbortController().signal,
    kept: keptBytes(1024 * 1024),
    own: {
      asked: () => {},
      withdrawn: () => {},
      places: () => ({ folders: [root], home: root }),
      initializeMs: 5_000,
      settleMs: 50,
    },
    ...overrides,
  });

  beforeEach(async () => {
    resetProcesses();
    root = await mkdtemp(join(tmpdir(), "incarnamind-warm-scratch-test-"));
    sentinel = await mkdtemp(join(tmpdir(), "incarnamind-claude-warm-keep-"));
    logFile = join(root, "scratches.jsonl");
    await writeFile(logFile, "");

    const script = join(root, "fake-claude.mjs");
    await writeFile(
      script,
      `
      import { appendFileSync } from "node:fs";
      import { dirname } from "node:path";
      import { createInterface } from "node:readline";
      const idx = process.argv.indexOf("--mcp-config");
      const scratch = idx !== -1 ? dirname(process.argv[idx + 1]) : "";
      appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, scratch }) + "\\n");
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let inited = false;
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.type === "control_request") {
          const subtype = msg.request?.subtype ?? "";
          if (subtype === "initialize") {
            send({
              type: "control_response",
              response: {
                subtype: "success",
                request_id: msg.request_id,
                response: { hooks_applied: true, hook_on_failure_supported: true, models: [] },
              },
            });
          } else if (subtype === "get_settings") {
            send({
              type: "control_response",
              response: {
                subtype: "success",
                request_id: msg.request_id,
                response: { effective: {} },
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
          if (!inited) {
            inited = true;
            send({
              type: "system",
              subtype: "init",
              session_id: "sess-1",
              model: "claude-default",
              permissionMode: "default",
              tools: [],
              mcp_servers: [],
            });
          }
          send({ type: "user", isReplay: true, message: msg.message });
          if (text.includes("HOLD_TURN")) return;
          send({ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } });
          send({ type: "result", subtype: "success", is_error: false, result: "Done." });
          if (text.includes("EXIT_AFTER_TURN")) {
            setTimeout(() => process.exit(0), 20);
          }
        }
      });
      `,
    );
    if (process.platform === "win32") {
      claudeCmd = join(root, "claude.cmd");
      await writeFile(claudeCmd, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    } else {
      claudeCmd = join(root, "claude");
      await writeFile(claudeCmd, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
      await chmod(claudeCmd, 0o755);
    }
  });

  afterEach(async () => {
    resetProcesses();
    await rm(root, { recursive: true, force: true });
    await rm(sentinel, { recursive: true, force: true });
  });

  it("removes only the session's own warm folder on close, idle timeout, and abort", async () => {
    const pool = createWarmClaudePool({ idleMs: 250, stopGraceMs: 100 });
    try {
      await pool.run(makeRequest({ conversationKey: "conv-close" }));
      const [first] = await readScratches();
      const firstScratch = first?.scratch ?? "";
      expect(firstScratch).not.toBe("");
      expect(dirname(firstScratch)).toBe(tmpdir());
      expect(await exists(firstScratch)).toBe(true);

      await pool.close("conv-close");
      expect(await exists(firstScratch)).toBe(false);
      expect(await exists(sentinel)).toBe(true);

      await pool.run(makeRequest({ conversationKey: "conv-idle" }));
      const scratchesAfterIdleStart = await readScratches();
      const idleScratch = scratchesAfterIdleStart[1]?.scratch ?? "";
      expect(await exists(idleScratch)).toBe(true);
      await expect.poll(() => exists(idleScratch), { timeout: 4_000 }).toBe(false);
      expect(await exists(sentinel)).toBe(true);

      const abort = new AbortController();
      const held = pool.run(
        makeRequest({ conversationKey: "conv-abort", prompt: "HOLD_TURN", signal: abort.signal }),
      );
      await expect.poll(async () => (await readScratches()).length).toBe(3);
      const abortScratch = (await readScratches())[2]?.scratch ?? "";
      expect(await exists(abortScratch)).toBe(true);
      abort.abort();
      await held.catch(() => undefined);
      expect(await exists(abortScratch)).toBe(false);
      expect(await exists(sentinel)).toBe(true);
    } finally {
      await pool.close();
    }
  });

  it("waits for an exiting idle session's warm folder removal during pool.close()", async () => {
    const pool = createWarmClaudePool({ idleMs: 60_000, stopGraceMs: 100 });
    try {
      await pool.run(makeRequest({ conversationKey: "conv-die", prompt: "EXIT_AFTER_TURN" }));
      const [entry] = await readScratches();
      const scratch = entry?.scratch ?? "";
      expect(await exists(scratch)).toBe(true);

      // Wait until the idle child exits and triggers onDead -> closeEntry, then immediately close.
      await expect.poll(() => pool.hasWarm("conv-die", "lease-1"), { timeout: 4_000 }).toBe(false);
      await pool.close();
      expect(await exists(scratch)).toBe(false);
      expect(await exists(sentinel)).toBe(true);
    } finally {
      await pool.close();
    }
  });

  it("closes and removes the warm folder of a concurrent cold entry on the same conversationKey", async () => {
    const pool = createWarmClaudePool({ idleMs: 60_000, stopGraceMs: 100 });
    try {
      const turn1 = pool
        .run(makeRequest({ conversationKey: "conv-same", prompt: "HOLD_TURN" }))
        .catch(() => undefined);
      await expect.poll(async () => (await readScratches()).length).toBe(1);

      const turn2 = pool
        .run(makeRequest({ conversationKey: "conv-same", prompt: "HOLD_TURN" }))
        .catch(() => undefined);
      await expect.poll(async () => (await readScratches()).length).toBe(2);

      const scratches = await readScratches();
      const s1 = scratches[0]?.scratch ?? "";
      const s2 = scratches[1]?.scratch ?? "";
      expect(await exists(s1)).toBe(true);
      expect(await exists(s2)).toBe(true);

      await pool.close("conv-same");
      await Promise.all([turn1, turn2]);
      expect(await exists(s1)).toBe(false);
      expect(await exists(s2)).toBe(false);
      expect(await exists(sentinel)).toBe(true);
    } finally {
      await pool.close();
    }
  });
});

/**
 * Every direct Note-conversation program streams incremental `said` progress events while the
 * turn is still in flight (gating completion on observing an earlier visible `said` chunk and
 * ignoring whitespace-only leading deltas), in both English and Simplified Chinese:
 * Claude Code, Codex, OpenCode, Qwen Code, and Kimi Code.
 */
import { spawn as spawnNode } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiProgress } from "../../src/core/adapters";
import { runCodexConversation } from "../../src/main/codexConversation";
import { runKimiConversation } from "../../src/main/kimiAcp";
import { runOpenCodeConversation } from "../../src/main/opencodeAcp";
import { createOwnAi } from "../../src/main/ownAi";
import { runQwenConversation } from "../../src/main/qwenAcp";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "" }));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({
    spawn: launch,
    environment: async () => ({ ...shell }),
  }),
}));

afterEach(() => launch.mockReset());

function spawnScript(scriptPath: string) {
  return async (
    _command: string,
    args: readonly string[],
    options: { cwd?: string; env?: Record<string, string | undefined> },
  ) => {
    const child = spawnNode(process.execPath, [scriptPath, ...args], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      detached: process.platform !== "win32",
      stdio: "pipe",
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    return child;
  };
}

const CASES = [
  { label: "en", chunks: ["   ", "Harborview had ", "19 excursions [:1.2ab]."] },
  { label: "zh", chunks: ["\n ", "青湾冷库发生", "27次温控偏差[:2.1cd]。"] },
] as const;

const WAIT_FOR_GATE_HELPER = `
import { existsSync } from "node:fs";
const waitForGate = (file) =>
  new Promise((resolve) => {
    const check = () => {
      if (existsSync(file)) resolve();
      else setTimeout(check, 10);
    };
    check();
  });
`;

describe("incremental chat reply streaming across all five Note-conversation programs", () => {
  it("Claude Code streams visible said chunks while still in flight", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "stream-cc-")));
    try {
      const bin = join(dir, "claude");
      await writeFile(bin, "#!/bin/sh\nexit 0\n");
      await chmod(bin, 0o755);
      shell.PATH = dir;
      shell.HOME = dir;

      for (const { label, chunks } of CASES) {
        const script = join(dir, `cc-${label}.mjs`);
        const gate = join(dir, `gate-cc-${label}`);
        const full = chunks.join("");
        const firstVisible = `${chunks[0]}${chunks[1]}`;
        await writeFile(
          script,
          `
import { createInterface } from "node:readline";
${WAIT_FOR_GATE_HELPER}
const chunks = ${JSON.stringify(chunks)};
const full = ${JSON.stringify(full)};
const gate = ${JSON.stringify(gate)};
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
if (process.argv.includes("--version")) {
  process.stdout.write("2.1.332 (Claude Code)\\n");
  process.exit(0);
}
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    emit({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: msg.request_id,
        response: {
          effective: { disableAllHooks: true },
          sources: [],
          hooks_applied: true,
          hook_on_failure_supported: true,
        },
      },
    });
  } else if (msg.type === "user") {
    emit({ type: "system", subtype: "init", model: "claude-sonnet-5-5", tools: [] });
    emit({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunks[0] } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunks[1] } } });
    await waitForGate(gate);
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunks[2] } } });
    emit({ type: "assistant", message: { content: [{ type: "text", text: full }] } });
    emit({ type: "result", subtype: "success", is_error: false, result: full });
    rl.close();
  }
});
`,
        );

        launch.mockImplementation(spawnScript(script));
        const said: string[] = [];
        let settled = false;
        let observedInFlight = false;
        const runner = createOwnAi({ command: bin, conversations: join(dir, "convs") });
        const runPromise = runner.run({
          client: "claude-code",
          server: { command: "node", args: ["server.js"], env: {} },
          tools: "all",
          instructions: "Answer.",
          prompt: "Question.",
          conversation: {
            key: `stream-${label}`,
            sessionId: "11111111-1111-4111-8111-111111111111",
            resume: false,
          },
          own: { ask: async () => "deny" },
          progress: (step: OwnAiProgress) => {
            if (step.kind !== "said") return;
            said.push(step.text);
            if (!observedInFlight && step.text === firstVisible) {
              expect(settled).toBe(false);
              observedInFlight = true;
              writeFileSync(gate, "release");
            }
          },
          signal: new AbortController().signal,
        });
        const end = await runPromise;
        settled = true;

        expect(observedInFlight).toBe(true);
        expect(end).toEqual({ kind: "finished", reply: full });
        expect(said.every((text) => text.trim() !== "")).toBe(true);
        expect(said[0]).toBe(firstVisible);
        expect(said.at(-1)).toBe(full);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Codex streams visible said chunks while still in flight", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "stream-codex-")));
    try {
      for (const { label, chunks } of CASES) {
        const script = join(dir, `codex-${label}.mjs`);
        const gate = join(dir, `gate-codex-${label}`);
        const full = chunks.join("");
        const firstVisible = `${chunks[0]}${chunks[1]}`;
        await writeFile(
          script,
          `
import { createInterface } from "node:readline";
${WAIT_FOR_GATE_HELPER}
const chunks = ${JSON.stringify(chunks)};
const full = ${JSON.stringify(full)};
const gate = ${JSON.stringify(gate)};
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { userAgent: "codex/0.170.0" } });
  } else if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "th-1" } } });
  } else if (msg.method === "thread/memoryMode/set") {
    send({ id: msg.id, result: {} });
  } else if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-1" } } });
    send({ method: "turn/started", params: { threadId: "th-1", turn: { id: "turn-1" } } });
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "" } } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m1", delta: chunks[0] } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m1", delta: chunks[1] } });
    await waitForGate(gate);
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m1", delta: chunks[2] } });
    send({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: full } } });
    send({ method: "turn/completed", params: { threadId: "th-1", turn: { id: "turn-1", status: "completed", error: null, items: [] } } });
  }
});
`,
        );

        launch.mockImplementation(spawnScript(script));
        const said: string[] = [];
        let settled = false;
        let observedInFlight = false;
        const end = await runCodexConversation({
          path: join(dir, "codex"),
          cwd: dir,
          server: { command: "node", args: ["server.js"], env: {} },
          tools: "all",
          instructions: "Answer.",
          prompt: "Question.",
          thread: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          progress: (step) => {
            if (step.kind !== "said") return;
            said.push(step.text);
            if (!observedInFlight && step.text === firstVisible) {
              expect(settled).toBe(false);
              observedInFlight = true;
              writeFileSync(gate, "release");
            }
          },
          signal: new AbortController().signal,
          maxBytes: 1024 * 1024,
          stallMs: 10_000,
        });
        settled = true;

        expect(observedInFlight).toBe(true);
        expect(end).toEqual({ kind: "finished", reply: full });
        expect(said.every((text) => text.trim() !== "")).toBe(true);
        expect(said[0]).toBe(firstVisible);
        expect(said.at(-1)).toBe(full);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("OpenCode, Qwen Code, and Kimi Code stream visible said chunks over ACP while still in flight", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "stream-acp-")));
    try {
      const runners = [
        {
          name: "OpenCode",
          run: (script: string, cwd: string, onSaid: (text: string) => void) =>
            runOpenCodeConversation({
              path: script,
              cwd,
              server: { command: "node", args: ["server.js"], env: {} },
              instructions: "Answer.",
              prompt: "Question.",
              session: null,
              kept: async () => {},
              own: { ask: async () => "deny" },
              progress: (step) => {
                if (step.kind === "said") onSaid(step.text);
              },
              signal: new AbortController().signal,
              maxBytes: 1024 * 1024,
              stallMs: 10_000,
              scratchRoot: dir,
              inspectPermissions: async () => null,
            }),
        },
        {
          name: "Qwen Code",
          run: (script: string, cwd: string, onSaid: (text: string) => void) =>
            runQwenConversation({
              path: script,
              cwd,
              server: { command: "node", args: ["server.js"], env: {} },
              instructions: "Answer.",
              prompt: "Question.",
              session: null,
              kept: async () => {},
              own: { ask: async () => "deny" },
              progress: (step) => {
                if (step.kind === "said") onSaid(step.text);
              },
              signal: new AbortController().signal,
              maxBytes: 1024 * 1024,
              stallMs: 10_000,
            }),
        },
        {
          name: "Kimi Code",
          run: (script: string, cwd: string, onSaid: (text: string) => void) =>
            runKimiConversation({
              path: script,
              cwd,
              server: { command: "node", args: ["server.js"], env: {} },
              instructions: "Answer.",
              prompt: "Question.",
              session: null,
              kept: async () => {},
              own: { ask: async () => "deny" },
              progress: (step) => {
                if (step.kind === "said") onSaid(step.text);
              },
              signal: new AbortController().signal,
              maxBytes: 1024 * 1024,
              stallMs: 10_000,
            }),
        },
      ] as const;

      for (const { label, chunks } of CASES) {
        const full = chunks.join("");
        const firstVisible = `${chunks[0]}${chunks[1]}`;

        for (const item of runners) {
          const tag = item.name.split(" ")[0] ?? item.name;
          const cwd = await realpath(await mkdtemp(join(dir, `${tag}-`)));
          const gate = join(cwd, `gate-${label}`);
          const script = join(cwd, `acp-${label}.mjs`);
          await writeFile(
            script,
            `
import { createInterface } from "node:readline";
${WAIT_FOR_GATE_HELPER}
const chunks = ${JSON.stringify(chunks)};
const gate = ${JSON.stringify(gate)};
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === "session/new") {
    send({ id: msg.id, result: { sessionId: "s-1" } });
  } else if (msg.method === "session/prompt") {
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunks[0] } } } });
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunks[1] } } } });
    await waitForGate(gate);
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunks[2] } } } });
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
          );

          launch.mockImplementation(spawnScript(script));
          const said: string[] = [];
          let settled = false;
          let observedInFlight = false;
          const end = await item.run(script, cwd, (text) => {
            said.push(text);
            if (!observedInFlight && text === firstVisible) {
              expect(settled).toBe(false);
              observedInFlight = true;
              writeFileSync(gate, "release");
            }
          });
          settled = true;

          expect(observedInFlight, `${item.name} ${label}`).toBe(true);
          expect(end, `${item.name} ${label}`).toEqual({ kind: "finished", reply: full });
          expect(said.every((text) => text.trim() !== "")).toBe(true);
          expect(said[0]).toBe(firstVisible);
          expect(said.at(-1)).toBe(full);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
